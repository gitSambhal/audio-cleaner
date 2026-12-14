// Runs the whole job off the main thread: denoise (DeepFilterNet3 WASM), blend, optional pause cut, master, MP3 encode.
// Messages in:  {type:"run", id, pcm:Float32Array(mono 48 kHz), settings}
// Messages out: {type:"progress", id, stage, value} | {type:"done", id, mp3, result} | {type:"error", id, code, message}
import * as dsp from "./dsp.js";
import initDf, { df_create_default, df_get_frame_length, df_process_frame, df_set_atten_lim } from "../vendor/df/df.js";
import { createMp3Encoder } from "../vendor/wasm-media-encoders.mjs";
import { encodeFlac, encodeWav } from "./encode.js";

const SR = dsp.SR;
const DF_DELAY = 1440;                // samples of algorithm delay, measured against the Python build
let dfReady = null;

const send = (m, tr) => postMessage(m, tr || []);
const fail = (id, code, message) => send({ type: "error", id, code, message });

async function loadDf() {
  if (!dfReady) dfReady = (async () => {            // the 34 MB WASM is stored gzipped (12.6 MB) to stay under the host file limit
    const r = await fetch(new URL("../vendor/df/df_bg.wasm.gz", import.meta.url));
    if (!r.ok) throw new Error("model download failed: " + r.status);
    const bytes = await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    await initDf({ module_or_path: bytes });
  })();
  return dfReady;
}

async function denoise(pcm, onProgress) {
  await loadDf();
  const st = df_create_default(100);               // 100 dB limit: full suppression
  const fl = df_get_frame_length(st), total = pcm.length + DF_DELAY;
  const out = new Float32Array(Math.ceil(total / fl) * fl), frame = new Float32Array(fl);
  let lastTick = 0;
  for (let p = 0; p < out.length; p += fl) {
    frame.fill(0);
    frame.set(pcm.subarray(p, Math.min(p + fl, pcm.length)));
    out.set(df_process_frame(st, frame), p);
    if (p - lastTick > SR * 5) { lastTick = p; onProgress(p / out.length); }
  }
  return out.slice(DF_DELAY, DF_DELAY + pcm.length);
}

// Speech-masked blend: the original voice returns only during speech, so pauses stay clean.
function mixDryWet(dry, wet, strength) {
  if (strength >= 0.999) return wet;
  const hop = Math.round(0.02 * SR), n = Math.floor(wet.length / hop), db = new Float32Array(n);
  for (let f = 0; f < n; f++) { let s = 0; for (let i = f * hop; i < (f + 1) * hop; i++) s += wet[i] * wet[i]; db[f] = 20 * Math.log10(Math.sqrt(s / hop) + 1e-9); }
  const sorted = Float32Array.from(db).sort(), p90 = sorted[Math.floor(0.9 * (n - 1))], thr = p90 - 30;
  let mask = Float32Array.from(db, (v) => (v > thr ? 1 : 0));
  for (let k = 0; k < 3; k++) { const m2 = new Float32Array(n); for (let f = 0; f < n; f++) m2[f] = (mask[Math.max(0, f - 1)] + mask[f] + mask[Math.min(n - 1, f + 1)]) / 3; mask = m2; }
  const out = new Float32Array(wet.length), a = 1 - strength;
  for (let f = 0; f < n; f++) {
    const m0 = f ? mask[f - 1] : mask[f], m1 = mask[f];
    for (let i = f * hop; i < (f + 1) * hop; i++) { const d = a * (m0 + (m1 - m0) * ((i - f * hop) / hop)); out[i] = wet[i] * (1 - d) + dry[i] * d; }
  }
  for (let i = n * hop; i < wet.length; i++) out[i] = wet[i];
  return out;
}

