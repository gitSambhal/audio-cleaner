"""Fast engine: DeepFilterNet3 (48 kHz, runs far faster than real time)."""
import argparse, warnings
warnings.filterwarnings("ignore")
import numpy as np, soundfile as sf, torch
from common import read_mono, process_chunked, mix_dry_wet, progress, fail


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--strength", type=float, default=1.0)
    a = ap.parse_args()
    try:
        from df.enhance import enhance, init_df
        model, df_state, _ = init_df(log_level="ERROR")
    except Exception as e:  # noqa
        fail(f"DeepFilterNet could not load: {e}")
    audio, sr = read_mono(a.inp)
    if sr != df_state.sr():
        fail(f"Expected {df_state.sr()} Hz input, got {sr} Hz")

    def run(chunk):
        t = torch.from_numpy(chunk).unsqueeze(0)
        return enhance(model, df_state, t).squeeze(0).numpy()

    wet = process_chunked(audio, sr, run, chunk_s=60.0)
    sf.write(a.out, mix_dry_wet(audio, wet, a.strength), sr, subtype="FLOAT")
    progress(1.0)


if __name__ == "__main__":
    main()
