"""Run the installed Debian app in a private Ubuntu desktop and audit its AT-SPI tree."""
from __future__ import annotations

from contextlib import contextmanager
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_hub import isolated_server, locks, seed_chat

APP = Path("/usr/bin/crosstalk-desktop")
TITLE = "Window garden"
ADDRESS = "http://127.0.0.1:8451"
HOME = Path.home()


def wait(description, find, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = find()
        if value:
            return value
        time.sleep(.15)
    raise TimeoutError(description)


def xdo(*args):
    result = subprocess.run(["xdotool", *args], check=False, capture_output=True, text=True, timeout=4)
    return result.stdout.splitlines()


def key(name):
    subprocess.run(["xdotool", "key", "--clearmodifiers", name], check=True)
    time.sleep(.15)


@contextmanager
def launch(**settings):
    """No test mode, script injection or source checkout on the installed app's module path."""
    process = subprocess.Popen([APP], env=dict(os.environ, **settings))
    try:
        def own_window():
            if process.poll() is not None:
                raise RuntimeError("The installed app exited before showing a window.")
            return xdo("search", "--onlyvisible", "--pid", str(process.pid))

        window = wait("Crosstalk window", own_window)[-1]
        mode = Path(f"/proc/{process.pid}/attr/current").read_text().rstrip("\0\n")
        if "crosstalk-desktop" not in mode:
            raise RuntimeError("The installed launcher did not enter its AppArmor profile.")
        print("AppArmor:", mode, flush=True)
        xdo("windowfocus", "--sync", window)
        yield process.pid, window
    finally:
        if process.poll() is None:
            key("ctrl+q")
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=5)


def descendants(node, depth=0):
    # Follow the embedded AT-SPI socket into the WebKit process too. The
    # document has real controls of its own and is part of the same Tab cycle.
    if depth > 40:
        raise AssertionError("Unexpected accessibility tree depth")
    for entry in node:
        if entry is None:
            continue
        yield entry
        yield from descendants(entry, depth + 1)


def belongs_to(owner, pid):
    """The installed process or one of its own children, including sandbox proxies."""
    for _ in range(40):
        if owner <= 1:
            break
        if owner == pid:
            return True
        try:
            status = Path(f"/proc/{owner}/status").read_text()
            owner = next(int(line.split()[1]) for line in status.splitlines() if line.startswith("PPid:"))
        except (OSError, StopIteration, ValueError):
            break
    return False


def app_nodes(desktop, pid, include_web):
    for app in desktop:
        if app is None:
            continue
        owner = app.get_process_id()
        if owner == pid or (include_web and belongs_to(owner, pid)):
            app.clear_cache()
            yield from descendants(app)


def read_tree(pid, inspect, timeout=3, *, include_web=False):
    """Read one current tree, discarding the whole read if GTK replaces a widget."""
    import pyatspi
    from gi.repository import GLib

    context = GLib.MainContext.default()
    deadline = time.monotonic() + timeout
    while True:
        # pyatspi caches children and focus. Our synchronous test has no GTK
        # main loop, so service queued removals and focus events before reading.
        while context.pending():
            context.iteration(False)
        desktop = pyatspi.Registry.getDesktop(0)
        try:
            return inspect(app_nodes(desktop, pid, include_web))
        except (GLib.Error, IndexError) as error:
            # The Connect alert and pairing screen disappear together. GTK can
            # drop an accessible between enumerating it and reading its role.
            # Never continue with a partial audit or retry an activation.
            if isinstance(error, GLib.Error) and error.domain != "atspi_error":
                raise
            if time.monotonic() >= deadline:
                raise
            desktop.clear_cache()
            time.sleep(.075)


def named(pid, name):
    return read_tree(pid, lambda nodes: any(name in (node.name or "") for node in nodes))


def click(node):
    action = node.queryAction()
    if not action.nActions or not action.doAction(0):
        raise RuntimeError("Couldn’t activate the named control")


def web_document(source, pid):
    """Resolve a focus event to this app's embedded document, never another window's."""
    node = source
    document = None
    for _ in range(40):
        if node is None:
            break
        role = node.getRoleName()
        if role == "document web":
            document = node
        elif role == "document text" and node.name == "Crosstalk workspace":
            return document if node.get_process_id() == pid else None
        elif role == "application":
            if node.get_process_id() == pid:
                return document
            break
        node = node.parent
    # A detached WebKit plug can lose its parent reference. Verify that
    # its own AT-SPI connection belongs to the app process tree instead.
    if document is not None and belongs_to(document.get_process_id(), pid):
        return document
    return None


