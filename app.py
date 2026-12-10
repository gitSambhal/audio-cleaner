#!/usr/bin/env python3
"""LectureClean as a desktop app: the server runs inside the app and the UI opens in its own native window.

  python app.py            open the window
  python app.py --debug    open with the web inspector
Build a double-click launcher with: python tools/make_app.py
"""
import argparse
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
_VPY = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
if Path(sys.prefix).resolve() != (ROOT / ".venv").resolve():     # started with any Python: re-run in the project environment
    if not _VPY.exists():
        sys.exit("Run setup first: python setup.py")
    sys.exit(subprocess.call([str(_VPY), str(Path(__file__).resolve()), *sys.argv[1:]]))

os.chdir(ROOT)                                    # the ClearerVoice worker needs the project root as working folder
sys.path.insert(0, str(ROOT))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--debug", action="store_true")
    a = ap.parse_args()
    import uvicorn
    import webview
    from server.app import app

    port = free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    threading.Thread(target=server.run, daemon=True).start()
    url = f"http://127.0.0.1:{port}"
    for _ in range(100):                          # wait until the server answers
        try:
            urllib.request.urlopen(url + "/api/health", timeout=1).read()
            break
        except Exception:
            time.sleep(0.1)
    else:
        sys.exit("The server did not start.")

    webview.settings["ALLOW_DOWNLOADS"] = True
    win = webview.create_window("LectureClean", url, width=1180, height=860, min_size=(760, 560), text_select=True)

    def on_closing():                             # ask before closing while a file is processing
        try:
            jobs = __import__("json").loads(urllib.request.urlopen(url + "/api/jobs", timeout=2).read())
            jobs = jobs.get("jobs", jobs) if isinstance(jobs, dict) else jobs
            busy = [j for j in jobs if j.get("status") not in ("done", "error", "canceled", "interrupted", "queued")]
        except Exception:
            busy = []
        return True if not busy else win.create_confirmation_dialog("LectureClean", "A file is still processing. Quit and stop it?")

    if sys.platform == "darwin":                  # show our icon in the Dock instead of the Python icon
        try:
            from AppKit import NSApplication, NSImage
            NSApplication.sharedApplication().setApplicationIconImage_(
                NSImage.alloc().initByReferencingFile_(str(ROOT / "assets" / "icon-1024.png")))
        except Exception:
            pass
    win.events.closing += on_closing
    webview.start(debug=a.debug)
    server.should_exit = True


if __name__ == "__main__":
    main()
