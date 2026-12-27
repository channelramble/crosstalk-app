"""Disposable test hub shared by the native clients. All agent operations use local fixtures."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

# Apple previews share a Mac with the separate browser suite on 8451.
PREVIEW_PORT = 18451 if sys.platform == "darwin" else 8451
ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
WINDOWS = sys.platform == "win32"
TEMP = Path(tempfile.gettempdir()) if WINDOWS else Path("/tmp")
if WINDOWS:
    # The hub's private socket goes to /tmp, which on Windows is a folder of the drive it's started from.
    Path("/tmp").mkdir(exist_ok=True)


@contextlib.contextmanager
def locks():
    browser = TEMP / "crosstalk-browser.lock"
    build = TEMP / "crosstalk-build.lock"
    while True:
        try:
            browser.mkdir()
            try:
                build.mkdir()
            except FileExistsError:
                browser.rmdir()
                raise
            break
        except FileExistsError:
            time.sleep(4)
    try:
        if sys.platform == "darwin" and shutil.disk_usage(ROOT).free < 4 * 1024**3:
            raise RuntimeError("Less than 4 GiB free. Wait for more disk space before another native test.")
        yield
    finally:
        build.rmdir()
        browser.rmdir()


def request(port, path, token=None, payload=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        headers = {} if not token else {"authorization": "Bearer " + token, "content-type": "application/json"}
        conn.request("POST" if token else "GET", path, None if not token else json.dumps(payload or {}), headers)
        response = conn.getresponse()
        if response.status // 100 != 2:
            raise RuntimeError(f"Test endpoint {path} returned HTTP {response.status}.")
        return response.read()
    finally:
        conn.close()


@contextlib.contextmanager
def server(command, port, path, env):
    # Its words are shown when it doesn't start. Nothing in it is anyone's: the hub's home is a folder made for the test.
    output = tempfile.TemporaryFile()
    process = subprocess.Popen(command, cwd=WEB, env=env, start_new_session=True, stdout=output, stderr=subprocess.STDOUT)
    try:
        for _ in range(150):
            if process.poll() is not None:
                output.seek(0)
                print(output.read()[-4000:].decode("utf-8", "replace"), file=sys.stderr)
                raise RuntimeError(f"Test server for port {port} did not start.")
            try:
                request(port, path)
                break
            except OSError:
                time.sleep(.2)
        else:
            raise TimeoutError(f"Test server for port {port} timed out.")
        yield
    finally:
        if process.poll() is None:
            if WINDOWS:
                process.terminate()
            else:
                os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=15)
        output.close()


def clean_env():
    return {key: value for key, value in os.environ.items()
            if key not in ("CLAUDE_CONFIG_DIR", "CODEX_HOME") and not key.startswith("CROSSTALK_")}


def windows_hub(scratch, env):
    # Windows needs an executable for the fixture that Unix launches by its shebang.
    # Bundle into a private tree with the same relative paths as the original test.
    entry = scratch / "web/e2e/hub.js"
    fixture = scratch / "hub/test/fixtures/fake-codex-app"
    entry.parent.mkdir(parents=True)
    fixture.parent.mkdir(parents=True)
    source = ROOT / "hub/test/fixtures"
    shutil.copyfile(source / fixture.name, fixture.with_suffix(".ts"))
    # The extensionless fixture is compiled as TypeScript from this private
    # directory, so its local imports must resolve here as well.
    shutil.copyfile(source / "fake-codex-keeps.ts", fixture.parent / "fake-codex-keeps.ts")
    subprocess.run(["bun", "build", "--compile", fixture.with_suffix(".ts"),
                    "--outfile", fixture.with_suffix(".exe")], cwd=ROOT, env=env, check=True)
    subprocess.run(["bun", "build", "web/e2e/hub.ts", "--target=bun", "--outfile", entry],
                   cwd=ROOT, env=env, check=True)
    return ["bun", entry]


@contextlib.contextmanager
def isolated_server(scratch, dev_server=False):
    ports = [8451, 8452] + ([5198] if dev_server else [])
    for port in ports:
        with socket.socket() as sock:
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                raise RuntimeError(f"Port {port} is in use. Stop the other test first.")
    isolated = dict(clean_env(), TMPDIR=str(scratch), HOME=str(scratch))
    if not dev_server:
        # Give this run a private production bundle. Restarting must never change the checkout.
        assets = scratch / "test-web"
        shutil.copytree(WEB / "dist", assets)
        isolated.update(CT_NATIVE_TEST_WEB=str(assets))
    command = ["bun", "e2e/hub.ts"]
    if WINDOWS:
        isolated.update(TEMP=str(scratch), TMP=str(scratch), USERPROFILE=str(scratch))
        command = windows_hub(scratch, isolated)
    with contextlib.ExitStack() as stack:
        stack.enter_context(server(command, 8451, "/api/health", isolated))
        if dev_server:
            dev = dict(isolated, CROSSTALK_DEV_HUB="http://127.0.0.1:8451", CROSSTALK_WEB_NO_WATCH="1")
            stack.enter_context(server(["bun", "run", "dev", "--", "--port", "5198"], 5198, "/", dev))
        elif b'id="root"' not in request(8451, "/"):
            raise RuntimeError("Build the web app with bun run build:web first.")
        state = json.loads((scratch / "crosstalk-browser-state-8451.json").read_text())
        if Path(state["workspaceRoot"]).resolve().parent != scratch.resolve():
            raise RuntimeError("The hub is outside the test directory.")
        yield isolated, state["token"]


def seed_chat(token, title, mode):
    request(8451, "/api/chats", token, {"provider": "codex", "name": title, "permissionMode": mode})
    return json.loads(request(8451, "/api/pairing-codes", token))["code"]


@contextlib.contextmanager
def preview_server(scratch):
    """A real hub and production web assets with fictional rooms. Caller holds both locks."""
    scratch = Path(scratch).resolve()
    env = dict(clean_env(), HOME=str(scratch), TMPDIR=str(scratch), CT_NATIVE_PREVIEW=str(scratch))
    if WINDOWS:
        env.update(TEMP=str(scratch), TMP=str(scratch), USERPROFILE=str(scratch))
    with socket.socket() as check:
        if check.connect_ex(("127.0.0.1", PREVIEW_PORT)) == 0:
            raise RuntimeError(f"Port {PREVIEW_PORT} is busy. Stop the other test first.")
    with server(["bun", "../native/preview.ts"], PREVIEW_PORT, "/api/health", env):
        state = json.loads((scratch / f"crosstalk-browser-state-{PREVIEW_PORT}.json").read_text())
        if Path(state["workspaceRoot"]).resolve().parent != scratch or b'preview.js' not in request(PREVIEW_PORT, "/"):
            raise RuntimeError("The preview hub is missing its private directory or web build.")
        yield json.loads(request(PREVIEW_PORT, "/api/pairing-codes", state["token"]))["code"]


def capture(platform, destination):
    destination = Path(destination).resolve()
    destination.mkdir(parents=True, exist_ok=True)
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-preview-", dir=TEMP, ignore_cleanup_errors=WINDOWS) as directory:
        with preview_server(directory) as code:
            env = clean_env()
            if platform == "windows":
                cmd = [sys.executable, "native/windows/Live/run.py", "--pictures", str(destination)]
            elif platform == "android":
                cmd = ["bash", "native/android/ci-previews.sh"]
            else:
                env.update(HOME=directory, TMPDIR=directory, GDK_BACKEND="x11", GSK_RENDERER="cairo",
                           LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1", GTK_A11Y="none")
                cmd = ["xvfb-run", "-a", "-s", "-screen 0 1440x1080x24", "dbus-run-session", "--",
                       "/usr/bin/python3", "-B", "native/linux/previews.py", str(destination)]
            subprocess.run(cmd, cwd=ROOT, env=env, input=code + "\n", text=True, check=True,
                           timeout=780 if platform == "android" else 600)
    selected = env.get("CT_ANDROID_PREVIEW_PASS") if platform == "android" else None
    if selected in ("accessibility", "scale130", "scale200"):
        # Dedicated instrumentation checks validate the requested pass.
        return
    if __package__:
        from .sheet_guard import check_sheet
    else:
        from sheet_guard import check_sheet
    for scheme in ("light", "dark"):
        if selected in ("light", "dark", "themes") and ("light" if selected == "themes" else selected) != scheme:
            continue
        scenes = ("list", "chat", "sheet", "settings", "custom", "console")
        if selected == "themes":
            scenes = ("console", "custom")
        elif platform == "android" and scheme == "light":
            scenes = (scenes[:4] if selected == "light" else scenes) + ("notice", "ended")
        for scene in scenes:
            file = destination / f"a-{platform}-{scene}-{scheme}.png"
            if not file.is_file() or file.stat().st_size < 10000:
                raise RuntimeError(f"Missing or empty preview {file.name}")
        if "sheet" in scenes:
            check_sheet(destination / f"a-{platform}-sheet-{scheme}.png", platform)


def run_client(platform):
    if WINDOWS != (platform == "windows"):
        raise RuntimeError("Run the Windows check on Windows and the other checks on Linux.")
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-test-", dir=TEMP, ignore_cleanup_errors=WINDOWS) as directory:
        with isolated_server(Path(directory)) as (env, token):
            if platform in ("android", "windows"):
                code = seed_chat(token, "Garden planner", "ask")
                if WINDOWS:
                    code += "\n" + json.loads(request(8451, "/api/pairing-codes", token))["code"]
                command = [sys.executable, "native/windows/Live/run.py"] if WINDOWS else ["bash", "native/android/ci-smoke.sh"]
                subprocess.run(command, cwd=ROOT, env=clean_env(),
                               input=code + "\n", text=True, check=True, timeout=360 if WINDOWS else 600)
            else:
                gtk = dict(env, CROSSTALK_LINUX_TEST_HUB="isolated", GDK_BACKEND="x11",
                           GSK_RENDERER="cairo", LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1",
                           GTK_A11Y="none", PYTHONDONTWRITEBYTECODE="1")
                subprocess.run(["xvfb-run", "-a", "dbus-run-session", "--", "/usr/bin/python3",
                                "native/linux/live_test.py"], cwd=ROOT, env=gtk, check=True, timeout=90)


if __name__ == "__main__":
    if sys.argv[1:] == ["windows-core"]:
        with locks(), tempfile.TemporaryDirectory(prefix="ct-native-core-", dir=TEMP, ignore_cleanup_errors=WINDOWS) as directory:
            with preview_server(directory) as code:
                subprocess.run(["dotnet", "native/windows/Tests/bin/Release/net10.0/Tests.dll", "--live-core"],
                               cwd=ROOT, env=clean_env(), input=code + "\n", text=True, check=True, timeout=30)
        sys.exit(0)
    if sys.argv[1:] in (["looks"], ["speed"]):
        speed = sys.argv[1] == "speed"
        if speed:
            os.environ["CT_NATIVE_SPEED"] = "1"
        with locks(), tempfile.TemporaryDirectory(prefix="ct-native-looks-", dir=TEMP, ignore_cleanup_errors=WINDOWS) as directory:
            with preview_server(directory):
                state = json.loads((Path(directory) / "crosstalk-browser-state-8451.json").read_text())
                subprocess.run(["node", "web/e2e/nativeSpeed.mjs" if speed else "web/e2e/nativeLooks.mjs"], cwd=ROOT, env=clean_env(), check=True,
                               input=state["token"], text=True, timeout=300)
        sys.exit(0)
    if len(sys.argv) == 4 and sys.argv[2] == "--pictures" and sys.argv[1] in ("android", "linux", "windows"):
        capture(sys.argv[1], sys.argv[3])
        sys.exit(0)
    if sys.argv[1:] not in (["android"], ["linux"], ["windows"]):
        sys.exit("Use python3 native/test_hub.py followed by android, linux or windows.")
    run_client(sys.argv[1])
