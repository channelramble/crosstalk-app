"""Change the disposable CI desktop's text-size setting, verify it from WinUI, restore it."""
import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import winreg


def save_capture(root, scratch, scale):
    filename = f"a-windows-rtl-system-{scale}.png"
    image = Path(scratch) / filename
    if image.stat().st_size < 10000:
        raise RuntimeError("Empty Windows system text capture.")
    pictures = root / "pictures"
    pictures.mkdir(exist_ok=True)
    with image.open("rb") as source:
        if source.read(8) != b"\x89PNG\r\n\x1a\n":
            raise RuntimeError("Expected a PNG from the Windows application.")
        source.seek(0)
        with (pictures / filename).open("xb") as target:
            shutil.copyfileobj(source, target)


def measure(root, temp, server, env):
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or os.environ.get("GITHUB_ACTIONS") != "true":
        raise RuntimeError("Text-size checks require the disposable Windows worker.")
    send = ctypes.windll.user32.SendMessageTimeoutW
    send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPCWSTR,
                     wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
    name = "TextScaleFactor"
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Accessibility") as key:
        try:
            previous = winreg.QueryValueEx(key, name)
        except FileNotFoundError:
            previous = None

        def change(setting):
            if setting is None:
                try:
                    winreg.DeleteValue(key, name)
                except FileNotFoundError:
                    pass
            else:
                winreg.SetValueEx(key, name, 0, setting[1], setting[0])
            # HWND_BROADCAST, WM_SETTINGCHANGE, SMTO_ABORTIFHUNG.
            send(0xFFFF, 0x1A, 0, "Accessibility", 2, 500, None)

        binary = root / "native/windows/artifacts/fixture/Crosstalk.exe"
        if not binary.exists():
            raise RuntimeError("Build the WinUI fixture before measuring text.")
        try:
            measured = 0
            failures = []
            scales = (100, 130, 200, 225)
            for scale in scales:
                try:
                    change((scale, winreg.REG_DWORD))
                    with tempfile.TemporaryDirectory(prefix="ct-scale-", dir=temp, ignore_cleanup_errors=True) as scratch:
                        with server(scratch) as code:
                            environ = dict(env(), TEMP=scratch, TMP=scratch)
                            result = subprocess.run([binary, "--capture", "--scale-" + str(scale)],
                                                    cwd=scratch, env=environ, input=code + "\n", text=True, timeout=90)
                            if result.returncode == 77:
                                print(f"::warning::Skipped {scale}% text comparison. Windows did not apply the requested setting.")
                            else:
                                if scale >= 200 and (result.returncode == 0 or (Path(scratch) / f"a-windows-rtl-system-{scale}.png").is_file()):
                                    save_capture(root, scratch, scale)
                                result.check_returncode()
                                measured += 1
                except Exception as error:
                    failures.append(error)
                    print(f"::error::{scale}% text measurement failed ({type(error).__name__}).", flush=True)
            print(f"Measured {measured} of {len(scales)} system text settings on actual rendered messages.")
            if failures:
                raise failures[0]
        finally:
            change(previous)
