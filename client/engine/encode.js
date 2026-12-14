// Small lossless encoders for the browser version: 16-bit mono WAV and FLAC.
// Input is Float32 samples in -1..1 at any rate. Output is a Uint8Array with a complete file.

const to16 = (v) => { const x = Math.round(v * 32767); return x > 32767 ? 32767 : x < -32768 ? -32768 : x; };

export function encodeWav(audio, sr = 48000) {
  const n = audio.length, out = new Uint8Array(44 + n * 2), dv = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); tag(8, "WAVEfmt "); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); tag(36, "data"); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, to16(audio[i]), true);
  return out;
}

// ---- FLAC. Fixed predictors (order 0 to 4) with one Rice partition per frame, or a verbatim frame when that is smaller.
const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff; CRC8[i] = c;
  let d = i << 8; for (let k = 0; k < 8; k++) d = d & 0x8000 ? ((d << 1) ^ 0x8005) & 0xffff : (d << 1) & 0xffff; CRC16[i] = d;
}

class Bits {
  constructor() { this.buf = new Uint8Array(1 << 14); this.len = 0; this.acc = 0; this.nb = 0; }
  _put(b) { if (this.len === this.buf.length) { const x = new Uint8Array(this.buf.length * 2); x.set(this.buf); this.buf = x; } this.buf[this.len++] = b; }
  write(v, n) {                       // n up to 32 bits
    while (n > 0) {
      const take = Math.min(n, 8 - this.nb), shift = n - take;
      this.acc = (this.acc << take) | ((Math.floor(v / 2 ** shift)) & ((1 << take) - 1)); this.nb += take; n -= take;
      v = v % 2 ** shift;
      if (this.nb === 8) { this._put(this.acc & 0xff); this.acc = 0; this.nb = 0; }
    }
  }
  unary(q) { for (; q >= 8; q -= 8) this.write(0, 8); if (q) this.write(0, q); this.write(1, 1); }   // q zeros, then a one
  align() { if (this.nb) this.write(0, 8 - this.nb); }
  bytes() { return this.buf.subarray(0, this.len); }
}

function utf8Num(n) {                 // the FLAC frame number uses the UTF-8 style code
  if (n < 0x80) return [n];
  let cont = 1, limit = 0x800;
  while (n >= limit) { cont++; limit *= 32; }
  const out = [];
  for (let i = 0; i < cont; i++) { out.unshift(0x80 | (n % 64)); n = Math.floor(n / 64); }
  out[0] = [0, 0xc0, 0xe0, 0xf0, 0xf8, 0xfc, 0xfe][cont] | n;
  return out;
}

function riceBits(res, from, to, k) {
  let bits = 0;
  for (let i = from; i < to; i++) { const r = res[i], u = r >= 0 ? r * 2 : -r * 2 - 1; bits += (u >>> k) + 1 + k; }
  return bits;
}

function frame(s, start, len, number, sr) {
  const bw = new Bits();
  const bsCode = len === 4096 ? 12 : 7;                       // 12 = 4096, 7 = 16-bit value follows
  const srCode = { 48000: 10, 44100: 9, 32000: 8, 24000: 7, 22050: 6, 16000: 5 }[sr] ?? 0;
  const hdr = [0xff, 0xf8, (bsCode << 4) | srCode, 0x08, ...utf8Num(number)];
  if (bsCode === 7) hdr.push(((len - 1) >> 8) & 0xff, (len - 1) & 0xff);
  let c8 = 0; for (const b of hdr) c8 = CRC8[c8 ^ b];
  hdr.push(c8);
  for (const b of hdr) bw.write(b, 8);

  // choose the predictor order that gives the smallest sum of residuals
  let best = { order: -1, bits: 16 * len + 8, res: null, k: 0 };       // verbatim
  const res = new Int32Array(len);
  for (let order = 0; order <= 4; order++) {
    if (order >= len) break;
    let sum = 0;
    for (let i = order; i < len; i++) {
      const a = s[start + i], b = i > 0 ? s[start + i - 1] : 0, c = i > 1 ? s[start + i - 2] : 0, d = i > 2 ? s[start + i - 3] : 0, e = i > 3 ? s[start + i - 4] : 0;
      const r = order === 0 ? a : order === 1 ? a - b : order === 2 ? a - 2 * b + c : order === 3 ? a - 3 * b + 3 * c - d : a - 4 * b + 6 * c - 4 * d + e;
      res[i] = r; sum += r < 0 ? -r : r;
    }
    const cnt = len - order;
    const mean = sum / cnt;
    const k0 = Math.max(0, Math.min(14, Math.floor(Math.log2(Math.max(mean, 1)))));
    for (const k of [k0 - 1, k0, k0 + 1]) {
      if (k < 0 || k > 14) continue;
      const bits = order * 16 + 8 + 6 + riceBits(res, order, len, k) + 4;
      if (bits < best.bits) best = { order, bits, res: Int32Array.from(res), k };
    }
  }
  if (best.order < 0) {
    bw.write(0x02, 8);                                         // 0, type 000001 (verbatim), no wasted bits
    for (let i = 0; i < len; i++) bw.write(s[start + i] & 0xffff, 16);
  } else {
    bw.write(0, 1); bw.write(8 + best.order, 6); bw.write(0, 1);
    for (let i = 0; i < best.order; i++) bw.write(s[start + i] & 0xffff, 16);
    bw.write(0, 2); bw.write(0, 4); bw.write(best.k, 4);        // Rice with 4-bit parameter, partition order 0
    for (let i = best.order; i < len; i++) {
      const r = best.res[i], u = r >= 0 ? r * 2 : -r * 2 - 1, q = Math.floor(u / 2 ** best.k);
      bw.unary(q); if (best.k) bw.write(u % 2 ** best.k, best.k);
    }
  }
  bw.align();
  const body = bw.bytes();
  let c16 = 0; for (let i = 0; i < body.length; i++) c16 = ((c16 << 8) & 0xffff) ^ CRC16[(c16 >> 8) ^ body[i]];
  const out = new Uint8Array(body.length + 2); out.set(body); out[body.length] = c16 >> 8; out[body.length + 1] = c16 & 0xff;
  return out;
}

export function encodeFlac(audio, sr = 48000, onProgress = () => {}) {
  const n = audio.length, BS = 4096;
  const s = new Int32Array(n); for (let i = 0; i < n; i++) s[i] = to16(audio[i]);
  const parts = []; let size = 42;
  const head = new Uint8Array(42), dv = new DataView(head.buffer);
  head.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]);              // "fLaC", last metadata block, STREAMINFO, 34 bytes
  dv.setUint16(8, BS); dv.setUint16(10, BS);                         // min and max block size
  dv.setUint32(18, ((sr << 12) | (0 << 9) | (15 << 4) | Math.floor(n / 2 ** 32)) >>> 0);   // rate 20 bits, channels-1 3 bits, bits-1 5 bits, top 4 bits of the sample count
  dv.setUint32(22, n >>> 0);                                         // low 32 bits of the sample count. MD5 stays zero (unknown).
  parts.push(head);
  let num = 0;
  for (let p = 0; p < n; p += BS, num++) {
    const f = frame(s, p, Math.min(BS, n - p), num, sr); parts.push(f); size += f.length;
    if (num % 200 === 0) onProgress(p / n);
  }
  const out = new Uint8Array(size); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}
