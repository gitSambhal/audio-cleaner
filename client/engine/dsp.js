// Pure DSP helpers. No browser APIs, so they run in a Worker and in Node tests.
// All audio is mono Float32Array at 48 kHz.

export const SR = 48000;

// ---------- filters ----------
function biquad(x, b0, b1, b2, a1, a2) {          // direct form II transposed, in place
  let z1 = 0, z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = b0 * v + z1;
    z1 = b1 * v - a1 * y + z2;
    z2 = b2 * v - a2 * y;
    x[i] = y;
  }
  return x;
}
function highpassCoef(fc, q, sr) {
  const w0 = 2 * Math.PI * fc / sr, cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha;
  return [(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0, -2 * cos / a0, (1 - alpha) / a0];
}
function highShelfCoef(fc, gainDb, q, sr) {
  const A = 10 ** (gainDb / 40), w0 = 2 * Math.PI * fc / sr, cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * q), s = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) - (A - 1) * cos + s;
  return [A * ((A + 1) + (A - 1) * cos + s) / a0, -2 * A * ((A - 1) + (A + 1) * cos) / a0, A * ((A + 1) + (A - 1) * cos - s) / a0,
    2 * ((A - 1) - (A + 1) * cos) / a0, ((A + 1) - (A - 1) * cos - s) / a0];
}
export function highpass(x, fc = 70, q = Math.SQRT1_2, sr = SR) { const [b0, b1, b2, a1, a2] = highpassCoef(fc, q, sr); return biquad(x, b0, b1, b2, a1, a2); }

