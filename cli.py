#!/usr/bin/env python3
"""AudioClean command line. Cleans audio files or whole folders with the same engines as the web app.

Examples:
  ./lc recording.mp3
  ./lc ~/Recordings -r -m fast
  ./lc a.mp3 b.m4a -o ~/Clean --shorten-pauses
"""
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
_VPY = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
if __name__ == "__main__" and Path(sys.prefix).resolve() != (ROOT / ".venv").resolve():
    # Started with any Python: run again inside the project environment, so "python cli.py" works on every OS.
    if not _VPY.exists():
        sys.exit("Run setup first: python setup.py")
    try:
        sys.exit(subprocess.call([str(_VPY), str(Path(__file__).resolve()), *sys.argv[1:]]))
    except KeyboardInterrupt:
        sys.exit(130)

import argparse   # noqa: E402
import shutil   # noqa: E402
import time   # noqa: E402
import uuid   # noqa: E402

sys.path.insert(0, str(ROOT))

from server import media                      # noqa: E402
from server.config import DATA, OUTPUT_DIR, PLANS   # noqa: E402
from server.media import MediaError           # noqa: E402
from server.pipeline import Canceled, Runner, process   # noqa: E402

EXTS = {".mp3", ".m4a", ".wav", ".flac", ".ogg", ".opus", ".aac", ".wma", ".mp4", ".mkv", ".webm", ".mov"}
TTY = sys.stderr.isatty()


def fmt_t(s):
    s = int(s)
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def collect(paths, recursive):
    files, bad = [], []
    for raw in paths:
        p = Path(raw).expanduser()
        if p.is_dir():
            it = p.rglob("*") if recursive else p.glob("*")
            found = sorted(f for f in it if f.is_file() and f.suffix.lower() in EXTS and not f.name.startswith("."))
            if not found:
                bad.append((raw, "no audio files in this folder" + ("" if recursive else " (use -r for subfolders)")))
            files += found
        elif p.is_file():
            files.append(p)
        else:
            bad.append((raw, "path not found"))
    seen, out = set(), []
    for f in files:                                   # remove duplicates, keep order
        k = f.resolve()
        if k not in seen:
            seen.add(k)
            out.append(f)
    return out, bad