class WebFocus:
    """Remember real focus events for one key, including WebKit's remote subtree."""
    def __init__(self):
        self.sources = []
        self.count = 0
        self.document = None
        self.recording = False

    def changed(self, event):
        if event.detail1:
            self.count += 1
            if self.recording and event.source not in self.sources:
                self.sources.append(event.source)
        elif event.source in self.sources:
            self.sources.remove(event.source)

    def read(self, pid, nodes):
        # The same plug can be reached through both the host and a process root.
        tree = []
        for node in nodes:
            if node not in tree:
                tree.append(node)
        embedded = next((n for n in tree if n.getRoleName() == "document web"), None)
        if embedded is not None:
            self.document = embedded
        # A WebKit plug can emit focus changes without appearing in GTK's
        # cached descendants. Resolve its source after GLib drains the queue.
        events = []
        for source in tuple(self.sources):
            if source.getRoleName() in {"push button", "link", "entry", "document web"}:
                page = web_document(source, pid)
                if page is not None:
                    self.document = page
                    events.append(source)
        if self.document is None:
            return tree, [], []
        self.document.clear_cache()
        children = list(descendants(self.document))
        # A remote object can send a focus event before its parent reports
        # the child. Retain only sources verified against this process above.
        for source in events:
            if source not in children:
                children.append(source)
        tree.extend(child for child in children if child not in tree)
        return tree, children, events


def audit(pid, web):
    import pyatspi

    def snapshot(nodes):
        # Count both Settings buttons. A WebKit child and the embedded
        # document can have focus simultaneously in their own processes.
        nodes, page, web_events = web.read(pid, nodes)
        occurrences = {}
        controls = []
        focused = []
        on_page = []
        for node in nodes:
            states = node.getState()
            if not states.contains(pyatspi.STATE_FOCUSABLE) or not states.contains(pyatspi.STATE_SENSITIVE):
                continue
            role = node.getRoleName()
            if role in {"frame", "panel", "scroll pane", "list", "list box", "filler", "viewport", "document web"}:
                continue  # structural containers, still traversed above
            name = (node.name or "").strip()
            if not name and role in {"entry", "toggle button"} and node.parent:
                # GtkSearchEntry and GtkMenuButton delegate keyboard focus.
                name = (node.parent.name or "").strip()
            pair = (role, name)
            occurrences[pair] = occurrences.get(pair, 0) + 1
            identity = (*pair, occurrences[pair])
            controls.append(identity)
            if states.contains(pyatspi.STATE_FOCUSED) or node in web_events:
                focused.append(identity)
                if node in page:
                    on_page.append(identity)
        return controls, focused, on_page

    ordered, _, _ = read_tree(pid, snapshot, include_web=True)
    web.recording = True
    print("AT-SPI controls including WebKit:", ordered, flush=True)
    errors = []
    failures = [item for item in ordered if not item[1] or item[0] in {"", "invalid", "unknown"}]
    if failures:
        errors.append(f"Missing names or roles: {failures}")

    page_order = []

    def pressed(accelerator):
        web.sources.clear()
        key(accelerator)
        controls, focused, page = read_tree(pid, snapshot, include_web=True)
        # The first focus event can reveal a previously detached subtree.
        # Audit every control in it, including ones that never receive Tab.
        for item in controls:
            if item not in ordered:
                ordered.append(item)
                if not item[1] or item[0] in {"", "invalid", "unknown"}:
                    errors.append(f"Missing name or role: {item}")
        if accelerator == "Tab":
            page_order.extend(item for item in page if item not in page_order)
        return focused

    # Check the reverse path from the search field to both title-bar menus.
    pressed("ctrl+k")
    back = pressed("shift+Tab") + pressed("shift+Tab")
    print("AT-SPI Shift+Tab from search:", back, flush=True)
    if [item[1] for item in back] != ["Main menu", "New chat"]:
        errors.append("Shift+Tab did not reach the two header menus from search")

    focused = pressed("ctrl+k")
    visited = []
    wrapped = False
    for _ in range(len(ordered) * 2 + 12):
        if visited and visited[0] in focused and len(visited) > 2:
            wrapped = True
            break
        for item in focused:
            if item not in visited:
                visited.append(item)
        focused = pressed("Tab")
    print("AT-SPI Tab order:", visited, flush=True)
    print("AT-SPI WebKit document found:", web.document is not None, flush=True)
    print("AT-SPI WebKit Tab order:", page_order, flush=True)
    if not wrapped:
        errors.append("Tab did not return to search after traversing the window")
    missed = [item for item in ordered if item not in visited]
    if missed:
        errors.append(f"Controls unreachable using Tab: {missed}")

    names = [name for _, name, _ in visited]
    if not names or names[0] != "Search chats":
        errors.append("Search did not receive Ctrl+K")
    row = next((i for i, name in enumerate(names) if TITLE in name), None)
    if row is None or any(name in {"Main menu", "New chat", "Settings"} for name in names[:row]):
        errors.append("Tab skipped from search past the list")
    # Check real focus stops in each group, even if the toolkit fails to
    # advertise them as focusable in the first snapshot.
    for group in (("Screen", "Bookmarks", "Terminal", "Settings"),
                  ("Minimize", "Maximize", "Close"), ("New chat", "Main menu")):
        if not all(label in names for label in group):
            errors.append(f"Missing Tab stops: {[label for label in group if label not in names]}")
        elif [names.index(label) for label in group] != sorted(names.index(label) for label in group):
            errors.append(f"Unexpected Tab order for {group}")
    web_names = [name for role, name, _ in page_order if role == "push button"]
    required = ("Skip the welcome steps", "Start a chat", "Pair a phone", "Start a group chat")
    if not all(label in web_names for label in required):
        errors.append(f"Missing WebKit Tab stops: {[label for label in required if label not in web_names]}")
    elif [web_names.index(label) for label in required] != sorted(web_names.index(label) for label in required):
        errors.append("The welcome buttons did not receive focus in reading order")
    if "Crosstalk workspace" not in names:
        errors.append("The named WebKit host did not receive keyboard focus")
    if errors:
        raise AssertionError("; ".join(errors))