// ---------- loudness (ITU-R BS.1770-4, mono) ----------
export function loudness(x, sr = SR) {
  const k = Float32Array.from(x);                 // copy, then K-weight
  biquad(k, ...highShelfCoef(1681.9744509555319, 3.999843853973347, 0.7071752369554196, sr));
  biquad(k, ...highpassCoef(38.13547087613982, 0.5003270373253953, sr));
  const blk = Math.round(0.4 * sr), hop = Math.round(0.1 * sr);
  if (k.length < blk) return -70;
  // prefix sums of squares make each block O(1)
  const cs = new Float64Array(k.length + 1);
  for (let i = 0; i < k.length; i++) cs[i + 1] = cs[i] + k[i] * k[i];
  const ms = [];
  for (let s = 0; s + blk <= k.length; s += hop) ms.push((cs[s + blk] - cs[s]) / blk);
  const lk = (m) => -0.691 + 10 * Math.log10(m + 1e-12);
  const abs = ms.filter((m) => lk(m) > -70);
  if (!abs.length) return -70;
  const rel = lk(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((m) => lk(m) > rel);
  return gated.length ? lk(gated.reduce((a, b) => a + b, 0) / gated.length) : -70;
}

// ---------- light compressor (feed-forward, peak detector, block-rate gain) ----------
export function compress(x, { thresholdDb = -22, ratio = 2.2, attackMs = 20, releaseMs = 200, sr = SR } = {}) {
  const blk = 64, aCoef = Math.exp(-blk / (attackMs * sr / 1000)), rCoef = Math.exp(-blk / (releaseMs * sr / 1000));
  let env = 0, prevGain = 1;
  for (let s = 0; s < x.length; s += blk) {
    const e = Math.min(s + blk, x.length);
    let pk = 0;
    for (let i = s; i < e; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; }
    env = pk > env ? aCoef * env + (1 - aCoef) * pk : rCoef * env + (1 - rCoef) * pk;
    const db = 20 * Math.log10(env + 1e-9);
    const gain = db > thresholdDb ? 10 ** (((thresholdDb + (db - thresholdDb) / ratio) - db) / 20) : 1;
    for (let i = s; i < e; i++) x[i] *= prevGain + (gain - prevGain) * ((i - s + 1) / (e - s));
    prevGain = gain;
  }
  return x;
}

// ---------- block-rate limiter and loudness (so the final level can be set after limiting, in one extra pass) ----------
const BLK = 48;                                       // 1 ms at 48 kHz
function blockPeaks(x) {
  const nb = Math.ceil(x.length / BLK), pk = new Float32Array(nb);
  for (let b = 0; b < nb; b++) { let p = 0; const e = Math.min((b + 1) * BLK, x.length); for (let i = b * BLK; i < e; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } pk[b] = p; }
  return pk;
}
function kBlockEnergy(x, sr = SR) {                   // K-weighted energy per block
  const k = Float32Array.from(x);
  biquad(k, ...highShelfCoef(1681.9744509555319, 3.999843853973347, 0.7071752369554196, sr));
  biquad(k, ...highpassCoef(38.13547087613982, 0.5003270373253953, sr));
  const nb = Math.ceil(k.length / BLK), e = new Float64Array(nb);
  for (let b = 0; b < nb; b++) { let s = 0; const end = Math.min((b + 1) * BLK, k.length); for (let i = b * BLK; i < end; i++) s += k[i] * k[i]; e[b] = s; }
  return e;
}
// Gain curve (one value per block) that keeps peaks under the ceiling after the linear gain gDb is applied.
function limiterCurve(pk, gDb, ceilDb = -1.5, lookMs = 5, releaseMs = 80, sr = SR) {
  const G = 10 ** (gDb / 20), ceil = 10 ** (ceilDb / 20), nb = pk.length, need = new Float32Array(nb);
  for (let b = 0; b < nb; b++) { const p = pk[b] * G; need[b] = p > ceil ? ceil / p : 1; }
  const look = Math.max(1, Math.round(lookMs * sr / 1000 / BLK)), rel = Math.exp(-BLK / (releaseMs * sr / 1000)), g = new Float32Array(nb);
  let cur = 1;
  for (let b = 0; b < nb; b++) {
    let m = 1; for (let k = b; k < Math.min(nb, b + look + 1); k++) if (need[k] < m) m = need[k];
    cur = m < cur ? m : rel * cur + (1 - rel) * Math.min(1, m);
    g[b] = Math.min(cur, m);
  }
  return g;
}
function loudnessFromBlocks(ke, g, gDb) {            // BS.1770 gating on 400 ms windows (400 blocks), hop 100 ms (100 blocks)
  const G2 = 10 ** (gDb / 10), nb = ke.length, win = 400, hop = 100;
  if (nb < win) return -70;
  const cs = new Float64Array(nb + 1);
  for (let b = 0; b < nb; b++) cs[b + 1] = cs[b] + ke[b] * g[b] * g[b] * G2;
  const ms = [];
  for (let s = 0; s + win <= nb; s += hop) ms.push((cs[s + win] - cs[s]) / (win * BLK));
  const lk = (m) => -0.691 + 10 * Math.log10(m + 1e-12);
  const abs = ms.filter((m) => lk(m) > -70);
  if (!abs.length) return -70;
  const rel = lk(abs.reduce((a, b) => a + b, 0) / abs.length) - 10, gated = abs.filter((m) => lk(m) > rel);
  return gated.length ? lk(gated.reduce((a, b) => a + b, 0) / gated.length) : -70;
}

// ---------- full mastering chain ----------
// High-pass, light compression, then linear gain to the loudness target with a peak limiter.
// The gain is corrected until the loudness measured after limiting hits the target.
export function master(x, { normalize = true, lufs = -16, ceilingDb = -1.5 } = {}) {
  highpass(x, 70);
  compress(x);
  const pk = blockPeaks(x), ke = kBlockEnergy(x), ones = new Float32Array(pk.length).fill(1);
  const before = loudnessFromBlocks(ke, ones, 0);
  let gDb = 0, g = limiterCurve(pk, 0, ceilingDb), after = loudnessFromBlocks(ke, g, 0);
  if (normalize) {
    gDb = lufs - before;
    for (let it = 0; it < 6; it++) {
      g = limiterCurve(pk, gDb, ceilingDb); after = loudnessFromBlocks(ke, g, gDb);
      if (Math.abs(lufs - after) < 0.05) break;
      gDb += lufs - after;
    }
  }
  const G = 10 ** (gDb / 20);
  for (let b = 0; b < g.length; b++) {               // apply gain and limiter, ramping between blocks
    const s = b * BLK, e = Math.min(s + BLK, x.length), g0 = (b ? g[b - 1] : g[b]) * G, g1 = g[b] * G;
    for (let i = s; i < e; i++) x[i] *= g0 + (g1 - g0) * ((i - s + 1) / (e - s));
  }
  return { before, after };
}

// ---------- pauses ----------
const frameDb = (x, hop) => {
  const k = Math.floor(x.length / hop), out = new Float32Array(k);
  for (let f = 0; f < k; f++) { let s = 0; for (let i = f * hop; i < (f + 1) * hop; i++) s += x[i] * x[i]; out[f] = 20 * Math.log10(Math.sqrt(s / hop) + 1e-9); }
  return out;
};
const percentile = (arr, p) => { const a = Float32Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.floor((p / 100) * (a.length - 1)))]; };

