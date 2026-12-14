// Part picker: shows a waveform of a file, lets you drag a range, and previews it in a loop.
// Shared by the web app and the browser version. The app gives it the audio URL and a peaks function.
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
export const fmtPos = (t) => {
  t = Math.max(0, t);
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = (t % 60).toFixed(1).padStart(4, "0");
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
};
export const parsePos = (str) => {
  const p = String(str).trim().replace(",", ".").split(":");
  if (!p.length || p.length > 3 || p.some((x) => x === "" || isNaN(Number(x)))) return null;
  return p.reduce((a, v) => a * 60 + Number(v), 0);
};
const MIN_LEN = 1;

/**
 * openPartPicker({ title, sub, duration, audio, peaks(start,end,n) -> Promise<number[]>, initial, extra, confirmLabel, estimate(len), secondary, onConfirm({start,end}) })
 * Returns { close }.
 */
export function openPartPicker(opt) {
  const dur = opt.duration;
  let sel = opt.initial ? { s: opt.initial.start, e: opt.initial.end } : { s: Math.max(0, dur / 2 - 30), e: Math.min(dur, dur / 2 + 30) };
  let v0 = 0, v1 = dur, pk = [], pkTok = 0, head = sel.s, raf = 0, drag = null, loop = true;
  const audio = new Audio(opt.audio); audio.preload = "metadata";

  // ---- DOM
  const cv = h("canvas", { id: "pp-wave", height: 170, "aria-label": "Waveform. Drag to choose the part." });
  const inS = h("input", { class: "pp-time", type: "text", inputmode: "decimal", "aria-label": "Start time" });
  const inE = h("input", { class: "pp-time", type: "text", inputmode: "decimal", "aria-label": "End time" });
  const lenOut = h("b", { class: "pp-len" });
  const playBtn = h("button", { class: "key go", "aria-label": "Play the part" }, h("span", { text: "Play part" }), " ", h("kbd", { text: "Space" }));
  const loopBox = h("input", { type: "checkbox", checked: true });
  const est = h("span", { class: "pp-est" });
  const okBtn = h("button", { class: "key primary" }, opt.confirmLabel || "Process part");
  const timeLab = h("span", { id: "pp-time", text: "0:00.0" });
  const mk = (label, fn, title) => h("button", { class: "key mini", title, onclick: fn }, label);
  const root = h("div", { class: "modal pp", role: "presentation" },
    h("div", { class: "sheet device", role: "dialog", "aria-modal": "true", "aria-label": "Choose a part" },
      h("header", { class: "sheet-head" },
        h("div", {}, h("h3", { text: opt.title }), h("p", { text: opt.sub || "" })),
        h("button", { class: "key mini", onclick: () => close(), "aria-label": "Close" }, "Close ", h("kbd", { text: "Esc" }))),
      h("div", { class: "lcd screen" }, h("div", { class: "lcd-bar" }, h("span", { text: "PICK A PART" }), timeLab), cv),
      h("div", { class: "pp-row" },
        h("label", { class: "pp-field" }, h("small", { text: "START" }), inS),
        h("label", { class: "pp-field" }, h("small", { text: "END" }), inE),
        h("div", { class: "pp-field" }, h("small", { text: "LENGTH" }), lenOut),
        h("div", { class: "pp-quick" },
          mk("30 s", () => setLen(30)), mk("1 min", () => setLen(60)), mk("2 min", () => setLen(120)), mk("5 min", () => setLen(300)),
          mk("Middle", () => { const l = sel.e - sel.s; setSel(dur / 2 - l / 2, dur / 2 + l / 2); }, "Center the part in the file"))),
      h("div", { class: "pp-row" },
        playBtn, h("label", { class: "check" }, loopBox, " Loop the part"),
        h("span", { class: "pp-gap" }),
        mk("Zoom in", () => zoom(0.5)), mk("Zoom out", () => zoom(2)), mk("Zoom to part", zoomSel), mk("Show all", () => setView(0, dur))),
      opt.extra || null,
      h("div", { class: "pp-row pp-foot" }, est, h("span", { class: "pp-gap" }), opt.secondary ? h("button", { class: "key", onclick: () => { close(); opt.secondary.onClick(); } }, opt.secondary.label) : null, okBtn),
      h("p", { class: "hint", text: "Drag on the waveform to choose a part. Drag the edges to trim it. Drag inside it to move it. Click to set the play position. Scroll to zoom." })));
  document.body.append(root); document.body.style.overflow = "hidden";

  // ---- time <-> pixel
  const W = () => cv.width, dpr = () => devicePixelRatio || 1;
  const tx = (t) => ((t - v0) / (v1 - v0)) * W();
  const xt = (x) => v0 + (x / W()) * (v1 - v0);
  const clampT = (t) => Math.min(Math.max(t, 0), dur);

  function setSel(s, e) {
    const len = Math.max(e - s, MIN_LEN);
    s = Math.min(Math.max(s, 0), Math.max(dur - len, 0)); e = Math.min(s + len, dur);
    sel = { s, e }; syncFields(); draw();
  }
  function setLen(l) { setSel(sel.s, Math.min(sel.s + l, dur)); if (sel.e - sel.s < l) setSel(dur - l, dur); }
  function syncFields() {
    inS.value = fmtPos(sel.s); inE.value = fmtPos(sel.e);
    const l = sel.e - sel.s; lenOut.textContent = fmtPos(l);
    est.textContent = opt.estimate ? opt.estimate(l) : "";
    okBtn.disabled = l < MIN_LEN - 1e-6;
  }
  const commit = (inp, which) => () => {
    const t = parsePos(inp.value);
    if (t == null) { syncFields(); return; }
    which === "s" ? setSel(Math.min(clampT(t), sel.e - MIN_LEN), sel.e) : setSel(sel.s, Math.max(clampT(t), sel.s + MIN_LEN));
  };
  for (const [inp, w] of [[inS, "s"], [inE, "e"]]) { inp.onchange = commit(inp, w); inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") commit(inp, w)(); }; }

  // ---- view and peaks
  async function loadPeaks() {
    const tok = ++pkTok, a = v0, b = v1;
    try { const r = await opt.peaks(a, b, Math.min(1500, Math.max(300, cv.clientWidth))); if (tok === pkTok) { pk = r; draw(); } } catch { /* keep old peaks */ }
  }
  function setView(a, b) {
    const minSpan = Math.min(5, dur);
    if (b - a < minSpan) { const c = (a + b) / 2; a = c - minSpan / 2; b = c + minSpan / 2; }
    v0 = Math.max(0, a); v1 = Math.min(dur, b);
    if (v1 - v0 < minSpan) { v0 = Math.max(0, v1 - minSpan); }
    draw(); loadPeaks();
  }
  function zoom(f, around) {
    const c = around ?? (v0 + v1) / 2, span = (v1 - v0) * f;
    const ratio = (c - v0) / (v1 - v0);
    setView(c - span * ratio, c + span * (1 - ratio));
  }
  function zoomSel() { const pad = (sel.e - sel.s) * 0.15; setView(sel.s - pad, sel.e + pad); }

  // ---- drawing
  function draw() {
    const w = cv.clientWidth, d = dpr();
    if (cv.width !== Math.round(w * d)) { cv.width = Math.round(w * d); cv.height = Math.round(170 * d); }
    const ctx = cv.getContext("2d"), Wd = cv.width, H = cv.height;
    const css = getComputedStyle(document.documentElement);
    const ink = css.getPropertyValue("--lcd-ink").trim() || "#222", ink2 = css.getPropertyValue("--lcd-ink2").trim() || ink, red = css.getPropertyValue("--lcd-red").trim() || "#c00";
    const accent = css.getPropertyValue("--orange2").trim() || "#f90";
    ctx.clearRect(0, 0, Wd, H);
    const n = pk.length || 1, max = Math.max(...pk, 0.001), mid = H / 2 + 8 * d, amp = H * 0.36, bw = Wd / n;
    const xs = tx(sel.s), xe = tx(sel.e);
    for (let k = 0; k < pk.length; k++) {
      const x = k * bw, v = (pk[k] / max) * amp, inside = x + bw >= xs && x <= xe;
      ctx.globalAlpha = inside ? 1 : 0.38; ctx.fillStyle = inside ? ink : ink2;
      ctx.fillRect(x, mid - Math.max(v, d), Math.max(bw - d * 0.6, 1), Math.max(v * 2, 2 * d));
    }
    ctx.globalAlpha = 0.16; ctx.fillStyle = accent; ctx.fillRect(Math.max(xs, 0), 0, Math.min(xe, Wd) - Math.max(xs, 0), H);
    ctx.globalAlpha = 1; ctx.fillStyle = accent;
    for (const x of [xs, xe]) { if (x >= -4 && x <= Wd + 4) { ctx.fillRect(x - 1.5 * d, 0, 3 * d, H); ctx.fillRect(x - 6 * d, H / 2 - 14 * d, 12 * d, 28 * d); } }
    // time marks
    const span = v1 - v0, steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600], step = steps.find((s) => span / s <= 9) || 3600;
    ctx.fillStyle = ink2; ctx.font = `${13 * d}px VT323, monospace`;
    for (let t = Math.ceil(v0 / step) * step; t <= v1; t += step) { const x = tx(t); ctx.fillRect(x, 0, d, 8 * d); ctx.fillText(fmtPos(t).replace(/\.0$/, ""), x + 4 * d, 20 * d); }
    // play position
    if (head >= v0 && head <= v1) { ctx.fillStyle = red; ctx.fillRect(tx(head) - d, 0, 2 * d, H); }
    timeLab.textContent = `${fmtPos(head)} / ${fmtPos(dur)}`;
  }

  // ---- pointer
  const px = (e) => (e.clientX - cv.getBoundingClientRect().left) * dpr();
  const hit = (x) => (Math.abs(x - tx(sel.s)) < 10 * dpr() ? "s" : Math.abs(x - tx(sel.e)) < 10 * dpr() ? "e" : x > tx(sel.s) && x < tx(sel.e) ? "move" : null);
  cv.addEventListener("pointermove", (e) => {
    if (!drag) { const k = hit(px(e)); cv.style.cursor = k === "s" || k === "e" ? "ew-resize" : k === "move" ? "grab" : "crosshair"; return; }
    const t = clampT(xt(px(e)));
    if (Math.abs(px(e) - drag.x0) > 4 * dpr()) drag.moved = true;
    if (!drag.moved) return;
    if (drag.kind === "s") setSel(Math.min(t, sel.e - MIN_LEN), sel.e);
    else if (drag.kind === "e") setSel(sel.s, Math.max(t, sel.s + MIN_LEN));
    else if (drag.kind === "move") { const l = drag.e0 - drag.s0, s = Math.min(Math.max(drag.s0 + (t - drag.t0), 0), dur - l); sel = { s, e: s + l }; syncFields(); draw(); }
    else { const a = Math.min(drag.t0, t), b = Math.max(drag.t0, t); sel = { s: a, e: Math.max(b, a + MIN_LEN) }; if (sel.e > dur) { sel.e = dur; sel.s = Math.max(0, dur - MIN_LEN); } syncFields(); draw(); }
  });
  cv.addEventListener("pointerdown", (e) => {
    cv.setPointerCapture(e.pointerId);
    const x = px(e), t = clampT(xt(x)), k = hit(x);
    drag = { kind: k || "new", x0: x, t0: t, s0: sel.s, e0: sel.e, moved: false, prev: { ...sel } };
  });
  cv.addEventListener("pointerup", (e) => {
    if (!drag) return;
    if (!drag.moved) { sel = drag.prev; head = clampT(xt(px(e))); audio.currentTime = head; syncFields(); draw(); }
    drag = null;
  });
  cv.addEventListener("wheel", (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 0.8 : 1.25, xt(px(e))); }, { passive: false });

  // ---- preview
  function paintPlay() { playBtn.firstChild.textContent = audio.paused ? "Play part" : "Pause"; }
  function tick() {
    head = audio.currentTime;
    if (!audio.paused && head >= sel.e - 0.02) { if (loop) audio.currentTime = sel.s; else { audio.pause(); audio.currentTime = sel.s; } }
    if (!audio.paused && head < sel.s - 0.05) audio.currentTime = sel.s;
    draw(); paintPlay();
    if (!audio.paused) raf = requestAnimationFrame(tick);
  }
  async function toggle() {
    if (audio.paused) {
      if (audio.currentTime < sel.s || audio.currentTime >= sel.e - 0.05) audio.currentTime = sel.s;
      try { await audio.play(); } catch { est.textContent = "Playback failed. The audio may not be ready."; }
      cancelAnimationFrame(raf); tick();
    } else { audio.pause(); paintPlay(); }
  }
  playBtn.onclick = toggle;
  loopBox.onchange = () => { loop = loopBox.checked; };
  audio.addEventListener("ended", () => { if (loop) { audio.currentTime = sel.s; audio.play().catch(() => {}); } paintPlay(); });

  // ---- open, close
  function key(e) {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === " " && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); toggle(); }
  }
  let closed = false;
  function close() {
    if (closed) return; closed = true;
    cancelAnimationFrame(raf); audio.pause(); audio.removeAttribute("src"); audio.load();
    window.removeEventListener("keydown", key, true); window.removeEventListener("resize", draw);
    root.remove(); document.body.style.overflow = "";
    if (opt.onClose) opt.onClose();
  }
  okBtn.onclick = () => { const r = { start: sel.s, end: sel.e }; close(); opt.onConfirm(r); };
  root.addEventListener("mousedown", (e) => { if (e.target === root) close(); });
  window.addEventListener("keydown", key, true); window.addEventListener("resize", draw);
  syncFields(); paintPlay();
  requestAnimationFrame(() => { draw(); loadPeaks(); });
  return { close, refresh: syncFields };
}