def text_height(pid):
    from gi.repository import Atspi

    def measure(nodes):
        for node in nodes:
            if node.getRoleName() == "label" and node.name == TITLE:
                return node.queryComponent().getExtents(Atspi.CoordType.WINDOW).height
        return None

    return wait("Rendered GTK chat title", lambda: read_tree(pid, measure), timeout=6)


@contextmanager
def large_text():
    # Set X11's actual desktop preference on this private display. Without an
    # XSettings manager GTK 4.14 ignores Xft DPI from its settings.ini file.
    config = HOME / "large-text.conf"
    config.write_text('Xft/DPI 196608\nGtk/EnableAnimations 0\nGtk/FontName "Cantarell 11"\n')
    manager = subprocess.Popen(["xsettingsd", "-c", config])
    try:
        time.sleep(.45)
        if manager.poll() is not None:
            raise RuntimeError("The private desktop settings manager did not start")
        yield
    finally:
        if manager.poll() is None:
            manager.terminate()
            manager.wait(timeout=5)


def start_accessibility():
    # GTK_A11Y selects GTK's backend only. Request accessibility for the
    # entire disposable desktop before WebKit starts its separate processes.
    from gi.repository import Gio, GLib
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    for name in ("IsEnabled", "ScreenReaderEnabled"):
        request = GLib.Variant("(ssv)", ("org.a11y.Status", name, GLib.Variant("b", True)))
        bus.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.freedesktop.DBus.Properties",
                      "Set", request, None, Gio.DBusCallFlags.NONE, 5000, None)

    # WebKit's plug exports the child count separately from its cache.
    # Ask the AT-SPI client for live data before connecting to the private bus.
    os.environ["ATSPI_NO_CACHE"] = "1"
    import pyatspi
    web = WebFocus()
    pyatspi.Registry.registerEventListener(web.changed, "object:state-changed:focused")
    pyatspi.Registry.getDesktop(0)
    del os.environ["ATSPI_NO_CACHE"]
    return web


def start_keyring():
    # This bus, its keyring and its random password last only for this single test.
    daemon = subprocess.run(["gnome-keyring-daemon", "--unlock", "--components=secrets"],
                            input=secrets.token_hex(16).encode(), stdout=subprocess.PIPE, check=True, timeout=10)
    for line in daemon.stdout.decode().splitlines():
        if line.startswith("GNOME_KEYRING_CONTROL="):
            os.environ["GNOME_KEYRING_CONTROL"] = line.split("=", 1)[1]
    subprocess.run(["gnome-keyring-daemon", "--start", "--components=secrets"],
                   stdout=subprocess.DEVNULL, check=True, timeout=10)


def pairing_smoke(command, inspect=None, settle=0):
    if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("Use a fresh hosted runner")
    start_keyring()
    start_accessibility()
    import pyatspi
    from gi.repository import GLib
    desktop = pyatspi.Registry.getDesktop(0)
    prior = {node.get_process_id() for node in desktop if node}
    process = subprocess.Popen(command)
    try:
        def visible():
            if process.poll() is not None:
                raise RuntimeError("The installed app stopped before pairing")
            context = GLib.MainContext.default()
            while context.pending():
                context.iteration(False)
            try:
                # Flatpak may expose a proxy PID. Only consider new trees on
                # this private bus, and require the actual form in one tree.
                desktop.clear_cache()
                for node in desktop:
                    if node and node.get_process_id() not in prior:
                        node.clear_cache()
                        names = {item.name for item in descendants(node)}
                        if {"Connect to a machine", "Connect"} <= names:
                            return xdo("search", "--onlyvisible", "--name", "^Crosstalk$")
            except (GLib.Error, IndexError):
                return False
        window = wait("Installed app pairing form over AT-SPI", visible, timeout=45)[0]
        print("Found Connect to a machine and Connect over AT-SPI in a new application.", flush=True)
        xdo("getwindowgeometry", window)
        if inspect:
            inspect(process)
        time.sleep(settle)
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=8)