export function findPauses(x, { minLen = 0.7, dropDb = 38, hopS = 0.02, sr = SR } = {}) {
  const hop = Math.round(hopS * sr), db = frameDb(x, hop);
  if (!db.length) return [];
  const thr = percentile(db, 90) - dropDb, out = [];
  let start = -1;
  for (let f = 0; f <= db.length; f++) {
    const low = f < db.length && db[f] < thr;
    if (low && start < 0) start = f;
    if (!low && start >= 0) { if ((f - start) * hopS >= minLen) out.push([+(start * hopS).toFixed(3), +(f * hopS).toFixed(3)]); start = -1; }
  }
  return out;
}

// Cut the middle out of each pause. Returns the shorter audio and the time map [outStart, srcStart, length] (seconds).
export function shorten(x, pauses, { keep = 0.2, fade = 0.008, sr = SR } = {}) {
  const regions = []; let pos = 0;
  for (const [s, e] of pauses) { const a = s + keep, b = e - keep; if (b - a < 0.05) continue; regions.push([pos, a]); pos = b; }
  regions.push([pos, x.length / sr]);
  const parts = [], segs = [], nf = Math.round(fade * sr);
  let outT = 0, total = 0;
  for (const [a, b] of regions) {
    const ia = Math.round(a * sr), ib = Math.min(Math.round(b * sr), x.length);
    if (ib <= ia) continue;
    const part = x.slice(ia, ib);
    if (part.length > 2 * nf) { for (let i = 0; i < nf; i++) { const r = i / nf; if (ia > 0) part[i] *= r; if (ib < x.length) part[part.length - 1 - i] *= r; } }
    parts.push(part); segs.push([+outT.toFixed(3), +(ia / sr).toFixed(3), +(part.length / sr).toFixed(3)]);
    outT += part.length / sr; total += part.length;
  }
  const out = new Float32Array(total); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return { audio: out, segs, seconds: total / sr };
}

// ---------- display data ----------
export function peaks(x, buckets = 900) {
  const per = Math.max(1, Math.floor(x.length / buckets)), out = [];
  for (let b = 0; b < buckets; b++) { let pk = 0; const s = b * per, e = Math.min(s + per, x.length); for (let i = s; i < e; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; } out.push(+pk.toFixed(3)); }
  return out;
}

// In-place radix-2 FFT. re and im have the same power-of-two length.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
// Magnitude spectrogram of a window: cols x rows bytes (0..255, log scale, up to 16 kHz). Row 0 is the lowest frequency.
export function spectrogram(x, startS, lenS, { cols = 600, rows = 160, sr = SR } = {}) {
  const N = 1024, win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const a = Math.max(0, Math.round(startS * sr)), len = Math.min(Math.round(lenS * sr), x.length - a), step = Math.max(1, Math.floor((len - N) / cols));
  const maxBin = Math.floor(16000 / (sr / N)), out = new Uint8Array(cols * rows), re = new Float32Array(N), im = new Float32Array(N);
  for (let c = 0; c < cols; c++) {
    const s = a + c * step; re.fill(0); im.fill(0);
    for (let i = 0; i < N; i++) re[i] = (x[s + i] || 0) * win[i];
    fft(re, im);
    for (let r = 0; r < rows; r++) {
      const b0 = Math.floor(r * maxBin / rows), b1 = Math.max(b0 + 1, Math.floor((r + 1) * maxBin / rows));
      let m = 0; for (let b = b0; b < b1; b++) m = Math.max(m, Math.hypot(re[b], im[b]));
      const db = 20 * Math.log10(m / N * 4 + 1e-9);          // roughly dBFS
      out[c * rows + r] = Math.max(0, Math.min(255, Math.round((db + 100) * 2.55)));
    }
  }
  return { data: out, cols, rows };
}
