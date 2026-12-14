"""Runs one file through decode -> denoise (-> restore) -> master -> analyze."""
import collections, os, shutil, subprocess, threading, time
from pathlib import Path
from typing import Callable

from . import media
from .config import CHECKPOINTS, PLANS, PY_CV, PY_DF, ROOT, WORKERS
from .media import MediaError
from .models import pick_formats


class Canceled(Exception):
    pass


class Runner:
    """Holds the live subprocess so a cancel can stop it right away."""
    def __init__(self):
        self.proc = None
        self.canceled = False
        self.lock = threading.Lock()

    def set_proc(self, p):
        with self.lock:
            self.proc = p
            if self.canceled:
                p.kill()

    def cancel(self):
        with self.lock:
            self.canceled = True
            if self.proc and self.proc.poll() is None:
                self.proc.kill()

    def check(self):
        if self.canceled:
            raise Canceled()


def run_worker(runner: Runner, engine: str, args: list, on_progress: Callable[[float], None]):
    py = PY_DF if engine == "df" else PY_CV
    script = WORKERS / ("df_worker.py" if engine == "df" else "cv_worker.py")
    if not Path(py).exists():
        raise MediaError("ENGINE_MISSING", "The model environment is not installed.", "Run ./setup.sh in the project folder.", )
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONWARNINGS="ignore", TOKENIZERS_PARALLELISM="false")
    p = subprocess.Popen([str(py), str(script), *args], cwd=ROOT, env=env, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", bufsize=1)
    runner.set_proc(p)
    tail = collections.deque(maxlen=12)
    t = threading.Thread(target=lambda: [tail.append(l.rstrip()) for l in p.stderr], daemon=True)
    t.start()
    for line in p.stdout:
        if line.startswith("PROGRESS "):
            try:
                on_progress(float(line.split()[1]))
            except ValueError:
                pass
    p.wait()
    t.join(timeout=5)
    runner.check()
    if p.returncode != 0:
        msgs = [l for l in tail if l and "warn" not in l.lower()]
        last = msgs[-1] if msgs else f"worker exited with code {p.returncode}"
        if "No space left" in " ".join(tail):
            raise MediaError("OUT_OF_DISK", "The disk is full.", "Free some space and retry.")
        raise MediaError("ENGINE_FAILED", last[:300], "Retry with another mode, or check the worker log.")


def process(job: dict, runner: Runner, report: Callable[[str, float], None]) -> dict:
    """Returns result dict. report(stage_key, stage_progress 0..1) is called often."""
    jd = Path(job["dir"])
    s = job["settings"]
    dur = job["duration"]
    src = Path(job["src"])
    plan = PLANS[s["mode"]]
    on_proc = runner.set_proc
    wav_in, wav_a, wav_b = jd / "in.wav", jd / "stage_a.wav", jd / "stage_b.wav"

    # 1. prepare
    report("prepare", 0.0)
    media.decode(src, wav_in, dur, lambda p: report("prepare", p), on_proc)
    runner.check()
    lufs_in = media.loudness_of(wav_in, dur, on_proc)
    runner.check()

    # 2. denoise
    current = wav_in
    if s["mode"] == "fast":
        run_worker(runner, "df", ["--in", str(wav_in), "--out", str(wav_a), "--strength", str(s["strength"])],
                   lambda p: report("denoise", p))
    else:
        run_worker(runner, "cv", ["--task", "se", "--in", str(wav_in), "--out", str(wav_a), "--strength", str(s["strength"])],
                   lambda p: report("denoise", p))
    current = wav_a
    # 3. restore (studio only)
    if s["mode"] == "studio":
        if not (CHECKPOINTS / "MossFormer2_SR_48K" / "last_best_checkpoint.pt").exists() and not any(
                (CHECKPOINTS / "MossFormer2_SR_48K").glob("*.pt")):
            report("restore", 0.0)  # first run downloads the model
        run_worker(runner, "cv", ["--task", "sr", "--device", "cpu", "--in", str(wav_a), "--out", str(wav_b), "--strength", "1.0"],
                   lambda p: report("restore", p))
        current = wav_b
    runner.check()

    # 4. master + encode (optionally with shorter pauses)
    fmts = pick_formats(s)
    ext = media.FORMATS[fmts[0]][0]
    out_tmp = jd / f"out.{ext}"
    master_fmt = fmts[0] if len(fmts) == 1 else "flac"      # several formats: master once, lossless, then convert
    master_tmp = out_tmp if len(fmts) == 1 else jd / "master.flac"
    report("master", 0.0)
    pauses = media.find_pauses(current)
    segs, out_dur, to_master = None, dur, current
    if s.get("shorten_pauses") and pauses:
        wav_t = jd / "trim.wav"
        segs, out_dur = media.shorten(current, wav_t, pauses)
        to_master = wav_t
    runner.check()
    media.master(to_master, master_tmp, out_dur, master_fmt, s["lufs"], s["normalize"],
                 lambda p: report("master", p), on_proc)
    runner.check()
    extras = []
    if len(fmts) > 1:
        for f in fmts:
            dst = jd / f"out.{f}"
            if f == "flac":
                shutil.copyfile(master_tmp, dst)
            else:
                media.convert(master_tmp, dst, f, out_dur, on_proc)
            runner.check()
            extras.append({"ext": f, "tmp": str(dst)})
        master_tmp.unlink(missing_ok=True)
        out_tmp = Path(extras[0]["tmp"])

    # 5. analyze (waveforms, spectrograms, loudness)
    report("analyze", 0.0)
    if s.get("skip_analyze"):      # the CLI needs only the loudness numbers
        lufs_out = media.loudness_of(out_tmp, out_dur, on_proc)
        for f in (wav_in, wav_a, wav_b, jd / "trim.wav"):
            f.unlink(missing_ok=True)
        return {"out_tmp": str(out_tmp), "ext": ext, "extras": extras, "lufs_in": lufs_in, "lufs_out": lufs_out, "peaks_in": [],
                "peaks_out": [], "spec_start": 0, "spec_len": 0, "spec_start_out": 0, "pauses": pauses,
                "segs": segs, "out_duration": out_dur, "shortened": segs is not None}
    pk_in = media.peaks(wav_in)
    pk_out = media.peaks(to_master)
    report("analyze", 0.4)
    def window(total):
        return (max(0.0, min(total / 2 - 15, total - 30)) if total > 30 else 0.0), min(30.0, total)
    start, length = window(dur)
    start_out, length_out = window(out_dur)
    media.spectrogram(wav_in, jd / "spec_in.png", start, length, on_proc)
    media.spectrogram(out_tmp, jd / "spec_out.png", start_out, length_out, on_proc)
    lufs_out = media.loudness_of(out_tmp, out_dur, on_proc)
    report("analyze", 1.0)

    for f in (wav_in, wav_a, wav_b, jd / "trim.wav"):   # free disk space
        f.unlink(missing_ok=True)
    return {"out_tmp": str(out_tmp), "ext": ext, "extras": extras, "lufs_in": lufs_in, "lufs_out": lufs_out,
            "peaks_in": pk_in, "peaks_out": pk_out, "spec_start": start, "spec_len": length,
            "spec_start_out": start_out, "pauses": pauses, "segs": segs, "out_duration": out_dur,
            "shortened": segs is not None}
