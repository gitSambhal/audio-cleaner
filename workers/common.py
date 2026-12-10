"""Shared helpers for the engine workers.

Worker protocol (one process per file and stage):
  stdout line "PROGRESS <0..1>"  progress of this stage
  exit code 0                    success
  non-zero exit + last stderr line   failure
"""
import sys
import numpy as np
import soundfile as sf


def progress(p: float) -> None:
    print(f"PROGRESS {min(max(p, 0.0), 1.0):.4f}", flush=True)


def read_mono(path: str):
    audio, sr = sf.read(path, dtype="float32", always_2d=True)
    return audio.mean(axis=1), sr


def process_chunked(audio, sr, fn, chunk_s=40.0, overlap_s=1.0, on_progress=progress):
    """Run fn(chunk)->chunk over long audio with a linear crossfade in the overlaps.

    Keeps memory flat for 1 hour files. fn must return an array of the same length.
    """
    n = len(audio)
    chunk, ov = int(chunk_s * sr), int(overlap_s * sr)
    if n <= chunk + ov:
        out = fn(audio)
        on_progress(1.0)
        return out
    out = np.zeros(n, dtype=np.float32)
    step = chunk
    pos = 0
    fade_in = np.linspace(0.0, 1.0, ov, dtype=np.float32)
    while pos < n:
        a, b = max(0, pos - ov), min(n, pos + step + ov)
        res = fn(audio[a:b]).astype(np.float32)
        res = res[: b - a]
        w = np.ones(len(res), dtype=np.float32)
        if a > 0:
            w[:ov] = fade_in
        if b < n:
            w[-ov:] = fade_in[::-1]
        out[a:b] += res * w
        pos += step
        on_progress(min(pos, n) / n)
    return out


def mix_dry_wet(dry, wet, strength: float, sr: int = 48000):
    """strength 1.0 = fully processed.

    Lower values blend the original voice back, but only while speech is playing.
    In pauses the output stays fully cleaned, so the original hiss never returns there.
    """
    s = float(np.clip(strength, 0.0, 1.0))
    m = min(len(dry), len(wet))
    dry, wet = dry[:m], wet[:m]
    if s >= 0.999:
        return wet.astype(np.float32)
    hop = int(0.02 * sr)
    k = m // hop
    if k < 2:
        return wet.astype(np.float32)
    rms = np.sqrt((wet[: k * hop].reshape(k, hop) ** 2).mean(axis=1)) + 1e-9
    db = 20 * np.log10(rms)
    active = (db > np.percentile(db, 90) - 30).astype(np.float32)      # speech frames of the cleaned audio
    mask = np.convolve(active, np.hanning(11) / np.hanning(11).sum(), mode="same")   # about 200 ms smoothing
    mask = np.clip(mask, 0, 1)
    env = np.interp(np.arange(m), (np.arange(k) + 0.5) * hop, mask).astype(np.float32)
    d = (1.0 - s) * env
    return (wet * (1.0 - d) + dry * d).astype(np.float32)


def fail(msg: str, code: int = 2):
    print(msg, file=sys.stderr, flush=True)
    sys.exit(code)
