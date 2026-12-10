#!/usr/bin/env python3
"""Builds a double-click launcher for the desktop app in dist/. The launcher points at this project folder.

  python tools/make_app.py             build into dist/
  python tools/make_app.py --install   also copy it to Applications (macOS) or the app menu (Linux)

macOS: dist/LectureClean.app    Windows: dist/LectureClean.vbs (no console window)    Linux: dist/lectureclean.desktop
If you move the project folder, build the launcher again.
"""
import argparse
import platform
import plistlib
import shutil
import stat
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
ICON = ROOT / "assets" / "icon-1024.png"


def make_icns(dst: Path):
    """PNG set to .icns with the tools that ship with macOS."""
    iconset = DIST / "LectureClean.iconset"
    shutil.rmtree(iconset, ignore_errors=True)
    iconset.mkdir(parents=True)
    for size in (16, 32, 64, 128, 256, 512, 1024):
        subprocess.run(["sips", "-z", str(size), str(size), str(ICON), "--out", str(iconset / f"icon_{size}x{size}.png")],
                       check=True, capture_output=True)
    for base in (16, 32, 128, 256, 512):               # the @2x names reuse the double-size file
        shutil.copy(iconset / f"icon_{base * 2}x{base * 2}.png", iconset / f"icon_{base}x{base}@2x.png")
    (iconset / "icon_64x64.png").unlink()
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(dst)], check=True)
    shutil.rmtree(iconset)


def build_mac() -> Path:
    app = DIST / "LectureClean.app"
    shutil.rmtree(app, ignore_errors=True)
    (app / "Contents" / "MacOS").mkdir(parents=True)
    (app / "Contents" / "Resources").mkdir(parents=True)
    make_icns(app / "Contents" / "Resources" / "LectureClean.icns")
    plistlib.dump({"CFBundleName": "LectureClean", "CFBundleDisplayName": "LectureClean", "CFBundleIdentifier": "local.lectureclean.app",
                   "CFBundleExecutable": "LectureClean", "CFBundleIconFile": "LectureClean", "CFBundlePackageType": "APPL",
                   "CFBundleShortVersionString": "1.0", "LSMinimumSystemVersion": "11.0", "NSHighResolutionCapable": True},
                  (app / "Contents" / "Info.plist").open("wb"))
    exe = app / "Contents" / "MacOS" / "LectureClean"
    # A Finder launch has a short PATH. Add the usual places so ffmpeg is found.
    exe.write_text(f'#!/bin/bash\nexport PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"\n'
                   f'cd "{ROOT}" || exit 1\nexec "{ROOT}/.venv/bin/python" "{ROOT}/app.py" "$@"\n')
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return app


def build_windows() -> Path:
    vbs = DIST / "LectureClean.vbs"
    vbs.write_text(f'Set sh = CreateObject("WScript.Shell")\r\nsh.CurrentDirectory = "{ROOT}"\r\n'
                   f'sh.Run """{ROOT}\\.venv\\Scripts\\pythonw.exe"" ""{ROOT}\\app.py""", 0, False\r\n')
    return vbs


def build_linux() -> Path:
    d = DIST / "lectureclean.desktop"
    d.write_text(f"[Desktop Entry]\nType=Application\nName=LectureClean\nComment=Remove noise from lecture recordings\n"
                 f"Exec={ROOT}/.venv/bin/python {ROOT}/app.py\nPath={ROOT}\nIcon={ICON}\nTerminal=false\nCategories=AudioVideo;Audio;\n")
    d.chmod(0o755)
    return d


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--install", action="store_true")
    a = ap.parse_args()
    if not (ROOT / ".venv").exists():
        sys.exit("Run setup first: python setup.py")
    if not ICON.exists():
        subprocess.run([sys.executable, str(ROOT / "tools" / "make_icons.py")], check=True)
    DIST.mkdir(exist_ok=True)
    system = platform.system()
    out = {"Darwin": build_mac, "Windows": build_windows}.get(system, build_linux)()
    print("Built", out)
    if a.install:
        if system == "Darwin":
            dst = Path("/Applications") / out.name
            if not dst.parent.is_dir() or not shutil.os.access(dst.parent, shutil.os.W_OK):
                dst = Path.home() / "Applications" / out.name
                dst.parent.mkdir(exist_ok=True)
            shutil.rmtree(dst, ignore_errors=True)
            shutil.copytree(out, dst, symlinks=True)
            print("Installed", dst)
        elif system == "Linux":
            dst = Path.home() / ".local" / "share" / "applications" / out.name
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(out, dst)
            print("Installed", dst)
        else:
            print("On Windows, right-click LectureClean.vbs, choose Send to, Desktop (create shortcut).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
