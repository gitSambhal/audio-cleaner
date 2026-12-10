#!/usr/bin/env python3
"""One-time setup on macOS, Linux and Windows. Creates two Python environments (the models need different torch versions).

  python setup.py            normal install
  python setup.py --cpu      Linux or Windows without an NVIDIA GPU: smaller CPU-only torch download
"""
import argparse
import platform
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OK_PY = ((3, 10), (3, 12))        # torch 2.2.2 has wheels for Python 3.10 to 3.12
CPU_INDEX = "https://download.pytorch.org/whl/cpu"


def venv_python(env: Path) -> Path:
    return env / ("Scripts/python.exe" if platform.system() == "Windows" else "bin/python")


def ffmpeg_help() -> str:
    s = platform.system()
    if s == "Darwin":
        return "brew install ffmpeg"
    if s == "Windows":
        return "winget install Gyan.FFmpeg   (then open a new terminal)"
    return "sudo apt install ffmpeg   (or: sudo dnf install ffmpeg)"


def uv_help() -> str:
    return {"Darwin": "brew install uv", "Windows": "winget install astral-sh.uv"}.get(platform.system(), "pip install uv") \
        + "   (or see https://docs.astral.sh/uv/)"


def find_python():
    """A Python 3.10 to 3.12 that can make a venv, when uv is not installed."""
    v = sys.version_info[:2]
    if OK_PY[0] <= v <= OK_PY[1]:
        return [sys.executable]
    for minor in (12, 11, 10):
        exe = shutil.which(f"python3.{minor}")
        if exe:
            return [exe]
        if platform.system() == "Windows" and shutil.which("py"):
            r = subprocess.run(["py", f"-3.{minor}", "-c", "pass"], capture_output=True)
            if r.returncode == 0:
                return ["py", f"-3.{minor}"]
    return None


def run(cmd):
    print("  $", " ".join(str(c) for c in cmd))
    subprocess.run([str(c) for c in cmd], check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cpu", action="store_true", help="use the CPU-only torch build (Linux, Windows)")
    a = ap.parse_args()

    missing = [t for t in ("ffmpeg", "ffprobe") if not shutil.which(t)]
    if missing:
        print(f"{' and '.join(missing)} not found in PATH.\nInstall it with: {ffmpeg_help()}")
        return 1

    uv = shutil.which("uv")
    py = None
    if not uv:
        py = find_python()
        if not py:
            print("Need either uv or Python 3.10 to 3.12.\nInstall uv with: " + uv_help())
            return 1
    print("Using", "uv" if uv else " ".join(py))

    for env, req in ((ROOT / ".venv", "requirements.txt"), (ROOT / ".venv-cv", "requirements-cv.txt")):
        vpy = venv_python(env)
        if not vpy.exists():
            print(f"Creating {env.name}")
            run([uv, "venv", "--python", "3.12", env] if uv else [*py, "-m", "venv", env])
        extra = ["--extra-index-url", CPU_INDEX] if a.cpu and platform.system() != "Darwin" else []
        print(f"Installing {req} (this downloads a few GB the first time)")
        if uv:
            run([uv, "pip", "install", "--python", vpy, "-r", ROOT / req, *extra])
        else:
            run([vpy, "-m", "pip", "install", "--upgrade", "pip"])
            run([vpy, "-m", "pip", "install", "-r", ROOT / req, *extra])

    print("Checking the install")
    run([venv_python(ROOT / ".venv"), "-c", "import torch, df, fastapi, uvicorn, soundfile; print('server env ok')"])
    run([venv_python(ROOT / ".venv-cv"), "-c", "import clearvoice, soundfile; print('quality env ok')"])
    print("\nSetup done. Start the app with: python run.py\nClean files from the terminal with: python cli.py --help")
    return 0


if __name__ == "__main__":
    sys.exit(main())