def desktop(pictures):
    if HOME.parent != Path("/tmp") or not HOME.name.startswith("ct-native-installed-") or HOME != Path(os.environ["TMPDIR"]):
        raise RuntimeError("The installed-app test needs a fresh, isolated home directory")
    start_keyring()
    web = start_accessibility()
    code = sys.stdin.readline().strip()
    failures = []
    normal_height = None
    with launch() as (pid, window):
        wait("Pairing page", lambda: named(pid, "Connect to a machine"))
        uri = "crosstalk://pair?url=" + quote(ADDRESS, safe="") + "#pair=" + code
        if subprocess.run([APP, uri], timeout=8).returncode:
            raise RuntimeError("The pairing link didn’t open.")
        wait("Pairing confirmation", lambda: named(pid, "Connect to this machine?"))
        # The connect button in the alert follows the underlying pairing page.
        buttons = wait("Connect button", lambda: read_tree(
            pid, lambda nodes: [n for n in nodes if n.name == "Connect" and "button" in n.getRoleName()]))
        click(buttons[-1])
        wait("Paired native list", lambda: named(pid, TITLE))
        print("Installed app paired with the disposable hub.", flush=True)
        time.sleep(1)
        try:
            xdo("windowfocus", "--sync", window)
            audit(pid, web)
        except Exception as error:
            failures.append(str(error))
            print("AT-SPI audit failed:", error, flush=True)
        finally:
            web.recording = False
            web.sources.clear()
        print("AT-SPI focus events:", web.count, flush=True)
        try:
            normal_height = text_height(pid)
        except Exception as error:
            failures.append(str(error))

    # Restart with the same isolated keyring and a fresh GTK settings instance.
    locales = subprocess.check_output(["locale", "-a"], text=True).splitlines()
    arabic = next((v for v in locales if v.startswith("ar_") and "utf" in v.lower()), "C.UTF-8")
    with large_text(), launch(LANGUAGE="ar", LC_ALL=arabic,
                              ADW_DEBUG_HIGH_CONTRAST="1") as (pid, window):
        xdo("windowsize", window, "1800", "1200")
        xdo("windowmove", window, "0", "0")
        wait("Restored native list in large type", lambda: named(pid, TITLE))
        time.sleep(2)
        file = pictures / "b-linux-accessibility.png"
        subprocess.run(["import", "-window", window, file], check=True, timeout=10)
        if file.stat().st_size < 10000:
            raise AssertionError("Empty accessibility screenshot")
        large_height = text_height(pid)
        print("GTK chat title height at 100% and 200% in pixels:", normal_height, large_height, flush=True)
        if not normal_height or large_height < normal_height * 1.75:
            failures.append("The requested 200% desktop text did not enlarge the rendered chat title")
    if failures:
        raise AssertionError("; ".join(failures))


def run(pictures):
    knob = Path("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
    if not APP.is_file() or not knob.is_file() or knob.read_text().strip() != "1":
        raise RuntimeError("Install the .deb on Ubuntu 24.04 with the default user namespace restrictions first")
    pictures.mkdir(parents=True, exist_ok=True)
    with locks(), tempfile.TemporaryDirectory(prefix="ct-native-installed-", dir="/tmp") as scratch:
        with isolated_server(Path(scratch)) as (env, token):
            for key in list(env):
                if key.startswith(("DBUS_", "GNOME_KEYRING_", "AT_SPI_", "WEBKIT_", "GTK_", "XDG_")):
                    del env[key]
            for key in ("RUNTIME_DIR", "CONFIG_HOME", "DATA_HOME", "CACHE_HOME", "STATE_HOME"):
                path = Path(scratch) / key.lower()
                path.mkdir(mode=0o700)
                env["XDG_" + key] = str(path)
            env.update(GDK_BACKEND="x11", GTK_A11Y="atspi", GSK_RENDERER="cairo",
                       LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1", LANG="C.UTF-8")
            code = seed_chat(token, TITLE, "ask")
            subprocess.run(["xvfb-run", "-a", "-s", "-screen 0 2048x1400x24", "dbus-run-session", "--",
                            "/usr/bin/python3", "-B", __file__, "--desktop", pictures],
                           input=code + "\n", text=True, env=env, check=True, timeout=150)


if __name__ == "__main__":
    output = Path(sys.argv[-1]).resolve()
    if sys.argv[1] == "--pairing":
        pairing_smoke(sys.argv[2:])
    elif sys.argv[1] == "--desktop":
        desktop(output)
    else:
        run(output)
