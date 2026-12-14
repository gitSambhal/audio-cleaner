// AudioClean front end. No build step. Talks to the local FastAPI server.
import { initThemes } from "/themes.js";
import { openPartPicker } from "/partpicker.js";
import { enhanceSelect, initSections, setSummary, flashSettings, renderPlan, initPresets, initFormats } from "/controls.js";
const $ = (s, r = document) => r.querySelector(s);
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
};

// ---------- formatting ----------
const fmtTime = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`;
};
const fmtEta = (s) => (s == null ? "" : s < 60 ? `${Math.max(1, Math.round(s))} s left` : s < 3600 ? `${Math.round(s / 60)} min left` : `${(s / 3600).toFixed(1)} h left`);
const fmtSize = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const MODE_NAME = { fast: "Fast", quality: "Quality", studio: "Studio" };
const MODES = {
  fast:    { name: "Fast",    desc: "DeepFilterNet3. Removes noise at about 30x real time.", perHour: "about 2 min per hour", tag: "Fastest" },
  quality: { name: "Quality", desc: "MossFormer2. Stronger on heavy noise and hiss.", perHour: "about 6 min per hour", tag: "Default" },
  studio:  { name: "Studio",  desc: "Quality plus voice restoration that rebuilds lost high frequencies.", perHour: "about 3 hours per hour", tag: "Slow", warn: true },
};

// ---------- settings ----------
let onPref = () => {};                       // runs after every saved setting. It repaints the summary.
const store = {
  get(k, d) { try { const v = localStorage.getItem("lc." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("lc." + k, JSON.stringify(v)); } catch {} onPref(); },
};
const prefs = { scope: store.get("scope", store.get("sample", false) ? "sample" : "whole"), sampleLen: store.get("sampleLen", 60), shorten: store.get("shorten", false), mode: store.get("mode", "quality"), strength: store.get("strength", 100), lufs: store.get("lufs", "-16"), sound: store.get("sound", true), formats: store.get("formats", ["mp3"]) };
const currentSettings = () => ({ mode: prefs.mode, strength: prefs.strength / 100, format: prefs.formats[0], formats: prefs.formats, normalize: prefs.lufs !== "off", shorten_pauses: prefs.shorten, lufs: prefs.lufs === "off" ? -16 : Number(prefs.lufs) });

// The saved files of a finished job. Old results have no list, so fall back to the main file.
const filesOf = (r) => r.files || [{ fmt: r.format, name: r.out_name, size: r.out_size }];
const dlLinks = (id, r, cls = "key mini") => {
  const fs = filesOf(r);
  return fs.length === 1
    ? [h("a", { class: cls, href: `/api/jobs/${id}/download`, download: fs[0].name, title: `Download ${fs[0].fmt.toUpperCase()}` }, cls.includes("mini") && !cls.includes("primary") ? "Download" : "Download")]
    : fs.map((f) => h("a", { class: cls, href: `/api/jobs/${id}/download?fmt=${f.fmt}`, download: f.name, title: `${f.name} (${fmtSize(f.size)})` }, f.fmt.toUpperCase()));
};

// ---------- api ----------
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: { "X-LC": "1", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { toast("err", "Cannot reach the app server.", "Check that python run.py is still running."); throw new Error("network"); }
  if (!res.ok) { toast("err", `Request failed (${res.status}).`, await res.text().catch(() => "")); throw new Error(String(res.status)); }
  return res.status === 204 ? null : res.json().catch(() => null);
}

// ---------- toasts, banner, sound ----------
function toast(kind, msg, sub = "", ms = 6000) {
  const t = h("div", { class: `toast ${kind}` }, msg, sub ? h("small", { text: sub }) : null);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), ms);
}
function banner(msg, warn = false) {
  const b = $("#banner");
  b.hidden = !msg; b.textContent = msg || ""; b.classList.toggle("warn", warn);
}
let actx;
function chime() {
  if (!prefs.sound) return;
  try {
    actx = actx || new AudioContext();
    [660, 880].forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      const t = actx.currentTime + i * 0.16;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.start(t); o.stop(t + 0.4);
    });
  } catch {}
}

// ---------- state ----------
const jobs = new Map();       // server jobs
const uploads = new Map();    // local, in-flight uploads
let health = null;
let wasBusy = false;
const ACTIVE = new Set(["prepare", "denoise", "restore", "master", "analyze"]);
const isBusy = (j) => j.status === "queued" || ACTIVE.has(j.status);

// ---------- settings panel ----------
function renderModes() {
  const box = $("#modes");
  box.replaceChildren();
  for (const [key, m] of Object.entries(MODES)) {
    const missing = health && !health.engines[key];
    const first = health && !missing && key !== "fast" && !health.models_cached[key];
    const tag = missing ? "Not installed" : first ? (key === "studio" ? "Downloads 2 GB first" : "Downloads 210 MB first") : m.tag;
    box.append(h("button", { class: "mode", role: "radio", "aria-checked": String(prefs.mode === key), disabled: missing, onclick: () => { prefs.mode = key; store.set("mode", key); renderModes(); } },
      h("span", { class: "m-name" }, m.name, h("span", { class: `tag ${m.warn || missing ? "warn" : ""}`, text: tag })),
      h("span", { class: "m-desc", text: m.desc }),
      h("span", { class: "m-desc", text: `Speed: ${m.perHour}` })));
  }
}
function bindSettings() {
  const s = $("#strength"), so = $("#strength-out");
  s.value = prefs.strength; so.textContent = `${prefs.strength}%`;
  s.oninput = () => { prefs.strength = +s.value; so.textContent = `${s.value}%`; store.set("strength", prefs.strength); };
  const LUFS = [["-14", "-14", "Loud. Like YouTube or Reels."], ["-16", "-16", "Speech level. Good for talks and podcasts."], ["-19", "-19", "Quiet. Wide dynamics."], ["off", "Off", "Keep the original level."]];
  const seg = $("#lufs");
  const paintSeg = () => { seg.replaceChildren(...LUFS.map(([v, label]) => h("button", { class: "key", role: "radio", "aria-checked": String(prefs.lufs === v), onclick: () => { prefs.lufs = v; store.set("lufs", v); paintSeg(); } }, label))); $("#lufs-hint").textContent = LUFS.find((x) => x[0] === prefs.lufs)?.[2] || ""; };
  paintSeg();
  const sh = $("#shorten");
  const paintShorten = () => sh.setAttribute("aria-checked", String(prefs.shorten));
  sh.onclick = () => { prefs.shorten = !prefs.shorten; store.set("shorten", prefs.shorten); paintShorten(); };
  paintShorten();
  const sc = $("#scope"), sl = $("#sample-len");
  const SCOPES = [["whole", "Whole file", "Clean each file from start to end."], ["sample", "Sample", "Cut a clip from the middle of each file and run Fast, Quality and Studio. Then compare them."], ["part", "Pick a part", "Choose a start and end on the waveform. Only that part is processed and saved."]];
  const paintScope = () => {
    sc.replaceChildren(...SCOPES.map(([v, label]) => h("button", { class: "key", role: "radio", "aria-checked": String(prefs.scope === v), onclick: () => { prefs.scope = v; store.set("scope", v); paintScope(); } }, label)));
    sl.replaceChildren(...[30, 60, 90].map((n) => h("button", { class: "key", role: "radio", "aria-checked": String(prefs.sampleLen === n), onclick: () => { prefs.sampleLen = n; store.set("sampleLen", n); paintScope(); } }, `${n} s`)));
    sl.hidden = prefs.scope !== "sample";
    $("#scope-hint").textContent = SCOPES.find((x) => x[0] === prefs.scope)[2];
  };
  paintScope();
  // ---- apply a full set of settings (presets and reset), then repaint every control
  const applySettings = (v) => {
    if (v.mode && (!health || health.engines[v.mode])) prefs.mode = v.mode;
    if (v.strength != null) prefs.strength = v.strength;
    if (v.lufs != null) prefs.lufs = v.lufs;
    if (v.shorten != null) prefs.shorten = v.shorten;
    for (const k of ["mode", "strength", "lufs", "shorten"]) store.set(k, prefs[k]);
    s.value = prefs.strength; so.textContent = `${prefs.strength}%`;
    renderModes(); paintSeg(); paintShorten();
  };
  const levelText = () => (prefs.lufs === "off" ? "Original level" : `${prefs.lufs} LUFS`);
  const scopeText = () => ({ whole: "Whole file", sample: `Sample ${prefs.sampleLen} s`, part: "Pick a part" }[prefs.scope]);
  let presets = null;
  onPref = () => {
    renderPlan($("#plan"), [`${MODE_NAME[prefs.mode]} mode`, `${prefs.strength}% noise removal`, levelText(), prefs.shorten ? "Shorter pauses" : "Pauses kept", scopeText(), "Save " + prefs.formats.map((f) => f.toUpperCase()).join(" + ")]);
    setSummary("engine", `${MODE_NAME[prefs.mode]} · ${prefs.strength}%`); setSummary("level", levelText()); setSummary("pauses", prefs.shorten ? "Shortened" : "Kept"); setSummary("scope", scopeText()); setSummary("output", prefs.formats.map((f) => f.toUpperCase()).join(", "));
    presets?.refresh();
  };
  presets = initPresets({
    box: $("#presets"), fields: ["mode", "strength", "lufs", "shorten"], defaults: { mode: "quality", strength: 100, lufs: "-16", shorten: false },
    builtin: [
      { id: "default", name: "Default", values: { mode: "quality", strength: 100, lufs: "-16", shorten: false } },
      { id: "lecture", name: "Lecture, shorter pauses", values: { mode: "quality", strength: 100, lufs: "-16", shorten: true } },
      { id: "quick", name: "Quick draft (Fast)", values: { mode: "fast", strength: 100, lufs: "-16", shorten: false } },
      { id: "gentle", name: "Gentle, keep room feel", values: { mode: "quality", strength: 70, lufs: "-19", shorten: false } },
      { id: "loud", name: "Loud, for social video", values: { mode: "quality", strength: 100, lufs: "-14", shorten: false } },
      { id: "best", name: "Best quality (slow)", values: { mode: "studio", strength: 100, lufs: "-16", shorten: false } },
    ],
    get: () => ({ mode: prefs.mode, strength: prefs.strength, lufs: prefs.lufs, shorten: prefs.shorten }), apply: applySettings,
  });
  initFormats($("#formats"), { allowed: ["mp3", "m4a", "flac", "wav", "opus"], get: () => prefs.formats, set: (v) => { prefs.formats = v; store.set("formats", v); } });
  initSections(); $("#plan-edit").onclick = flashSettings; onPref();
  const snd = $("#btn-sound");
  const paintSound = () => { snd.textContent = prefs.sound ? "Sound on" : "Sound off"; snd.setAttribute("aria-pressed", String(prefs.sound)); };
  snd.onclick = () => { prefs.sound = !prefs.sound; store.set("sound", prefs.sound); paintSound(); if (prefs.sound) chime(); };
  paintSound();
  initThemes($("#btn-theme"), () => { if (P) drawWave(); });
  const clock = () => { const d = new Date(); $("#drop-clock").textContent = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  clock(); setInterval(clock, 30000);
  $("#btn-open-out").onclick = () => api("POST", "/api/open-output");
}

// ---------- drop zone and uploads ----------
function initDrop() {
  const drop = $("#drop"), input = $("#file-input");
  const bars = $("#drop-bars");
  for (let i = 0; i < 15; i++) {
    const hgt = 6 + Math.abs(Math.sin(i * 1.3)) * 26;
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("x", 4 + i * 7.6); r.setAttribute("width", 4); r.setAttribute("rx", 2);
    r.setAttribute("y", 20 - hgt / 2); r.setAttribute("height", hgt); r.style.animationDelay = `${i * 0.09}s`;
    bars.append(r);
  }
  drop.onclick = () => input.click();
  drop.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } };
  input.onchange = () => { addFiles([...input.files]); input.value = ""; };
  for (const ev of ["dragenter", "dragover"]) window.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
  for (const ev of ["dragleave", "drop"]) window.addEventListener(ev, (e) => { e.preventDefault(); if (ev === "drop" || e.target === document.documentElement || !e.relatedTarget) drop.classList.remove("over"); });
  window.addEventListener("drop", (e) => { const fs = [...(e.dataTransfer?.files || [])]; if (fs.length) addFiles(fs); });
}

let uploadChain = Promise.resolve();
function addFiles(files) {
  if (!files.length) return;
  if (health && !health.engines[prefs.mode]) return toast("err", `The ${MODE_NAME[prefs.mode]} engine is not installed.`, "Run python setup.py in the project folder.");
  if (health && health.disk_free_gb < 2) toast("warn", "Low disk space.", `${health.disk_free_gb} GB free. Long files can need several GB.`);
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  const settings = currentSettings();
  toast("ok", `Adding ${files.length} file${files.length > 1 ? "s" : ""}`, prefs.scope === "sample" ? `Sample test: ${prefs.sampleLen} s in all modes` : prefs.scope === "part" ? "Choose a part for each file" : `${MODE_NAME[settings.mode]} mode`, 2500);
  for (const f of files) {
    const id = "up" + Math.random().toString(36).slice(2, 8);
    uploads.set(id, { id, name: f.name, size: f.size, pct: 0, settings, status: "uploading", sample: prefs.scope === "sample", part: prefs.scope === "part", sampleLen: prefs.sampleLen });
    paint();
    uploadChain = uploadChain.then(() => uploadOne(id, f, settings));
  }
}
function uploadOne(id, file, settings) {
  return new Promise((resolve) => {
    const up = uploads.get(id);
    const fd = new FormData();
    fd.append("settings", JSON.stringify(settings));
    if (up.sample) fd.append("length", String(up.sampleLen));
    if (up.part) fd.append("hold", "true");
    fd.append("files", file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", up.sample ? "/api/samples" : "/api/jobs");
    xhr.setRequestHeader("X-LC", "1");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) { up.pct = e.loaded / e.total; paint(id); } };
    const fail = (msg) => { up.status = "error"; up.error = { message: msg, hint: "Check that the app server is running, then add the file again." }; paint(id); resolve(); };
    xhr.onerror = () => fail("The upload failed.");
    xhr.ontimeout = () => fail("The upload timed out.");
    xhr.onload = () => {
      if (xhr.status !== 200) return fail(`The server refused the file (${xhr.status}).`);
      try { JSON.parse(xhr.responseText).forEach((j) => { jobs.set(j.id, j); if (j.status === "ready") queuePick(j.id); }); } catch {}
      uploads.delete(id); paint(); resolve();
    };
    xhr.send(fd);
  });
}

// ---------- part picker ----------
const lastRange = new Map();                 // job id -> last chosen range
const pickQueue = [];
let picker = null;
const MODE_FACTOR = { fast: 0.04, quality: 0.1, studio: 3 };     // seconds of work for 1 second of audio
function queuePick(id) { pickQueue.push(id); setTimeout(nextPick, 300); }
function nextPick() {
  if (picker) return;
  const id = pickQueue.shift();
  if (id) openPicker(id);
}
function openPicker(id) {
  const j = jobs.get(id);
  if (!j || picker) return;
  const modes = new Set([prefs.mode]);
  const chips = h("div", { class: "pp-modes" }, h("span", { class: "label", text: "Modes" }));
  const paintModes = () => { chips.replaceChildren(chips.firstChild, ...Object.entries(MODES).filter(([k]) => !health || health.engines[k]).map(([k, m]) => h("button", { class: "key mini", role: "checkbox", "aria-checked": String(modes.has(k)),
    onclick: () => { if (modes.has(k) && modes.size > 1) modes.delete(k); else modes.add(k); paintModes(); picker?.refresh(); } }, m.name))); };
  paintModes();
  picker = openPartPicker({
    title: j.name, sub: `${fmtTime(j.duration)} in total. Choose the part to process.`, duration: j.duration,
    audio: `/api/jobs/${id}/audio/original`,
    peaks: async (a, b, n) => (await (await fetch(`/api/jobs/${id}/overview?start=${a}&end=${b}&n=${n}`)).json()).peaks,
    initial: lastRange.get(id) || null, extra: chips, confirmLabel: "Process part",
    estimate: (len) => `About ${fmtTime(len * [...modes].reduce((s, m) => s + MODE_FACTOR[m], 0))} to process`,
    secondary: j.status === "ready" ? { label: "Process whole file", onClick: () => api("POST", `/api/jobs/${id}/start`) } : null,
    onClose: () => { picker = null; setTimeout(nextPick, 200); },
    onConfirm: async ({ start, end }) => {
      lastRange.set(id, { start, end });
      await api("POST", `/api/jobs/${id}/part`, { start, end, modes: [...modes], settings: currentSettings() });
      toast("ok", "Part added", `${fmtTime(start)} to ${fmtTime(end)} in ${[...modes].map((m) => MODE_NAME[m]).join(", ")}`, 3500);
    },
  });
}

// ---------- cards ----------
const list = $("#list");
function cardFor(id) { return list.querySelector(`[data-id="${CSS.escape(id)}"]`); }

function groupsOf() {                         // sample jobs share a group id. They show as one card.
  const m = new Map();
  for (const j of jobs.values()) {
    if (!j.group) continue;
    if (!m.has(j.group)) m.set(j.group, { id: "g_" + j.group, isGroup: true, gid: j.group, jobs: [], created: j.created, info: j.group_info });
    m.get(j.group).jobs.push(j);
  }
  const ORDER = { fast: 0, quality: 1, studio: 2 };
  for (const g of m.values()) g.jobs.sort((a, b) => ((a.run || 1) - (b.run || 1)) || (ORDER[a.settings.mode] - ORDER[b.settings.mode]));
  return [...m.values()];
}

function paint(onlyId) {
  const single = onlyId && !jobs.get(onlyId)?.group;
  if (single) { const it = jobs.get(onlyId) || uploads.get(onlyId); if (it) upsertCard(it); }
  else {
    const items = [...[...jobs.values()].filter((j) => !j.group), ...groupsOf(), ...uploads.values()];
    const ids = new Set(items.map((i) => i.id));
    [...list.children].forEach((c) => { if (!ids.has(c.dataset.id)) c.remove(); });
    items.sort((a, b) => (a.created || Infinity) - (b.created || Infinity)).forEach((it) => upsertCard(it));
  }
  paintSummary();
}

function upsertCard(it) {
  let el = cardFor(it.id);
  const key = it.isGroup ? it.jobs.map((j) => j.status).join() : it.status + (it.error?.code || "");
  if (!el) { el = h("li", { class: "card", "data-id": it.id }); list.append(el); }
  if (el.dataset.key !== key) { el.dataset.key = key; it.isGroup ? buildGroup(el, it) : buildCard(el, it); }
  it.isGroup ? patchGroup(el, it) : patchCard(el, it);
}

const rerun = new Map();                       // group id -> modes chosen for the next run
const tagOf = (j) => `${Math.round(j.settings.strength * 100)}% · ${j.settings.normalize ? j.settings.lufs + " LUFS" : "no level"}`;
function rebuildGroup(gid) { const el = cardFor("g_" + gid); if (el) el.dataset.key = ""; paint(); }
function buildGroup(el, g) {
  const busy = g.jobs.some(isBusy), doneN = g.jobs.filter((j) => j.status === "done").length;
  const kind = g.info.kind || "sample", multi = new Set(g.jobs.map((j) => j.run || 1)).size > 1;
  el.className = `card group ${doneN === g.jobs.length ? "done" : ""}`;
  const rows = g.jobs.map((j) => {
    const mode = j.settings.mode, st = j.status;
    let mid;
    if (st === "done") mid = h("span", { class: "result" }, h("span", {}, "Took ", h("b", { text: fmtTime(j.result.seconds) })), h("span", {}, h("b", { text: `${(j.duration / j.result.seconds).toFixed(1)}x` }), " real time"), h("span", {}, h("b", { text: `${fmt1(j.result.lufs_out)} LUFS` })));
    else if (st === "error" || st === "canceled") mid = h("span", { class: "result err", text: st === "canceled" ? "Canceled" : (j.error?.message || "Failed") });
    else if (st === "queued") mid = h("span", { class: "result", text: "Waiting in the queue" });
    else mid = h("span", { class: "gmid" }, bar(), h("span", { class: "result", "data-r": "gl" }));
    return h("div", { class: "grow", "data-job": j.id },
      h("b", { class: "gmode" }, MODE_NAME[mode], h("small", { text: (multi ? `Run ${j.run || 1} · ` : "") + tagOf(j) })), mid,
      h("span", { class: `chip ${st === "done" ? "ok" : st === "error" ? "err" : ACTIVE.has(st) ? "run" : ""}`, text: st === "done" ? "Done" : st === "error" ? "Failed" : st === "queued" ? "Queued" : st === "canceled" ? "Canceled" : (j.stage_label || st) }),
      st === "done" ? h("span", { class: "gact" },
        h("button", { class: "key mini", title: `Use ${MODE_NAME[mode]} for full files`, onclick: () => { prefs.mode = mode; store.set("mode", mode); renderModes(); toast("ok", `${MODE_NAME[mode]} mode selected`, "New files use this mode.", 3500); } }, "Use"),
        kind === "part" ? h("span", { class: "dl-group" }, filesOf(j.result).length > 1 ? "Save" : null, ...(filesOf(j.result).length > 1 ? dlLinks(j.id, j.result) : [h("a", { class: "key mini", href: `/api/jobs/${j.id}/download`, download: j.result.out_name, title: "Download this part" }, "Save")])) : null) : h("span", {}));
  });
  const modesUsed = [...new Set(g.jobs.map((j) => MODE_NAME[j.settings.mode]))].join(", ");
  const panel = rerun.has(g.gid) ? (() => {
    const set = rerun.get(g.gid);
    return h("div", { class: "rerun" },
      h("span", { class: "label", text: "Run again" }),
      h("div", { class: "pp-modes" }, ...Object.entries(MODES).filter(([k]) => !health || health.engines[k]).map(([k, m]) => h("button", { class: "key mini", role: "checkbox", "aria-checked": String(set.has(k)),
        onclick: () => { if (set.has(k) && set.size > 1) set.delete(k); else set.add(k); rebuildGroup(g.gid); } }, m.name))),
      h("small", { text: `Uses noise strength ${prefs.strength}% and loudness ${prefs.lufs === "off" ? "off" : prefs.lufs + " LUFS"} from the left panel. Change them there first.` }),
      h("div", { class: "actions" },
        h("button", { class: "key mini primary", onclick: async () => { await api("POST", `/api/groups/${g.gid}/run`, { modes: [...set], settings: currentSettings() }); rerun.delete(g.gid); toast("ok", "Run added", [...set].map((m) => MODE_NAME[m]).join(", "), 3000); } }, "Start"),
        h("button", { class: "key mini", onclick: () => { rerun.delete(g.gid); rebuildGroup(g.gid); } }, "Cancel")));
  })() : null;
  el.replaceChildren(
    h("div", { class: "card-head" },
      h("div", {}, h("div", { class: "name" }, h("span", { class: "tag-s", text: kind === "part" ? "PART" : "SAMPLE" }), g.info.name),
        h("div", { class: "meta", text: `${fmtTime(g.info.length)} from ${fmtTime(g.info.start)}  ·  ${modesUsed}${kind === "part" ? "  ·  saved in the output folder" : ""}` })),
      h("span", { class: `chip ${doneN === g.jobs.length ? "ok" : busy ? "run" : ""}`, text: `${doneN} of ${g.jobs.length} done` })),
    ...rows, ...(panel ? [panel] : []),
    h("div", { class: "actions" },
      h("button", { class: "key mini primary", disabled: !doneN, onclick: () => openGroupCompare(g.gid) }, "Compare"),
      h("button", { class: "key mini", disabled: !!panel, title: "Run this clip again with the current settings", onclick: () => { rerun.set(g.gid, new Set([g.jobs[g.jobs.length - 1].settings.mode])); rebuildGroup(g.gid); } }, "Run again"),
      busy ? h("button", { class: "key mini", onclick: () => g.jobs.forEach((j) => api("POST", `/api/jobs/${j.id}/cancel`)) }, "Cancel") : null,
      h("button", { class: "key mini", onclick: () => g.jobs.forEach((j) => api("DELETE", `/api/jobs/${j.id}`)) }, "Remove")));
}
function patchGroup(el, g) {
  for (const j of g.jobs) {
    if (!ACTIVE.has(j.status)) continue;
    const row = el.querySelector(`[data-job="${CSS.escape(j.id)}"]`); if (!row) continue;
    const fill = row.querySelector('[data-r="fill"]'), gl = row.querySelector('[data-r="gl"]');
    const pct = Math.round(j.progress * 100);
    if (fill) fill.style.width = `${pct}%`;
    if (gl) gl.textContent = `${j.stage_label} ${pct}%${j.eta ? "  ·  " + fmtEta(j.eta) : ""}`;
  }
}

function buildCard(el, it) {
  el.className = `card ${it.status === "done" ? "done" : it.status === "error" || it.status === "canceled" ? "error" : ""}`;
  const st = it.status;
  const head = h("div", { class: "card-head" }, h("div", {}, h("div", { class: "name", text: it.name }), h("div", { class: "meta", "data-r": "meta" })), h("span", { class: "chip", "data-r": "chip" }));
  const parts = [head];
  if (st === "uploading") {
    parts.push(bar(), h("div", { class: "progress-line" }, h("span", { "data-r": "l1" }), h("span", {})));
  } else if (st === "ready") {
    parts.push(h("div", { class: "progress-line" }, h("span", { text: "Waiting for you. Choose the part to process, or process the whole file." })),
      h("div", { class: "actions" },
        h("button", { class: "key mini primary", onclick: () => openPicker(it.id) }, "Choose a part"),
        h("button", { class: "key mini", onclick: () => api("POST", `/api/jobs/${it.id}/start`) }, "Process whole file"),
        h("button", { class: "key mini", onclick: () => api("DELETE", `/api/jobs/${it.id}`) }, "Remove")));
  } else if (st === "queued") {
    parts.push(h("div", { class: "progress-line" }, h("span", { text: "Waiting for the files before it to finish." })), h("div", { class: "actions" }, h("button", { class: "key mini", onclick: () => api("POST", `/api/jobs/${it.id}/cancel`) }, "Cancel")));
  } else if (ACTIVE.has(st)) {
    parts.push(h("div", { class: "steps", "data-r": "steps" }), bar(), h("div", { class: "progress-line" }, h("span", { "data-r": "l1" }), h("span", { "data-r": "l2" })),
      h("div", { class: "actions" }, h("button", { class: "key mini", onclick: () => api("POST", `/api/jobs/${it.id}/cancel`) }, "Cancel")));
  } else if (st === "done") {
    const r = it.result;
    parts.push(h("div", { class: "result" },
      h("span", {}, "Loudness ", h("b", { text: `${fmt1(r.lufs_in)} to ${fmt1(r.lufs_out)} LUFS` })),
      h("span", {}, "Took ", h("b", { text: fmtTime(r.seconds) })),
      h("span", {}, h("b", { text: r.out_name }), ` (${filesOf(r).map((f) => `${f.fmt.toUpperCase()} ${fmtSize(f.size)}`).join(", ")})`)),
      h("div", { class: "actions" },
        h("button", { class: "key mini primary", onclick: () => openJobCompare(it.id) }, "Compare before and after"),
        filesOf(r).length > 1 ? h("span", { class: "dl-group" }, h("span", { class: "label", text: "Download" }), ...dlLinks(it.id, r)) : dlLinks(it.id, r)[0],
        h("button", { class: "key mini", onclick: () => api("POST", `/api/jobs/${it.id}/reveal`) }, "Show in Finder"),
        retryControls(it, "Reprocess"),
        h("button", { class: "key mini", title: "Choose a part of this file and process only that", onclick: () => openPicker(it.id) }, "Process a part"),
        h("button", { class: "key mini", title: "Cut a clip and run it in all modes", onclick: () => api("POST", `/api/jobs/${it.id}/sample`, { length: prefs.sampleLen }).then(() => toast("ok", "Sample test started", `${prefs.sampleLen} s in all modes`, 3000)) }, "Sample all modes"),
        h("button", { class: "key mini", onclick: () => api("DELETE", `/api/jobs/${it.id}`) }, "Remove")));
  } else if (st === "error" || st === "canceled") {
    const e = it.error || { message: "Failed", hint: "" };
    parts.push(h("div", { class: "errbox" }, h("b", { text: st === "canceled" ? "Canceled" : e.message }), e.hint && st !== "canceled" ? h("span", { text: e.hint }) : null,
      e.code && st !== "canceled" ? h("span", { text: `Code: ${e.code}` }) : null));
    const acts = [];
    if (it.status === "uploading" || it.id.startsWith("up")) acts.push(h("button", { class: "key mini", onclick: () => { uploads.delete(it.id); paint(); } }, "Dismiss"));
    else {
      if (e.retryable !== false) acts.push(retryControls(it, "Retry"));
      acts.push(h("button", { class: "key mini", onclick: () => api("DELETE", `/api/jobs/${it.id}`) }, "Remove"));
    }
    parts.push(h("div", { class: "actions" }, acts));
  }
  el.replaceChildren(...parts);
}
const bar = () => h("div", { class: "bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100 }, h("i", { "data-r": "fill" }));
const fmt1 = (n) => (n == null ? "?" : n.toFixed(1));

function retryControls(it, label) {
  const sel = h("select", { "aria-label": "Mode for this retry" }, Object.entries(MODES).map(([k, m]) => h("option", { value: k, text: m.name, selected: k === (it.settings?.mode || prefs.mode) })));
  const box = h("span", { class: "retry-opts" }, sel,
    h("button", { class: "key mini", onclick: () => api("POST", `/api/jobs/${it.id}/retry`, { ...(it.settings || currentSettings()), mode: sel.value }) }, label));
  enhanceSelect(sel);
  return box;
}

function patchCard(el, it) {
  const q = (r) => el.querySelector(`[data-r="${r}"]`);
  const meta = q("meta"), chip = q("chip");
  const bits = [];
  if (it.duration) bits.push(fmtTime(it.duration));
  if (it.size) bits.push(fmtSize(it.size));
  if (it.settings) bits.push(`${MODE_NAME[it.settings.mode]} mode${it.settings.shorten_pauses ? ", shorter pauses" : ""}`);
  if (meta) meta.textContent = bits.join("  ·  ");
  const st = it.status;
  const label = { uploading: "Uploading", queued: "Queued", ready: "Ready", done: "Done", error: "Failed", canceled: "Canceled" }[st] || it.stage_label || st;
  if (chip) { chip.textContent = label; chip.className = `chip ${st === "done" ? "ok" : st === "error" ? "err" : ACTIVE.has(st) || st === "uploading" ? "run" : ""}`; }
  const fill = q("fill");
  if (st === "uploading") { fill.style.width = `${it.pct * 100}%`; q("l1").textContent = `Uploading ${Math.round(it.pct * 100)}%`; }
  if (ACTIVE.has(st)) {
    const pct = Math.round(it.progress * 100);
    fill.style.width = `${pct}%`; fill.parentElement.setAttribute("aria-valuenow", pct);
    const steps = q("steps");
    if (steps) {
      const idx = it.plan.findIndex((p) => p.key === it.stage);
      steps.replaceChildren(...it.plan.map((p, i) => h("span", { class: `step ${i < idx ? "done" : i === idx ? "active" : ""}`, text: p.label })));
    }
    q("l1").textContent = `${it.stage_label} ${Math.round(it.stage_progress * 100)}%  ·  ${pct}% overall`;
    q("l2").textContent = [it.speed ? `${it.speed.toFixed(1)}x real time` : "", fmtEta(it.eta)].filter(Boolean).join("  ·  ");
  }
}

// ---------- summary ----------
function paintSummary() {
  const arr = [...jobs.values()];
  const box = $("#summary");
  box.hidden = arr.length + uploads.size === 0;
  if (box.hidden) { document.title = "AudioClean"; return; }
  const busy = arr.filter(isBusy), done = arr.filter((j) => j.status === "done"), failed = arr.filter((j) => j.status === "error");
  const live = arr.filter((j) => j.status !== "canceled" && j.status !== "error" && j.status !== "ready");
  const prog = live.length ? live.reduce((s, j) => s + (j.status === "done" ? 1 : j.progress), 0) / live.length : 0;
  $("#sum-fill").style.width = `${(prog * 100).toFixed(0)}%`;
  const total = arr.length;
  $("#sum-title").textContent = busy.length ? `Cleaning ${done.length + 1} of ${done.length + busy.length}` : `${done.length} file${done.length === 1 ? "" : "s"} cleaned`;
  const rem = remaining(arr);
  $("#sum-sub").textContent = [busy.length && rem ? `about ${fmtEta(rem).replace(" left", "")} left` : "", failed.length ? `${failed.length} failed` : "", uploads.size ? `${uploads.size} uploading` : ""].filter(Boolean).join("  ·  ") || (busy.length ? "Starting…" : "All done");
  $("#btn-zip").disabled = !done.length;
  $("#btn-cancel-all").disabled = !busy.length;
  $("#btn-clear").disabled = !arr.some((j) => !isBusy(j));
  const running = arr.find((j) => ACTIVE.has(j.status));
  document.title = running ? `(${Math.round(prog * 100)}%) AudioClean` : "AudioClean";
}
const FACTOR = { fast: 0.04, quality: 0.1, studio: 3 };
function remaining(arr) {
  let s = 0, speed = null;
  for (const j of arr) if (ACTIVE.has(j.status) && j.speed) speed = j.speed;
  for (const j of arr) {
    if (ACTIVE.has(j.status)) s += j.eta || 0;
    else if (j.status === "queued") s += speed ? j.duration / speed : j.duration * FACTOR[j.settings.mode];
  }
  return s;
}
$("#btn-zip").onclick = () => {
  if (![...jobs.values()].some((j) => j.status === "done")) { toast("warn", "Nothing to download yet.", "Finish at least one file first."); return; }
  location.href = "/api/download-all";
};
$("#btn-clear").onclick = () => api("POST", "/api/clear-finished");
$("#btn-cancel-all").onclick = () => { if (confirm("Cancel every file that is waiting or running?")) api("POST", "/api/cancel-all"); };

// ---------- events ----------
function onJobUpdate(j) {
  const prev = jobs.get(j.id);
  if (j.removed) { jobs.delete(j.id); paint(); return; }
  jobs.set(j.id, j);
  if (prev && prev.status !== j.status) {
    if (j.status === "done" && !j.group) toast("ok", `Cleaned: ${j.name}`, `Took ${fmtTime(j.result.seconds)}`, 4000);
    if (j.status === "done" && j.group && [...jobs.values()].filter((x) => x.group === j.group).every((x) => x.status === "done")) toast("ok", j.group_info?.kind === "part" ? "Part ready" : "Sample ready", "Open Compare modes to listen.", 5000);
    if (j.status === "error") toast("err", `Failed: ${j.name}`, j.error?.message || "", 9000);
  }
  paint(j.id); paintSummary();
  const busy = [...jobs.values()].some(isBusy) || uploads.size > 0;
  if (wasBusy && !busy) allDone();
  wasBusy = busy;
}
function allDone() {
  const n = [...jobs.values()].filter((j) => j.status === "done").length;
  if (!n) return;
  chime();
  if (document.hidden && "Notification" in window && Notification.permission === "granted") new Notification("AudioClean", { body: `${n} file${n > 1 ? "s" : ""} cleaned and ready.` });
}
async function loadJobs() {
  try {
    const arr = await (await fetch("/api/jobs")).json();
    jobs.clear(); arr.forEach((j) => jobs.set(j.id, j));
    wasBusy = arr.some(isBusy); paint();
  } catch {}
}
function connect() {
  const es = new EventSource("/api/events");
  es.onopen = () => { banner(""); loadJobs(); };
  es.onmessage = (e) => { try { onJobUpdate(JSON.parse(e.data)); } catch {} };
  es.onerror = () => banner("Connection to the app server was lost. Reconnecting…", true);
}
async function loadHealth() {
  const pill = $("#health");
  try {
    health = await (await fetch("/api/health")).json();
    const issues = [];
    if (!health.ffmpeg) issues.push("ffmpeg is missing (brew install ffmpeg)");
    if (!health.engines.fast) issues.push("the Fast engine is missing");
    pill.className = `pill ${issues.length ? "bad" : "ok"}`;
    pill.textContent = issues.length ? "Setup needed" : `Ready · ${health.disk_free_gb} GB free`;
    if (issues.length) banner(`Setup needed: ${issues.join(", ")}. Run python setup.py.`);
    if (!health.engines.quality) toast("warn", "Quality and Studio modes are not installed.", "Run python setup.py to add them.");
  } catch { pill.className = "pill bad"; pill.textContent = "Offline"; }
  renderModes();
}

// ---------- compare player ----------
// Track 0 is always the original. Other tracks are cleaned results (one for a file, up to three for a sample).
// When pauses are shortened, track 1 has its own timeline. P.segs maps between track 0 and track 1:
// each entry is [out_start, src_start, length] in seconds.
let P = null;
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
let speed = SPEEDS.includes(store.get("speed", 1)) ? store.get("speed", 1) : 1;

function mapTime(segs, t, from) {            // from "out": track 1 time to track 0 time. from "src": the reverse.
  const iO = from === "out" ? 0 : 1, iD = from === "out" ? 1 : 0;
  let lo = 0, hi = segs.length - 1, k = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (segs[mid][iO] <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; }
  const sg = segs[k];
  if (t >= sg[iO] + sg[2]) { const nx = segs[k + 1]; return nx ? nx[iD] : sg[iD] + sg[2]; }   // inside a cut: jump ahead
  return sg[iD] + (t - sg[iO]);
}
function conv(t, from, to) {                  // time on track `from` to the same spot in the speech on track `to`
  if (!P.segs || from === to) return t;
  if (from === 0 && to === 1) return mapTime(P.segs, t, "src");
  if (from === 1 && to === 0) return mapTime(P.segs, t, "out");
  return t;
}
const act = () => P.els[P.active];
const rowTimes = () => { const t = act().currentTime; return P.tracks.map((_, k) => conv(t, P.active, k)); };

function openJobCompare(id) {
  const j = jobs.get(id); if (!j?.result) return;
  const r = j.result, durB = r.out_duration || j.duration;
  openCompareTracks({
    title: j.name,
    sub: `${MODE_NAME[j.settings.mode]} mode  ·  ${fmtTime(j.duration)}${r.shortened ? " to " + fmtTime(durB) : ""}`,
    segs: r.segs && r.segs.length ? r.segs : null,
    specIn: `/api/jobs/${id}/image/in`,
    tracks: [
      { label: "Original", url: `/api/jobs/${id}/audio/original`, peaks: r.peaks_in, lufs: r.lufs_in, dur: j.duration, pauses: r.pauses || [] },
      { label: "Cleaned", url: `/api/jobs/${id}/audio/result`, peaks: r.peaks_out, lufs: r.lufs_out, dur: durB, pauses: r.pauses || [], specOut: `/api/jobs/${id}/image/out` },
    ],
    stats: [
      ["Loudness before", `${fmt1(r.lufs_in)} LUFS`], ["Loudness after", `${fmt1(r.lufs_out)} LUFS`],
      ["Length", r.shortened ? `${fmtTime(j.duration)} to ${fmtTime(durB)} (${fmtTime(j.duration - durB)} shorter)` : fmtTime(j.duration)],
      ["Pauses found", `${(r.pauses || []).length}`],
      ["Processing time", `${fmtTime(r.seconds)} (${(j.duration / r.seconds).toFixed(1)}x real time)`], ["Output", filesOf(r).map((f) => `${f.fmt.toUpperCase()} ${fmtSize(f.size)}`).join(", ")],
    ],
  });
}
function openGroupCompare(gid) {
  const g = groupsOf().find((x) => x.gid === gid);
  const done = g ? g.jobs.filter((j) => j.status === "done" && j.result) : [];
  if (!done.length) return;
  const first = done[0], info = g.info;
  openCompareTracks({
    title: info.name,
    sub: `${info.kind === "part" ? "Part" : "Sample"}  ·  ${fmtTime(info.length)} from ${fmtTime(info.start)}  ·  compare ${new Set(done.map((j) => j.run || 1)).size > 1 ? "runs" : "modes"}`,
    loop: true,
    segs: null,
    specIn: `/api/jobs/${first.id}/image/in`,
    tracks: [
      { label: "Original", url: `/api/jobs/${first.id}/audio/original`, peaks: first.result.peaks_in, lufs: first.result.lufs_in, dur: first.duration, pauses: [] },
      ...done.map((j) => ({ label: MODE_NAME[j.settings.mode] + (new Set(done.map((x) => x.run || 1)).size > 1 ? ` r${j.run || 1} ${tagOf(j)}` : ""), url: `/api/jobs/${j.id}/audio/result`, peaks: j.result.peaks_out, lufs: j.result.lufs_out, dur: j.duration, pauses: j.result.pauses || [], specOut: `/api/jobs/${j.id}/image/out` })),
    ],
    stats: done.map((j) => [`${MODE_NAME[j.settings.mode]}${new Set(done.map((x) => x.run || 1)).size > 1 ? ` run ${j.run || 1}, ${tagOf(j)}` : " mode"}`, `took ${fmtTime(j.result.seconds)} (${(j.duration / j.result.seconds).toFixed(1)}x), ${fmt1(j.result.lufs_out)} LUFS`]),
  });
}

function openCompareTracks(cfg) {
  closeCompare();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const lim = ctx.createDynamicsCompressor(); lim.connect(ctx.destination);
  const els = [], gains = [];
  for (const tr of cfg.tracks) {
    const a = new Audio(tr.url); a.preload = "auto"; a.crossOrigin = "anonymous";
    const g = ctx.createGain(); ctx.createMediaElementSource(a).connect(g); g.connect(lim);
    a.onerror = () => toast("err", "The audio file could not be loaded.", "It may have been moved or removed.");
    a.addEventListener("ended", () => { if ($("#loop").checked && P && a === act()) { a.currentTime = P.loop ? P.loop.a : 0; a.play().catch(() => {}); tick(); } paintPlay(); });
    els.push(a); gains.push(g);
  }
  P = { ctx, els, gains, tracks: cfg.tracks, active: 1, raf: 0, segs: cfg.segs, loop: null };
  $("#loop").checked = !!cfg.loop;
  applySpeed();
  $("#m-title").textContent = cfg.title;
  $("#m-sub").textContent = cfg.sub;
  $("#spec-a").src = cfg.specIn;
  $("#m-stats").replaceChildren(...cfg.stats.map(([k, v]) => h("div", { class: "stat" }, h("small", { text: k }), h("b", { text: v }))));
  $("#modal").hidden = false;
  document.body.style.overflow = "hidden";
  paintAB(); applyAB(); paintSpeed(); paintPlay(); paintSpec();
  requestAnimationFrame(() => { sizeWave(); drawWave(); });
}
function closeCompare() {
  if (!P) return;
  cancelAnimationFrame(P.raf);
  for (const a of P.els) { a.pause(); a.removeAttribute("src"); }
  P.ctx.close().catch(() => {});
  P = null; $("#modal").hidden = true; document.body.style.overflow = "";
}
function paintAB() {
  $("#ab").replaceChildren(...P.tracks.map((tr, i) => h("button", { class: "key", "aria-pressed": String(i === P.active), onclick: () => switchTo(i) }, `${i + 1} · ${tr.label}`)));
}
function paintSpec() {
  const tr = P.tracks[Math.max(P.active, 1)];
  $("#spec-b").src = tr.specOut || "";
  $("#cap-b").textContent = `${tr.label.toUpperCase()} · only speech stays`;
}
function applySpeed() {
  if (!P) return;
  for (const a of P.els) { a.playbackRate = speed; a.preservesPitch = true; a.mozPreservesPitch = true; a.webkitPreservesPitch = true; }
}
function setSpeed(v) { speed = v; store.set("speed", v); applySpeed(); paintSpeed(); }
function paintSpeed() { $("#speed").replaceChildren(...SPEEDS.map((v) => h("button", { class: "key", role: "radio", "aria-checked": String(v === speed), onclick: () => setSpeed(v) }, `${v}x`))); }
function applyAB() {
  if (!P) return;
  const target = P.tracks[1].lufs, lm = $("#levelmatch").checked && target != null;
  const t = P.ctx.currentTime;
  P.tracks.forEach((tr, k) => {
    const boost = lm && tr.lufs != null ? Math.min(10 ** ((target - tr.lufs) / 20), 8) : 1;
    P.gains[k].gain.setTargetAtTime(k === P.active ? boost : 0, t, 0.01);
  });
  $("#m-which").textContent = P.active === 0 ? "BEFORE · ORIGINAL" : `AFTER · ${P.tracks[P.active].label.toUpperCase()}`;
  [...$("#ab").children].forEach((b, i) => b.setAttribute("aria-pressed", String(i === P.active)));
  drawWave();
}
function switchTo(idx) {                      // only the chosen track plays. It starts at the same spot in the speech.
  if (!P || P.active === idx || idx >= P.tracks.length) return;
  const t = act().currentTime, playing = !act().paused;
  act().pause();
  const from = P.active;
  P.active = idx;
  act().currentTime = conv(t, from, idx);
  if (playing) { act().play().catch(() => {}); tick(); }
  applyAB(); paintPlay(); paintSpec();
}
function paintPlay() { if (P) $("#m-play-t").textContent = act().paused ? "Play" : "Pause"; }
async function togglePlay() {
  if (!P) return;
  await P.ctx.resume();
  const el = act();
  if (el.paused) { try { await el.play(); } catch (e) { toast("err", "Playback failed.", String(e.message || e)); } tick(); }
  else el.pause();
  paintPlay();
}
function seekActive(t) { if (!P) return; act().currentTime = Math.min(Math.max(0, t), P.tracks[P.active].dur - 0.05); drawWave(); }
function skipPause() {                        // while playing: jump over pauses on any track that keeps the original timeline
  if (!$("#skip").checked || (P.active === 1 && P.segs)) return;
  const ps = P.tracks[Math.max(P.active, 1)].pauses || [], el = act(), t = el.currentTime;
  let lo = 0, hi = ps.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ps[mid][1] < t) lo = mid + 1; else hi = mid - 1; }
  const p = ps[lo];
  if (p && t > p[0] + 0.25 && t < p[1] - 0.2) el.currentTime = p[1] - 0.2;
}
function loopBack() {                         // inside a loop section: jump back to its start when the end passes
  if (!P.loop || !$("#loop").checked || P.segs) return;
  const el = act();
  if (el.currentTime >= P.loop.b - 0.02 || el.currentTime < P.loop.a - 0.3) el.currentTime = P.loop.a;
}
function tick() {
  if (!P) return;
  cancelAnimationFrame(P.raf);
  loopBack(); skipPause(); drawWave();
  if (!act().paused) P.raf = requestAnimationFrame(tick); else paintPlay();
}

const wave = $("#wave");
const waveH = () => Math.max(170, 66 * (P ? P.tracks.length : 2));
function sizeWave() { const dpr = devicePixelRatio || 1; wave.style.height = `${waveH()}px`; wave.width = wave.clientWidth * dpr; wave.height = waveH() * dpr; }
function drawWave() {
  if (!P) return;
  const ctx = wave.getContext("2d"), W = wave.width, H = wave.height, dpr = devicePixelRatio || 1, N = P.tracks.length, rh = H / N;
  const css = getComputedStyle(document.documentElement);
  const cA = css.getPropertyValue("--lcd-ink2").trim(), cB = css.getPropertyValue("--lcd-ink").trim(), line = css.getPropertyValue("--lcd-line").trim(), red = css.getPropertyValue("--lcd-red").trim();
  ctx.clearRect(0, 0, W, H);
  const ts = rowTimes();
  P.tracks.forEach((tr, i) => {
    const pk = tr.peaks, col = i === 0 ? cA : cB, mid = rh * (i + 0.5), amp = rh * 0.36, max = Math.max(...pk, 0.001), n = pk.length, bw = W / n, x0 = (ts[i] / tr.dur) * W;
    for (let k = 0; k < n; k++) {
      const x = k * bw, v = (pk[k] / max) * amp;
      ctx.globalAlpha = x < x0 ? 1 : 0.5; ctx.fillStyle = col;
      ctx.fillRect(x, mid - Math.max(v, 1 * dpr), Math.max(bw - 1 * dpr, 1), Math.max(v * 2, 2 * dpr));
    }
    if (P.loop && !P.segs) { const la = (P.loop.a / tr.dur) * W, lb = (P.loop.b / tr.dur) * W; ctx.globalAlpha = 0.2; ctx.fillStyle = red; ctx.fillRect(la, rh * i, lb - la, rh); ctx.globalAlpha = 1; ctx.fillRect(la, rh * i, 2 * dpr, rh); ctx.fillRect(lb - 2 * dpr, rh * i, 2 * dpr, rh); }
    ctx.globalAlpha = 1; ctx.fillStyle = red; ctx.fillRect(x0 - 1, rh * i, 2 * dpr, rh);
    ctx.fillStyle = col; ctx.font = `${15 * dpr}px VT323, monospace`;
    ctx.fillText(`${i === P.active ? "> " : ""}${tr.label.toUpperCase()}`, 8 * dpr, rh * i + 15 * dpr);
    if (i) { ctx.fillStyle = line; ctx.fillRect(0, rh * i, W, 1); }
  });
  $("#m-time").textContent = `${fmtTime(act().currentTime)} / ${fmtTime(P.tracks[P.active].dur)}`;
}
function initModal() {
  $("#m-close").onclick = closeCompare;
  $("#modal").addEventListener("mousedown", (e) => { if (e.target.id === "modal") closeCompare(); });
  $("#m-play").onclick = togglePlay;
  $("#levelmatch").onchange = applyAB;
  // Click seeks. Drag chooses a section to loop (not when pauses are shortened, because the timelines differ).
  let wd = null;
  const wpos = (e) => { const b = wave.getBoundingClientRect(), x = Math.min(Math.max((e.clientX - b.left) / b.width, 0), 1); return { x, px: e.clientX, row: Math.min(P.tracks.length - 1, Math.floor(((e.clientY - b.top) / b.height) * P.tracks.length)) }; };
  wave.addEventListener("pointerdown", (e) => { if (!P) return; wave.setPointerCapture(e.pointerId); wd = { ...wpos(e), moved: false }; });
  wave.addEventListener("pointermove", (e) => {
    if (!P || !wd) return;
    const c = wpos(e);
    if (Math.abs(c.px - wd.px) > 6) wd.moved = true;
    if (wd.moved && !P.segs) { const d = P.tracks[0].dur, a = Math.min(wd.x, c.x) * d, b = Math.max(wd.x, c.x) * d; P.loop = b - a > 0.3 ? { a, b } : null; $("#loop").checked = !!P.loop || $("#loop").checked; drawWave(); }
  });
  wave.addEventListener("pointerup", (e) => {
    if (!P || !wd) return;
    if (!wd.moved) seekActive(conv(wd.x * P.tracks[wd.row].dur, wd.row, P.active));
    else if (P.loop) { seekActive(P.loop.a); }
    wd = null;
  });
  window.addEventListener("resize", () => { if (P) { sizeWave(); drawWave(); } });
  window.addEventListener("keydown", (e) => {
    if (!P || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== "checkbox") return;
    const k = e.key.toLowerCase();
    if (e.key === "Escape") closeCompare();
    else if (e.key === " ") { e.preventDefault(); togglePlay(); }
    else if (k === "b") switchTo((P.active + 1) % P.tracks.length);
    else if (/^[1-9]$/.test(e.key)) switchTo(Number(e.key) - 1);
    else if (k === "s") { $("#skip").checked = !$("#skip").checked; }
    else if (k === "l") { $("#loop").checked = !$("#loop").checked; }
    else if (k === "c") { P.loop = null; drawWave(); }
    else if (e.key === "ArrowRight") seekActive(act().currentTime + 5);
    else if (e.key === "ArrowLeft") seekActive(act().currentTime - 5);
    else if (e.key === "]") setSpeed(SPEEDS[Math.min(SPEEDS.indexOf(speed) + 1, SPEEDS.length - 1)]);
    else if (e.key === "[") setSpeed(SPEEDS[Math.max(SPEEDS.indexOf(speed) - 1, 0)]);
  });
}

// ---------- boot ----------
bindSettings(); initDrop(); initModal(); renderModes();
loadHealth(); loadJobs().then(connect);
