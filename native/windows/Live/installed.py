"""Only on a clean Windows CI worker. No account, normal app, private loopback hub."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Thread

if sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS") != "true":
    sys.exit("Run only on the disposable Windows runner.")
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from test_hub import ROOT, TEMP, locks, preview_server, clean_env, request
from scales import measure

# WinUI does not always expose Chromium's descendants to UI Automation. Observe
# the real page in this disposable hub only. Never change the DOM, call its
# controls, write to the bridge, or transmit the contents of a message or file.
OBSERVER = r"""
;(() => {
  const deadline = performance.now() + 300000;
  let pointer, moves = 0, clicks = 0, peak = 0, tick = 0;
  const remove = 'button[aria-label="Remove Planting plan.txt"]';
  addEventListener("pointermove", e => {
    if (e.isTrusted) { pointer = [e.clientX,e.clientY]; moves++; }
  }, true);
  addEventListener("click", e => { if (e.target.closest?.(remove)) clicks++; }, true);
  async function observe() {
    if (performance.now() > deadline) return;
    if (location.hash.split("/")[2] === window.ctGarden && document.querySelector('.composer textarea')) {
      const human = document.querySelectorAll('.msg.human[data-mid]');
      const tray = document.querySelector('.composer-wrap [aria-label="Attachments"]');
      const items = tray?.querySelectorAll(remove) ?? [];
      const total = tray?.querySelectorAll('button[aria-label^="Remove "]').length ?? 0;
      const done = tray?.querySelectorAll('.upload-status.done').length ?? 0;
      const errors = tray?.querySelectorAll('.upload-status.error').length ?? 0;
      const button = items[0], rect = button?.getBoundingClientRect();
      const x = rect ? rect.left + rect.width / 2 : 0, y = rect ? rect.top + rect.height / 2 : 0;
      const visible = !!rect && !button.disabled && rect.width > 0 && rect.height > 0 &&
        button.contains(document.elementFromPoint(x,y));
      peak = Math.max(peak, total);
      const sample = { tick: ++tick, total, expected: items.length, peak, done, errors,
        original: +(human.length === 1 && human[0].dataset.mid === "m_0_q"),
        visible: +visible, clicks, moves,
        hover: +(visible && !!pointer && button.matches(':hover') && button.contains(document.elementFromPoint(...pointer))),
        dx: pointer ? Math.round((x - pointer[0]) * devicePixelRatio) : 0,
        dy: pointer ? Math.round((y - pointer[1]) * devicePixelRatio) : 0 };
      try { await fetch("http://127.0.0.1:PORT/observe",
        {method:"POST", credentials:"omit", referrerPolicy:"no-referrer", body:JSON.stringify(sample)}); }
      catch { /* The harness rejects missing or stale samples. */ }
    }
    setTimeout(observe, 160);
  }
  observe();
})();
"""


@contextmanager
def observe_drop(directory):
    base = Path(directory)
    script, = base.glob("ct-fixture-*/web/preview.js")
    state = base / "drop-state.json"
    origin = "http://127.0.0.1:8451"
    fields = set("tick total expected peak done errors original visible clicks moves hover dx dy".split())

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Origin") != origin or self.path != "/observe" or not 0 < size < 512:
                self.send_error(403)
                return
            sample = json.loads(self.rfile.read(size))
            if set(sample) != fields or not all(type(v) is int and abs(v) < 1000000 for v in sample.values()):
                self.send_error(400)
                return
            temp = state.with_suffix(".tmp")
            temp.write_text(json.dumps(sample), encoding="ascii")
            try:
                temp.replace(state)
            except PermissionError:
                pass  # PowerShell had the previous sample open. Another follows in 160 ms.
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.end_headers()

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        with script.open("a", encoding="utf-8") as out:
            out.write(OBSERVER.replace(":PORT/", f":{server.server_port}/"))
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield state
        finally:
            server.shutdown()
            thread.join()


with locks(), tempfile.TemporaryDirectory(prefix="ct-installed-", dir=TEMP) as directory:
    # Keep the system measurement independent from failures later in setup.
    scale_error = None
    try:
        measure(ROOT, TEMP, preview_server, clean_env)
    except Exception as error:
        # The Windows-hosted runner is expensive. Report the installed launch
        # separately even if a size measurement fails, then fail the job.
        scale_error = error
        print("System text check failed:", type(error).__name__, file=sys.stderr)
    with preview_server(directory) as code, observe_drop(directory) as state:
        room = re.search(rb'window.ctGarden="([A-Za-z0-9_-]+)"', request(8451, "/preview.js"))
        if not room:
            raise RuntimeError("The preview chat is missing.")
        subprocess.run(["pwsh", "-NoProfile", "-STA", "-File", "native/windows/smoke.ps1",
                        "-Installer", str(ROOT / "dist/Crosstalk-windows-x64-setup.exe"), "-Pair"],
                       cwd=ROOT, env=dict(clean_env(), CT_WINDOWS_ROOM=room[1].decode("ascii"), CT_WINDOWS_DROP_STATE=str(state),
                                          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--force-renderer-accessibility"),
                       input=code + "\n", text=True, check=True, timeout=420)
    if scale_error is not None:
        raise scale_error
