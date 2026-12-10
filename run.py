#!/usr/bin/env python3
"""Starts the local server and opens the app in your browser. Works on macOS, Linux and Windows.

  python run.py [--port 8765] [--no-browser]
"""
import argparse
import platform
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VPY = ROOT / ".venv" / ("Scripts/python.exe" if platform.system() == "Windows" else "bin/python")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    if not VPY.exists():
        print("Run setup first: python setup.py")
        return 1
    url = f"http://127.0.0.1:{a.port}"
    if not a.no_browser:
        threading.Thread(target=lambda: (time.sleep(1.5), webbrowser.open(url)), daemon=True).start()
    print(f"LectureClean on {url}  (Ctrl+C to stop)")
    try:
        return subprocess.call([str(VPY), "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1",
                                "--port", str(a.port), "--log-level", "warning"], cwd=ROOT)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
