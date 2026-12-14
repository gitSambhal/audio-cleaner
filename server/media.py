"""ffmpeg and ffprobe helpers: probing, decoding, mastering, peaks and spectrograms."""
import json, re, subprocess, shutil
from pathlib import Path
from typing import Callable, Optional

import numpy as np
import soundfile as sf

FFMPEG = shutil.which("ffmpeg") or "ffmpeg"
FFPROBE = shutil.which("ffprobe") or "ffprobe"

FORMATS = {
    "flac": ("flac", ["-c:a", "flac", "-sample_fmt", "s32"]),
    "wav": ("wav", ["-c:a", "pcm_s16le"]),
    "mp3": ("mp3", ["-c:a", "libmp3lame", "-q:a", "0"]),
    "m4a": ("m4a", ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]),
    "opus": ("opus", ["-c:a", "libopus", "-b:a", "96k", "-vbr", "on"]),
}


class MediaError(Exception):
    def __init__(self, code: str, message: str, hint: str = ""):
        super().__init__(message)
        self.code, self.message, self.hint = code, message, hint


def probe(path: Path) -> dict:
    try:
        r = subprocess.run(
            [FFPROBE, "-v", "error", "-select_streams", "a:0", "-show_entries",
             "stream=codec_name,sample_rate,channels:format=duration", "-of", "json", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
    except subprocess.TimeoutExpired:
        raise MediaError("UNSUPPORTED_FILE", "Reading the file took too long.", "Try another copy of the file.")
    info = json.loads(r.stdout or "{}")
    streams = info.get("streams") or []
    if r.returncode != 0 or not streams:
        raise MediaError("UNSUPPORTED_FILE", "This file has no readable audio.",
                         "Use an audio or video file such as MP3, M4A, WAV, FLAC, OGG, or MP4.")
    dur = float(info.get("format", {}).get("duration") or 0)
    if dur <= 0:
        raise MediaError("UNSUPPORTED_FILE", "The audio length is zero.", "The file may be damaged.")
    s = streams[0]
    return {"duration": dur, "sample_rate": int(s.get("sample_rate") or 0),
            "channels": int(s.get("channels") or 0), "codec": s.get("codec_name", "")}


def run_ffmpeg(args: list, duration: float, on_progress: Optional[Callable[[float], None]],
               on_proc: Optional[Callable] = None) -> str:
    """Run ffmpeg, report progress 0..1, return stderr text. Raises MediaError on failure."""
    cmd = [FFMPEG, "-hide_banner", "-nostdin", "-y", "-nostats", "-progress", "pipe:1"] + args
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", bufsize=1)
    if on_proc:
        on_proc(p)
    import threading
    err_chunks = []
    t = threading.Thread(target=lambda: err_chunks.append(p.stderr.read()), daemon=True)
    t.start()
    for line in p.stdout:
        if line.startswith("out_time_us=") and on_progress and duration > 0:
            try:
                on_progress(min(int(line.split("=")[1]) / 1e6 / duration, 1.0))
            except ValueError:
                pass
    p.wait()
    t.join(timeout=5)
    err = "".join(err_chunks)
    if p.returncode != 0:
        if p.returncode < 0:
            raise MediaError("CANCELED", "Canceled.")
        tail = err.strip().splitlines()[-1] if err.strip() else "ffmpeg failed"
        if "No space left" in err:
            raise MediaError("OUT_OF_DISK", "The disk is full.", "Free some space and retry.")
        raise MediaError("DECODE_FAILED", "This file is damaged or cut short.", f"ffmpeg said: {tail[:160]}")
    return err


def decode(src: Path, dst: Path, duration: float, on_progress, on_proc) -> None:
    """Any input -> 48 kHz mono float WAV with a gentle rumble filter."""
    run_ffmpeg(["-i", str(src), "-vn", "-ac", "1", "-ar", "48000", "-af", "highpass=f=60",
                "-c:a", "pcm_f32le", str(dst)], duration, on_progress, on_proc)


def cut(src: Path, dst: Path, start: float, length: float) -> None:
    """Cut a clip: any input -> 48 kHz mono 16-bit WAV."""
    run_ffmpeg(["-ss", f"{start:.2f}", "-t", f"{length:.2f}", "-i", str(src), "-vn", "-ac", "1", "-ar", "48000",
                "-c:a", "pcm_s16le", str(dst)], length, None)


def measure_loudness(path: Path, duration: float, on_proc=None) -> dict:
    err = run_ffmpeg(["-i", str(path), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
                      "-f", "null", "-"], duration, None, on_proc)
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", err, re.S)
    if not m:
        raise MediaError("MASTER_FAILED", "Could not measure loudness.")
    return json.loads(m.group(0))


def master(src: Path, dst: Path, duration: float, fmt: str, lufs: float, normalize: bool,
           on_progress, on_proc) -> dict:
    """Light compression, two-pass loudness normalization, true-peak limit, then encode."""
    ext, codec = FORMATS[fmt]
    base = "highpass=f=70,acompressor=threshold=-22dB:ratio=2.2:attack=20:release=200:makeup=1"
    stats = measure_loudness(src, duration, on_proc) if normalize else {}
    if normalize:
        chain = (f"{base},loudnorm=I={lufs}:TP=-1.5:LRA=11:measured_I={stats['input_i']}:"
                 f"measured_TP={stats['input_tp']}:measured_LRA={stats['input_lra']}:"
                 f"measured_thresh={stats['input_thresh']}:offset={stats['target_offset']}:linear=true")
    else:
        chain = base + ",alimiter=limit=0.89"
    # loudnorm resamples internally, so pin the output back to 48 kHz.
    run_ffmpeg(["-i", str(src), "-af", chain, "-ar", "48000"] + codec + [str(dst)],
               duration, on_progress, on_proc)
    return stats


POLISH = "afftdn=nr=10:nf=-55:tn=1,deesser=i=0.5:m=0.5:f=0.5,equalizer=f=3000:t=q:w=1:g=1"


def polish(src: Path, dst: Path, duration: float, on_progress, on_proc) -> None:
    """Studio finish: a second, gentle noise pass, a de-esser and a small presence lift. It adds no new sound."""
    run_ffmpeg(["-i", str(src), "-af", POLISH, "-c:a", "pcm_f32le", str(dst)], duration, on_progress, on_proc)


def convert(src: Path, dst: Path, fmt: str, duration: float, on_proc) -> None:
    """Encode an already mastered file into another format. No filters, so the loudness stays the same."""
    run_ffmpeg(["-i", str(src), "-vn"] + FORMATS[fmt][1] + [str(dst)], duration, None, on_proc)


def loudness_of(path: Path, duration: float, on_proc=None) -> Optional[float]:
    try:
        return float(measure_loudness(path, duration, on_proc)["input_i"])
    except Exception:
        return None


def peaks(path: Path, buckets: int = 900) -> list:
    """Downsampled min/max envelope for the waveform view (read in blocks, flat memory)."""
    with sf.SoundFile(str(path)) as f:
        total, sr = len(f), f.samplerate
        per = max(total // buckets, 1)
        out = []
        while True:
            blk = f.read(per * 50, dtype="float32", always_2d=True)
            if not len(blk):
                break
            mono = np.abs(blk).max(axis=1)
            for i in range(0, len(mono), per):
                seg = mono[i:i + per]
                if len(seg):
                    out.append(round(float(seg.max()), 3))
    return out[:buckets]


def overview(src: Path, start: float, end: float, n: int = 1200, sr: int = 4000) -> list:
    """Peak envelope of a time window of any audio file. Streams through ffmpeg, so memory stays flat."""
    length = max(end - start, 0.05)
    per = max(int(length * sr) // n, 1)
    cmd = [FFMPEG, "-v", "error", "-nostdin", "-ss", f"{max(start, 0):.3f}", "-t", f"{length:.3f}", "-i", str(src),
           "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out, carry = [], np.zeros(0, dtype=np.int16)
    try:
        while True:
            raw = p.stdout.read(per * 2 * 64)
            if not raw:
                break
            x = np.concatenate([carry, np.frombuffer(raw[: len(raw) // 2 * 2], dtype=np.int16)])
            k = len(x) // per
            if k:
                out.extend(np.abs(x[: k * per].astype(np.int32)).reshape(k, per).max(axis=1).tolist())
            carry = x[k * per:]
    finally:
        p.stdout.close()
        p.wait()
    if len(carry):
        out.append(int(np.abs(carry.astype(np.int32)).max()))
    out = out[:n]
    return [round(v / 32768, 4) for v in out]


def spectrogram(src: Path, dst: Path, start: float, length: float, on_proc=None) -> None:
    run_ffmpeg(["-ss", f"{start:.2f}", "-t", f"{length:.2f}", "-i", str(src), "-lavfi",
                "showspectrumpic=s=1000x260:legend=0:color=intensity:scale=log:stop=16000",
                str(dst)], length, None, on_proc)


def find_pauses(path: Path, min_len: float = 0.7, drop_db: float = 38.0, hop_s: float = 0.02) -> list:
    """Pauses in cleaned audio: runs of quiet frames longer than min_len seconds. Returns [[start, end], ...]."""
    dbs = []
    with sf.SoundFile(str(path)) as f:
        hop = int(hop_s * f.samplerate)
        for blk in f.blocks(blocksize=hop * 500, dtype="float32", always_2d=True):
            m = blk.mean(axis=1)
            k = len(m) // hop
            if k:
                r = np.sqrt((m[: k * hop].reshape(k, hop) ** 2).mean(axis=1)) + 1e-9
                dbs.append(20 * np.log10(r))
    if not dbs:
        return []
    db = np.concatenate(dbs)
    thr = np.percentile(db, 90) - drop_db          # relative to normal speech level
    low = (db < thr).astype(np.int8)
    edges = np.diff(np.concatenate(([0], low, [0])))
    starts, ends = np.where(edges == 1)[0], np.where(edges == -1)[0]
    return [[round(float(s * hop_s), 3), round(float(e * hop_s), 3)] for s, e in zip(starts, ends) if (e - s) * hop_s >= min_len]


def shorten(src: Path, dst: Path, pauses: list, keep: float = 0.2, fade: float = 0.008):
    """Cut the middle out of each pause so only `keep` seconds stay on each side.

    Returns (segments, out_seconds). Each segment is [out_start, src_start, length] in seconds.
    The player uses the segments to keep the original and the cleaned audio in sync.
    """
    with sf.SoundFile(str(src)) as f:
        sr, total = f.samplerate, len(f)
        regions, pos = [], 0.0
        for s, e in pauses:
            a, b = s + keep, e - keep
            if b - a < 0.05:
                continue
            regions.append((pos, a)); pos = b
        regions.append((pos, total / sr))
        nf = int(fade * sr)
        ramp = np.linspace(0.0, 1.0, nf, dtype=np.float32)[:, None]
        segs, out_t = [], 0.0
        with sf.SoundFile(str(dst), "w", samplerate=sr, channels=f.channels, subtype="FLOAT") as o:
            for a, b in regions:
                ia, ib = int(a * sr), min(int(b * sr), total)
                if ib <= ia:
                    continue
                f.seek(ia)
                data = f.read(ib - ia, dtype="float32", always_2d=True)
                if len(data) > 2 * nf:
                    if ia > 0:
                        data[:nf] *= ramp
                    if ib < total:
                        data[-nf:] *= ramp[::-1]
                o.write(data)
                segs.append([round(out_t, 3), round(ia / sr, 3), round(len(data) / sr, 3)])
                out_t += len(data) / sr
    return segs, out_t
