// Browser-only AudioClean. Files are decoded here, cleaned in a Web Worker, and returned as MP3 blobs.
import { abPlayer } from "./abplayer.js";
import { initThemes } from "./themes.js";
import { openPartPicker } from "./partpicker.js";
import { enhanceSelect, initSections, setSummary, flashSettings, renderPlan, initPresets, initFormats } from "./controls.js";
const $ = (s) => document.querySelector(s);
let onPref = () => {};
const store = { get: (k, d) => { try { const v = localStorage.getItem("lc." + k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem("lc." + k, JSON.stringify(v)); } catch { } onPref(); } };
const prefs = { scope: store.get("scope", "whole"), strength: store.get("strength", 100), lufs: store.get("lufs", "-16"), shorten: store.get("shorten", false), formats: store.get("formats", ["mp3"]) };
const MAX_MIN = 120;

const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const fmtB = (n) => n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.round(n / 1e3) + " KB";
const ERR = {
  DECODE_FAILED: ["This file is damaged, cut short, or not audio.", "Try another copy of the file."],
  OUT_OF_MEMORY: ["The browser ran out of memory.", "Close other tabs, use desktop Chrome, or cut the file into shorter parts."],
  ENGINE_FAILED: ["The noise engine stopped.", "Reload the page and retry."],
  TOO_LONG: [`This file is longer than ${MAX_MIN} minutes.`, "Cut it into shorter parts first."],
  CANCELED: ["You canceled this file.", ""],
};

// ---- toast
function toast(msg, kind = "") { const t = document.createElement("div"); t.className = "toast " + kind; t.textContent = msg; $("#toasts").append(t); setTimeout(() => t.remove(), 5000); }

// ---- settings UI
const LUFS = [["-14", "-14"], ["-16", "-16"], ["-19", "-19"], ["off", "Off"]];
$("#lufs").innerHTML = LUFS.map(([v, l]) => `<button class="key" role="radio" aria-checked="${prefs.lufs === v}" data-v="${v}">${l}</button>`).join("");
$("#lufs").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; prefs.lufs = b.dataset.v; store.set("lufs", prefs.lufs); [...$("#lufs").children].forEach((c) => c.setAttribute("aria-checked", c === b)); };
$("#strength").value = prefs.strength; $("#strength-out").textContent = prefs.strength + "%";
$("#strength").oninput = (e) => { prefs.strength = +e.target.value; $("#strength-out").textContent = prefs.strength + "%"; store.set("strength", prefs.strength); };
$("#shorten").setAttribute("aria-checked", prefs.shorten);
$("#shorten").onclick = () => { prefs.shorten = !prefs.shorten; $("#shorten").setAttribute("aria-checked", prefs.shorten); store.set("shorten", prefs.shorten); };
const SCOPES = [["whole", "Whole file", "Clean each file from start to end."], ["part", "Pick a part", "Choose a start and end on the waveform. Only that part is processed. It is faster, and good for testing."]];
const paintScope = () => {
  $("#scope").innerHTML = SCOPES.map(([v, l]) => `<button class="key" role="radio" aria-checked="${prefs.scope === v}" data-v="${v}">${l}</button>`).join("");
  $("#scope-hint").textContent = SCOPES.find((x) => x[0] === prefs.scope)[2];
};
$("#scope").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; prefs.scope = b.dataset.v; store.set("scope", prefs.scope); paintScope(); };
paintScope();
const levelText = () => (prefs.lufs === "off" ? "Original level" : `${prefs.lufs} LUFS`);
const scopeText = () => ({ whole: "Whole file", part: "Pick a part" }[prefs.scope]);
let presets = null;
const applySettings = (v) => {
  if (v.strength != null) prefs.strength = v.strength;
  if (v.lufs != null) prefs.lufs = v.lufs;
  if (v.shorten != null) prefs.shorten = v.shorten;
  for (const k of ["strength", "lufs", "shorten"]) store.set(k, prefs[k]);
  $("#strength").value = prefs.strength; $("#strength-out").textContent = prefs.strength + "%";
  [...$("#lufs").children].forEach((c) => c.setAttribute("aria-checked", c.dataset.v === prefs.lufs));
  $("#shorten").setAttribute("aria-checked", prefs.shorten);
};
onPref = () => {
  renderPlan($("#plan"), ["Fast mode", `${prefs.strength}% noise removal`, levelText(), prefs.shorten ? "Shorter pauses" : "Pauses kept", scopeText(), "Save " + prefs.formats.map((f) => f.toUpperCase()).join(" + ")]);
  setSummary("engine", `Fast · ${prefs.strength}%`); setSummary("level", levelText()); setSummary("pauses", prefs.shorten ? "Shortened" : "Kept"); setSummary("scope", scopeText()); setSummary("output", prefs.formats.map((f) => f.toUpperCase()).join(", "));
  presets?.refresh();
};
presets = initPresets({
  box: $("#presets"), fields: ["strength", "lufs", "shorten"], defaults: { strength: 100, lufs: "-16", shorten: false },
  builtin: [
    { id: "default", name: "Default", values: { strength: 100, lufs: "-16", shorten: false } },
    { id: "lecture", name: "Lecture, shorter pauses", values: { strength: 100, lufs: "-16", shorten: true } },
    { id: "gentle", name: "Gentle, keep room feel", values: { strength: 70, lufs: "-19", shorten: false } },
    { id: "loud", name: "Loud, for social video", values: { strength: 100, lufs: "-14", shorten: false } },
  ],
  get: () => ({ strength: prefs.strength, lufs: prefs.lufs, shorten: prefs.shorten }), apply: applySettings,
});
initFormats($("#formats"), { allowed: ["mp3", "flac", "wav"], get: () => prefs.formats, set: (v) => { prefs.formats = v; store.set("formats", v); } });
initSections(); $("#plan-edit").onclick = flashSettings; onPref();
initThemes($("#btn-theme"));
setInterval(() => { const d = new Date(); $("#drop-clock").textContent = String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0"); }, 1000);

// ---- jobs
const jobs = []; let seq = 0, running = null, worker = null;
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function addFiles(files) {
  for (const file of files) {
    if (!/^audio\/|\.(mp3|m4a|wav|flac|ogg|opus|aac)$/i.test(file.type + " " + file.name)) { toast(`${file.name}: not an audio file.`, "err"); continue; }
    jobs.push({ id: ++seq, file, state: prefs.scope === "part" ? "ready" : "queued", stage: "", pct: 0, settings: { strength: prefs.strength / 100, lufs: prefs.lufs === "off" ? -16 : +prefs.lufs, normalize: prefs.lufs !== "off", shorten_pauses: prefs.shorten, formats: [...prefs.formats] } });
  }
  paint(); pump();
  if (prefs.scope === "part") { const first = jobs.find((j) => j.state === "ready" && !j.pcm); if (first) openPick(first); }
}

// ---- part picker
let picker = null;
function pcmPeaks(pcm, a, b, n) {
  const sr = 48000, i0 = Math.floor(a * sr), i1 = Math.min(pcm.length, Math.floor(b * sr)), per = Math.max(1, Math.floor((i1 - i0) / n)), step = Math.max(1, per >> 6), out = [];
  for (let k = 0; k < n; k++) { const s = i0 + k * per, e = Math.min(i1, s + per); let m = 0; for (let i = s; i < e; i += step) { const v = Math.abs(pcm[i]); if (v > m) m = v; } out.push(m); }
  return out;
}
function wavBlob(pcm) {
  const n = pcm.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  return new Blob([buf], { type: "audio/wav" });
}
async function openPick(job) {
  if (picker || !jobs.includes(job)) return;
  if (!job.pcm) {
    job.busy = true; paint();
    try { job.pcm = await decode(job.file); }
    catch (e) { job.busy = false; job.state = "error"; job.err = ERR[e.code] ? e.code : "DECODE_FAILED"; paint(); return; }
    job.busy = false; paint();
    if (!jobs.includes(job)) { job.pcm = null; return; }
  }
  const url = URL.createObjectURL(job.file), dur = job.pcm.length / 48000;
  picker = openPartPicker({
    title: job.file.name, sub: `${fmtT(dur)} in total. Choose the part to process.`, duration: dur, audio: url,
    peaks: async (a, b, n) => pcmPeaks(job.pcm, a, b, n),
    initial: job.range || null, confirmLabel: "Process part",
    estimate: (len) => `About ${fmtT(Math.max(1, len / 2.5))} to process`,
    secondary: { label: "Process whole file", onClick: () => { job.range = null; job.state = "queued"; paint(); pump(); } },
    onClose: () => { URL.revokeObjectURL(url); picker = null; const nx = jobs.find((j) => j.state === "ready" && !j.busy && !j.pcm && j !== job); if (nx && prefs.scope === "part") setTimeout(() => openPick(nx), 250); },
    onConfirm: ({ start, end }) => { job.range = { start, end }; job.state = "queued"; paint(); pump(); },
  });
}

async function decode(file) {
  const buf = await file.arrayBuffer();
  const ctx = new AudioContext({ sampleRate: 48000 });
  try {
    const ab = await ctx.decodeAudioData(buf);
    if (ab.duration > MAX_MIN * 60) throw Object.assign(new Error("long"), { code: "TOO_LONG" });
    const n = ab.length, out = new Float32Array(n), ch = ab.numberOfChannels;
    for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ch; }
    return out;
  } catch (e) { throw e.code ? e : Object.assign(e, { code: /alloc|memory/i.test(String(e)) ? "OUT_OF_MEMORY" : "DECODE_FAILED" }); }
  finally { ctx.close(); }
}

function newWorker() { worker = new Worker(new URL("./engine/worker.js", import.meta.url), { type: "module" }); }

async function pump() {
  if (running) return;
  const job = jobs.find((j) => j.state === "queued"); if (!job) { if (jobs.some((j) => j.state === "done")) { try { new AudioContext().resume(); } catch { } } return; }
  running = job; job.state = "running"; job.stage = "decode"; job.pct = 0; job.t0 = performance.now(); paint();
  try {
    let pcm = job.pcm || await decode(job.file);
    job.pcm = null;
    if (job.state !== "running") return;
    if (job.range) {
      const a = Math.floor(job.range.start * 48000), b = Math.min(pcm.length, Math.floor(job.range.end * 48000));
      pcm = pcm.slice(a, b); job.origBlob = wavBlob(pcm);     // the player compares the part with the same part of the original
    }
    job.dur = pcm.length / 48000; job.stage = "denoise"; paint();
    if (!worker) newWorker();
    const res = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.id !== job.id) return;
        if (data.type === "progress") { job.stage = data.stage; job.pct = { denoise: 0.02 + 0.85 * data.value, master: 0.88 + 0.02 * data.value, encode: 0.9 + 0.1 * data.value }[data.stage] ?? job.pct; paint(); }
        else if (data.type === "done") resolve(data); else if (data.type === "error") reject(Object.assign(new Error(data.message), { code: data.code }));
      };
      worker.onerror = (e) => reject(Object.assign(new Error(e.message), { code: "ENGINE_FAILED" }));
      worker.postMessage({ type: "run", id: job.id, pcm, settings: job.settings }, [pcm.buffer]);
    });
    job.mp3 = new Blob([res.mp3], { type: "audio/mpeg" });
    const MIME = { mp3: "audio/mpeg", flac: "audio/flac", wav: "audio/wav" };    // the MP3 is always made for the player. The saved list follows the settings.
    job.outs = (job.settings.formats || ["mp3"]).map((f) => ({ fmt: f, blob: f === "mp3" ? job.mp3 : new Blob([res.extras[f]], { type: MIME[f] }) }));
    job.url = URL.createObjectURL(job.mp3); job.origUrl = URL.createObjectURL(job.origBlob || job.file);
    job.result = res.result; job.secs = (performance.now() - job.t0) / 1000; job.state = "done"; job.pct = 1;
    toast(`${job.file.name} is ready.`, "ok");
  } catch (e) {
    if (job.state === "canceled") { /* keep */ } else { job.state = "error"; job.err = ERR[e.code] ? e.code : "ENGINE_FAILED"; job.detail = e.message; if (e.code === "ENGINE_FAILED" || e.code === "OUT_OF_MEMORY") { worker?.terminate(); worker = null; } }
  }
  running = null; paint(); pump();
}