def run_one(src: Path, a, out_dir: Path, idx: int, total: int) -> Path:
    info = media.probe(src)
    jid = uuid.uuid4().hex[:10]
    jd = DATA / "cli" / jid
    jd.mkdir(parents=True, exist_ok=True)
    settings = {"mode": a.mode, "strength": a.strength, "format": "mp3", "normalize": not a.no_normalize,
                "lufs": a.lufs, "shorten_pauses": a.shorten_pauses, "skip_analyze": True}
    job = {"id": jid, "name": src.name, "dir": str(jd), "src": str(src), "duration": info["duration"], "settings": settings}
    plan = PLANS[a.mode]
    labels = {k: l for k, l, _ in plan}
    weights = {k: w for k, _, w in plan}
    before, acc = {}, 0.0
    for k, _, w in plan:
        before[k], acc = acc, acc + w
    t0 = time.time()
    last = [0.0]

    def report(stage, sp):
        sp = min(max(sp, 0.0), 1.0)
        overall = before[stage] + weights[stage] * sp
        now = time.time()
        if TTY and (now - last[0] > 0.25 or sp in (0.0, 1.0)):
            last[0] = now
            el = now - t0
            eta = f" eta {fmt_t(el * (1 - overall) / overall)}" if overall > 0.04 and el > 3 else ""
            bar = "#" * int(overall * 24) + "-" * (24 - int(overall * 24))
            sys.stderr.write(f"\r  [{idx}/{total}] [{bar}] {overall * 100:3.0f}%  {labels[stage]:<28}{eta}   ")
            sys.stderr.flush()

    try:
        res = process(job, Runner(), report)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        dest = out_dir / f"{src.stem}_clean_{stamp}.{res['ext']}"
        n = 2
        while dest.exists():
            dest = out_dir / f"{src.stem}_clean_{stamp}-{n}.{res['ext']}"
            n += 1
        out_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(res["out_tmp"], dest)
        took = time.time() - t0
        if TTY:
            sys.stderr.write("\r" + " " * 100 + "\r")
        print(f"[{idx}/{total}] OK   {src.name} -> {dest}  ({fmt_t(info['duration'])} in {fmt_t(took)}, "
              f"{info['duration'] / max(took, .1):.1f}x, {res['lufs_in']:.1f} to {res['lufs_out']:.1f} LUFS"
              + (f", shortened to {fmt_t(res['out_duration'])}" if res["shortened"] else "") + ")")
        return dest
    finally:
        shutil.rmtree(jd, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser(prog="lc", description="Clean noisy audio recordings. Output is MP3 (LAME V0, 48 kHz mono).")
    ap.add_argument("paths", nargs="+", help="audio files or folders")
    ap.add_argument("-m", "--mode", choices=["fast", "quality", "studio"], default="quality",
                    help="fast: DeepFilterNet3. quality: MossFormer2 (default). studio: quality plus voice restore, very slow")
    ap.add_argument("-o", "--output", type=Path, default=None,
                    help=f"output folder (default: {OUTPUT_DIR}). Use 'same' to write next to each input")
    ap.add_argument("-r", "--recursive", action="store_true", help="include subfolders")
    ap.add_argument("-s", "--strength", type=float, default=100, help="noise strength 30 to 100 (default 100)")
    ap.add_argument("-l", "--lufs", type=float, default=-16, help="loudness target in LUFS (default -16)")
    ap.add_argument("--no-normalize", action="store_true", help="keep the original loudness")
    ap.add_argument("--shorten-pauses", action="store_true", help="cut pauses over 0.7 s down to 0.4 s")
    ap.add_argument("--skip-existing", action="store_true", help="skip a file if a *_clean_* MP3 for it is already in the output folder")
    ap.add_argument("-n", "--dry-run", action="store_true", help="list the files and stop")
    a = ap.parse_args()

    if not 30 <= a.strength <= 100:
        ap.error("--strength must be from 30 to 100")
    if not -30 <= a.lufs <= -10:
        ap.error("--lufs must be from -30 to -10")
    a.strength /= 100

    files, bad = collect(a.paths, a.recursive)
    for raw, why in bad:
        print(f"SKIP {raw}: {why}", file=sys.stderr)
    if not files:
        print("No files to process.", file=sys.stderr)
        return 2
    base_out = None if (a.output and str(a.output) == "same") else (a.output.expanduser() if a.output else OUTPUT_DIR)
    if a.skip_existing and base_out:
        files = [f for f in files if not list(base_out.glob(f"{f.stem}_clean_*.mp3"))] or []
    if a.dry_run or not files:
        for f in files:
            print(f)
        print(f"{len(files)} file(s).")
        return 0

    print(f"{len(files)} file(s), mode {a.mode}, strength {a.strength * 100:.0f}%, "
          + ("loudness off" if a.no_normalize else f"{a.lufs:g} LUFS") + (", shorter pauses" if a.shorten_pauses else ""))
    ok, failed, t0 = 0, [], time.time()
    for i, f in enumerate(files, 1):
        try:
            run_one(f, a, f.parent if base_out is None else base_out, i, len(files))
            ok += 1
        except KeyboardInterrupt:
            print("\nStopped by you.", file=sys.stderr)
            return 130
        except Canceled:
            print("\nCanceled.", file=sys.stderr)
            return 130
        except MediaError as e:
            if TTY:
                sys.stderr.write("\r" + " " * 100 + "\r")
            print(f"[{i}/{len(files)}] FAIL {f.name}: {e.message} {e.hint}", file=sys.stderr)
            failed.append(f.name)
        except Exception as e:                        # keep the batch going
            if TTY:
                sys.stderr.write("\r" + " " * 100 + "\r")
            print(f"[{i}/{len(files)}] FAIL {f.name}: {e}", file=sys.stderr)
            failed.append(f.name)
    print(f"Done: {ok} ok, {len(failed)} failed, {fmt_t(time.time() - t0)} total.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
