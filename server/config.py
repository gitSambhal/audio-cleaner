import os
import sys
from pathlib import Path


def venv_python(env: Path) -> Path:
    """Python of a virtual environment on any OS."""
    return env / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
JOBS_DIR = DATA / "jobs"
OUTPUT_DIR = ROOT / "output"
WEB_DIR = ROOT / "web"
WORKERS = ROOT / "workers"
PY_DF = Path(sys.executable)                 # server env also runs DeepFilterNet
PY_CV = venv_python(ROOT / ".venv-cv")        # ClearerVoice env
CHECKPOINTS = ROOT / "checkpoints"
for d in (JOBS_DIR, OUTPUT_DIR):
    d.mkdir(parents=True, exist_ok=True)

# Stage plans: (key, label, weight). Weights add up to 1.
PLANS = {
    "fast":    [("prepare", "Preparing", .05), ("denoise", "Removing noise", .60), ("master", "Mastering", .25), ("analyze", "Analyzing", .10)],
    "quality": [("prepare", "Preparing", .05), ("denoise", "Removing noise", .60), ("master", "Mastering", .25), ("analyze", "Analyzing", .10)],
    "studio":  [("prepare", "Preparing", .04), ("denoise", "Removing noise", .58), ("restore", "Polishing voice", .08), ("master", "Mastering", .20), ("analyze", "Analyzing", .10)],
}
MODE_INFO = {
    "fast": "DeepFilterNet3. About 30x faster than real time.",
    "quality": "MossFormer2. Stronger noise removal, about 10x real time.",
    "studio": "Quality plus a gentle polish: a second noise pass and a de-esser. Adds no invented sound.",
}