function cancel(job) {
  if (job.state === "queued") { job.state = "canceled"; job.err = "CANCELED"; }
  else if (job === running) { job.state = "canceled"; job.err = "CANCELED"; worker?.terminate(); worker = null; running = null; pump(); }
  paint();
}
const retry = (job) => { job.state = "queued"; job.pct = 0; job.err = null; paint(); pump(); };
const remove = (job) => { if (job === running) cancel(job); job.pcm = null; jobs.splice(jobs.indexOf(job), 1); [job.url, job.origUrl, ...Object.values(job.urls || {})].forEach((u) => u && URL.revokeObjectURL(u)); paint(); };

const stampT = (s) => { s = Math.round(s); return `${String(Math.floor(s / 60)).padStart(2, "0")}m${String(s % 60).padStart(2, "0")}s`; };
// One download key per saved format. The links are built once per card.
function dlHtml(job) {
  const stamp = outName(job, "x").slice(0, -2);
  job.urls = job.urls || {};
  return job.outs.map((o, i) => { job.urls[o.fmt] = job.urls[o.fmt] || URL.createObjectURL(o.blob); return `<a class="key ${i === 0 ? "primary" : ""}" href="${job.urls[o.fmt]}" download="${esc(stamp)}.${o.fmt}">Download ${o.fmt.toUpperCase()}</a>`; }).join("");
}
function outName(job, ext = "mp3") { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return job.file.name.replace(/\.[^.]+$/, "") + (job.range ? `_part_${stampT(job.range.start)}-${stampT(job.range.end)}` : "") + `_clean_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`; }