async function encodeMp3(x, onProgress) {
  const enc = await createMp3Encoder();
  enc.configure({ sampleRate: SR, channels: 1, vbrQuality: 0 });    // V0 like the desktop app
  const chunks = [], step = SR * 10;
  let size = 0;
  for (let p = 0; p < x.length; p += step) {
    const b = enc.encode([x.subarray(p, Math.min(p + step, x.length))]);
    if (b.length) { chunks.push(b.slice()); size += b.length; }
    onProgress(p / x.length);
  }
  const last = enc.finalize(); if (last.length) { chunks.push(last.slice()); size += last.length; }
  const out = new Uint8Array(size); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// The encoder writes no VBR header, so players guess the length from the first frame. Add a Xing frame with the frame and byte counts.
const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], SRT = [44100, 48000, 32000];
function addXing(mp3) {
  let p = 0; while (p + 4 < mp3.length && !(mp3[p] === 0xff && (mp3[p + 1] & 0xe0) === 0xe0)) p++;
  if (mp3.length - p < 4 || ((mp3[p + 1] >> 3) & 3) !== 3) return mp3;          // only MPEG1 Layer III
  const sr = SRT[(mp3[p + 2] >> 2) & 3], mono = ((mp3[p + 3] >> 6) & 3) === 3;
  let frames = 0, q = p;
  while (q + 4 <= mp3.length && mp3[q] === 0xff) { const br = BR[mp3[q + 2] >> 4]; if (!br) break; q += Math.floor(144000 * br / sr) + ((mp3[q + 2] >> 1) & 1); frames++; }
  const size = 192, hdr = [mp3[p], mp3[p + 1], (5 << 4) | (mp3[p + 2] & 0x0f) & ~2, mp3[p + 3]];   // 64 kbps, no padding
  const x = new Uint8Array(size); x.set(hdr, 0);
  const off = 4 + (mono ? 17 : 32); x.set([0x58, 0x69, 0x6e, 0x67], off);        // "Xing"
  const dv = new DataView(x.buffer); dv.setUint32(off + 4, 3); dv.setUint32(off + 8, frames); dv.setUint32(off + 12, mp3.length - p);
  const out = new Uint8Array(mp3.length + size); out.set(mp3.subarray(0, p)); out.set(x, p); out.set(mp3.subarray(p), p + size);
  return out;
}

async function run({ id, pcm, settings }) {
  const prog = (stage, v) => send({ type: "progress", id, stage, value: v });
  try {
    const dry = pcm;
    dsp.highpass(dry, 60);
    prog("denoise", 0);
    let wet = await denoise(dry, (v) => prog("denoise", v));
    const x = mixDryWet(dry, wet, settings.strength ?? 1);
    prog("master", 0);
    let pauses = dsp.findPauses(x), segs = [[0, 0, x.length / SR]], audio = x, shortened = false;
    if (settings.shorten_pauses && pauses.length) { const s = dsp.shorten(x, pauses); audio = s.audio; segs = s.segs; shortened = true; }
    const lv = dsp.master(audio, { normalize: settings.normalize !== false, lufs: settings.lufs ?? -16 });
    prog("master", 1);
    const mp3 = addXing(await encodeMp3(audio, (v) => prog("encode", v)));
    const result = { duration: x.length / SR, out_duration: audio.length / SR, lufs_in: lv.before, lufs_out: lv.after, pauses, segs, shortened, peaks: dsp.peaks(audio), spec: dsp.spectrogram(audio, 0, Math.min(30, audio.length / SR)) };
    const extras = {}, want = settings.formats || ["mp3"];            // lossless copies, made from the same mastered audio
    if (want.includes("wav")) extras.wav = encodeWav(audio, SR);
    if (want.includes("flac")) { prog("encode", 0.98); extras.flac = encodeFlac(audio, SR); }
    send({ type: "done", id, mp3, extras, result }, [mp3.buffer, result.spec.data.buffer, ...Object.values(extras).map((x) => x.buffer)]);
  } catch (e) {
    fail(id, /memory|alloc/i.test(String(e)) ? "OUT_OF_MEMORY" : "ENGINE_FAILED", String(e && e.message || e));
  }
}

onmessage = (ev) => { if (ev.data.type === "run") run(ev.data); };
