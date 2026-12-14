"""Quality engine (ClearerVoice MossFormer2): task 'se' removes noise, task 'sr' rebuilds lost high frequencies."""
import argparse, os, tempfile, warnings
warnings.filterwarnings("ignore")
import numpy as np, soundfile as sf
from common import read_mono, process_chunked, mix_dry_wet, mix_restore, progress, fail

TASKS = {
    "se": ("speech_enhancement", "MossFormer2_SE_48K"),
    "sr": ("speech_super_resolution", "MossFormer2_SR_48K"),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--task", choices=TASKS, required=True)
    ap.add_argument("--strength", type=float, default=1.0)
    ap.add_argument("--device", choices=["auto", "cpu"], default="auto")
    a = ap.parse_args()
    if a.device == "cpu":   # the SR model uses 64-bit floats, which the Apple GPU backend lacks
        import torch
        if hasattr(torch.backends, "mps"):
            torch.backends.mps.is_available = lambda: False
    try:
        from clearvoice import ClearVoice
        task, name = TASKS[a.task]
        cv = ClearVoice(task=task, model_names=[name])
    except Exception as e:  # noqa
        fail(f"ClearerVoice could not load: {e}")
    audio, sr = read_mono(a.inp)
    if sr != 48000:
        fail(f"Expected 48000 Hz input, got {sr} Hz")

    tmp = tempfile.mkdtemp(prefix="lc_cv_")
    path = os.path.join(tmp, "chunk.wav")

    def run(chunk):
        sf.write(path, chunk, sr, subtype="FLOAT")
        out = np.asarray(cv(input_path=path, online_write=False), dtype=np.float32).reshape(-1)
        if len(out) < len(chunk):
            out = np.pad(out, (0, len(chunk) - len(out)))
        return out[: len(chunk)]

    try:
        wet = process_chunked(audio, sr, run, chunk_s=30.0)
    except Exception as e:  # noqa
        fail(f"ClearerVoice failed while processing: {e}")
    finally:
        try:
            os.remove(path); os.rmdir(tmp)
        except OSError:
            pass
    # task sr: --strength is the restore amount. Speech gets that share of the restored audio. Pauses stay clean.
    out = mix_restore(audio, wet, a.strength) if a.task == "sr" else mix_dry_wet(audio, wet, a.strength)
    sf.write(a.out, out, sr, subtype="FLOAT")
    progress(1.0)


if __name__ == "__main__":
    main()