// ---- cards
const STAGE = { decode: "Reading file", denoise: "Removing noise", master: "Mastering", encode: "Encoding MP3" };
function card(job) {
  const li = document.createElement("li"); li.className = "card"; li.dataset.id = job.id;
  const chip = { queued: ["WAITING", ""], ready: [job.busy ? "READING" : "READY", job.busy ? "run" : ""], running: [(STAGE[job.stage] || "Working").toUpperCase(), "run"], done: ["DONE", "ok"], error: ["ERROR", "err"], canceled: ["CANCELED", ""] }[job.state];
  let body = "";
  if (job.state === "running") body = `<div class="bar"><i style="width:${Math.round(job.pct * 100)}%"></i></div><div class="meta">${Math.round(job.pct * 100)}% · ${STAGE[job.stage] || ""}${job.dur ? " · " + fmtT(job.dur) + " of audio" : ""}</div>`;
  else if (job.state === "queued") body = `<div class="meta">Waiting for the engine.</div>`;
  else if (job.state === "ready") body = `<div class="meta">${job.busy ? "Reading the file so you can see the waveform." : "Waiting for you. Choose the part to process, or process the whole file."}</div><div class="actions"><button class="key mini primary" data-a="pick" ${job.busy ? "disabled" : ""}>Choose a part</button><button class="key mini" data-a="whole" ${job.busy ? "disabled" : ""}>Process whole file</button><button class="key mini" data-a="remove">Remove</button></div>`;
  else if (job.state === "error" || job.state === "canceled") { const [m, h] = ERR[job.err]; body = `<div class="meta"><b>${esc(m)}</b> ${esc(h)}</div><div class="actions"><button class="key mini primary" data-a="retry">Retry</button><button class="key mini" data-a="remove">Remove</button></div>`; }
  else {
    const r = job.result;
    body = `<div class="stats">
      <div class="stat"><small>Length</small><b>${fmtT(r.duration)}${r.shortened ? " to " + fmtT(r.out_duration) : ""}</b></div>
      <div class="stat"><small>Loudness</small><b>${r.lufs_in.toFixed(1)} to ${r.lufs_out.toFixed(1)} LUFS</b></div>
      <div class="stat"><small>Size</small><b>${job.outs.map((o) => o.fmt.toUpperCase() + " " + fmtB(o.blob.size)).join(", ")}</b></div>
      <div class="stat"><small>Time taken</small><b>${fmtT(job.secs)} (${(r.duration / job.secs).toFixed(1)}x)</b></div></div>
      <div class="abp">
        <div class="ctrl"><button class="key go" data-p="play">Play</button>
          <input type="range" class="seek" min="0" max="1000" value="0" aria-label="Seek" data-p="seek"><span class="meta" data-p="time">0:00</span></div>
        <div class="ctrl"><div class="seg ab2" role="radiogroup" aria-label="Which version you hear">
            <button class="key" role="radio" aria-checked="false" data-p="A">A &nbsp;Original</button><button class="key" role="radio" aria-checked="true" data-p="B">B &nbsp;Cleaned</button></div>
          <label class="check"><input type="checkbox" checked data-p="match"> Match loudness</label>
          <label class="check"><input type="checkbox" data-p="loop" ${job.range ? "checked" : ""}> Loop <kbd>L</kbd></label>
          <label class="check">Speed <select data-p="speed" aria-label="Playback speed"><option>0.75</option><option selected>1</option><option>1.25</option><option>1.5</option><option>2</option></select></label>
          <span class="keys">Switch <kbd>B</kbd> Play <kbd>Space</kbd> Seek <kbd>&larr;</kbd><kbd>&rarr;</kbd></span></div>
      </div>
      <div class="actions">${dlHtml(job)}<button class="key mini" data-a="another" title="Choose a different part of this file">Choose another part</button><button class="key mini" data-a="remove">Remove</button></div>
      <audio preload="auto" src="${job.url}"></audio><audio preload="auto" src="${job.origUrl}"></audio>`;
  }
  li.innerHTML = `<div class="card-head"><div><div class="name">${esc(job.file.name)}</div><div class="meta">${fmtB(job.file.size)}${job.range ? ` · Part ${fmtT(job.range.start)} to ${fmtT(job.range.end)}` : ""}</div></div><span class="chip ${chip[1]}">${chip[0]}</span></div>${body}${job.state === "running" || job.state === "queued" ? `<div class="actions"><button class="key mini danger" data-a="cancel">Cancel</button></div>` : ""}`;
  li.onclick = (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a; if (!a) return;
    if (a === "cancel") cancel(job); else if (a === "retry") retry(job); else if (a === "remove") remove(job);
    else if (a === "pick") openPick(job);
    else if (a === "whole") { job.range = null; job.pcm = null; job.state = "queued"; paint(); pump(); }
    else if (a === "another") { const nj = { id: ++seq, file: job.file, state: "ready", stage: "", pct: 0, settings: { ...job.settings } }; jobs.push(nj); paint(); openPick(nj); }
  };
  li.querySelectorAll("select").forEach(enhanceSelect);
  if (job.state === "done") abPlayer(li, job);
  return li;
}
function paint() {
  const list = $("#list"), keep = new Map([...list.children].map((c) => [c.dataset.id, c]));
  const sig = (j) => [j.state, j.stage, Math.round(j.pct * 100), j.busy ? 1 : 0].join();
  list.replaceChildren(...jobs.map((j) => { const old = keep.get(String(j.id)); if (old && old.dataset.sig === sig(j)) return old; if (old && j.state === "done" && old.dataset.state === "done") return old; const el = card(j); el.dataset.sig = sig(j); el.dataset.state = j.state; return el; }));
  $("#empty").hidden = jobs.length > 0;
}

