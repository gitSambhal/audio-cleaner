#!/usr/bin/env python3
"""Draws the app icon (orange rounded square with waveform bars) as PNG files. Needs numpy. No other dependency."""
import struct
import sys
import zlib
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent


def png(path: Path, rgba: np.ndarray):
    h, w, _ = rgba.shape
    raw = b"".join(b"\x00" + rgba[y].tobytes() for y in range(h))
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def draw(size: int, maskable: bool = False, ss: int = 3) -> np.ndarray:
    n = size * ss
    y, x = np.mgrid[0:n, 0:n].astype(np.float32) / n          # 0..1
    pad = 0.0 if maskable else 0.06                             # maskable icons fill the whole square
    r = 0.0 if maskable else 0.22
    cx = np.clip(np.abs(x - 0.5) - (0.5 - pad - r), 0, None)
    cy = np.clip(np.abs(y - 0.5) - (0.5 - pad - r), 0, None)
    inside = (np.hypot(cx, cy) <= r) if r else np.ones_like(x, bool)
    t = np.clip(y, 0, 1)                                        # vertical gradient, light to deep orange
    top, bot = np.array([255, 202, 109], np.float32), np.array([255, 157, 52], np.float32)
    img = np.zeros((n, n, 4), np.float32)
    img[..., :3] = top * (1 - t[..., None]) + bot * t[..., None]
    img[..., 3] = inside * 255
    # waveform bars, scaled to stay inside the safe zone
    s = 0.7 if maskable else 1.0
    bars = [(-0.30, 0.10), (-0.18, 0.26), (-0.06, 0.40), (0.06, 0.22), (0.18, 0.34), (0.30, 0.12)]
    for cxb, hh in bars:
        bx, bh, bw = 0.5 + cxb * s, hh * s * 0.9, 0.035 * s
        m = (np.abs(x - bx) <= bw) & (np.abs(y - 0.5) <= bh) | (np.hypot(x - bx, np.clip(np.abs(y - 0.5) - bh, 0, None)) <= bw)
        img[m & inside, :3] = (42, 22, 0)
    out = img.reshape(size, ss, size, ss, 4).mean(axis=(1, 3))
    return out.round().astype(np.uint8)


def main():
    cl = ROOT / "client" / "icons"
    png(cl / "icon-192.png", draw(192))
    png(cl / "icon-512.png", draw(512))
    png(cl / "maskable-512.png", draw(512, maskable=True))
    png(ROOT / "assets" / "icon-1024.png", draw(1024))
    print("icons written")


if __name__ == "__main__":
    sys.exit(main())