// ---- drop zone
const drop = $("#drop"), input = $("#file-input");
drop.onclick = () => input.click(); drop.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } };
input.onchange = () => { addFiles([...input.files]); input.value = ""; };
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => addFiles([...e.dataTransfer.files]));
addEventListener("beforeunload", (e) => { if (running) { e.preventDefault(); e.returnValue = ""; } });

// ---- offline use and install
const pill = $("#net-pill"), installBtn = $("#btn-install");
let installEvent = null;
async function offlineState() {
  const ready = await caches.match("vendor/df/df_bg.wasm.gz").catch(() => null);
  pill.textContent = !navigator.onLine ? "Offline · working" : ready ? "Ready for offline use" : "Saving for offline…";
  pill.title = ready ? "The engine is saved on this device. This page works with no network." : "Keep this page open until the engine is saved (12 MB).";
}
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => { offlineState(); setTimeout(offlineState, 4000); setTimeout(offlineState, 15000); }).catch(() => { pill.textContent = "No offline cache"; });
  addEventListener("online", offlineState); addEventListener("offline", offlineState);
}
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; installBtn.hidden = false; });
installBtn.onclick = async () => { if (!installEvent) return; installEvent.prompt(); await installEvent.userChoice; installEvent = null; installBtn.hidden = true; };
addEventListener("appinstalled", () => { installBtn.hidden = true; toast("Installed. Open it from your apps."); });
