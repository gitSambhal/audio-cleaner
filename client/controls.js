// Shared controls: themed dropdown, collapsible settings sections, presets and the settings summary bar.
// Used by the web app and the browser version.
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
const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };

// ---------- dropdown ----------
// A native <select> stays in the page (hidden), so .value and change events still work. The user sees the themed list.
let openDD = null;
const closeDD = (focus) => { if (!openDD) return; const { list, btn } = openDD; list.hidden = true; btn.setAttribute("aria-expanded", "false"); if (focus) btn.focus(); openDD = null; };
document.addEventListener("mousedown", (e) => { if (openDD && !openDD.wrap.contains(e.target)) closeDD(false); });
window.addEventListener("resize", () => closeDD(false));

export function enhanceSelect(sel) {
  if (sel.dataset.dd) return sel._ddPaint;
  sel.dataset.dd = "1"; sel.hidden = true;
  const label = sel.getAttribute("aria-label") || sel.closest("label")?.textContent.trim() || "Choose";
  const btn = h("button", { class: "key mini dd-btn", type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": label });
  const list = h("ul", { class: "dd-list", role: "listbox", tabindex: "-1", hidden: true, "aria-label": label });
  const wrap = h("span", { class: "dd" + (sel.dataset.wide ? " wide" : "") }, btn, list);
  sel.insertAdjacentElement("afterend", wrap);
  const opts = () => [...list.children];
  const paint = () => {
    const cur = sel.options[sel.selectedIndex];
    btn.replaceChildren(h("span", { text: cur ? cur.textContent : "" }), h("i", { class: "dd-caret" }));
    list.replaceChildren(...[...sel.options].map((o, i) => h("li", { class: "dd-opt", role: "option", "data-i": i, tabindex: "-1", "aria-selected": String(i === sel.selectedIndex), text: o.textContent })));
  };
  const open = () => {
    closeDD(false); paint(); list.hidden = false; btn.setAttribute("aria-expanded", "true"); openDD = { wrap, list, btn };
    list.classList.remove("up");
    const r = list.getBoundingClientRect(), b = btn.getBoundingClientRect();
    if (r.bottom > innerHeight - 8 && b.top > r.height + 16) list.classList.add("up");
    (opts()[sel.selectedIndex] || opts()[0])?.focus();
  };
  const choose = (i) => { sel.selectedIndex = i; sel.dispatchEvent(new Event("change", { bubbles: true })); paint(); closeDD(true); };
  btn.onclick = () => (list.hidden ? open() : closeDD(true));
  btn.onkeydown = (e) => { if (["ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); open(); } };
  list.onclick = (e) => { const o = e.target.closest(".dd-opt"); if (o) choose(+o.dataset.i); };
  list.onkeydown = (e) => {
    const os = opts(), i = os.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDD(true); }
    else if (e.key === "ArrowDown") { e.preventDefault(); os[Math.min(i + 1, os.length - 1)].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); os[Math.max(i - 1, 0)].focus(); }
    else if (e.key === "Home") { e.preventDefault(); os[0].focus(); }
    else if (e.key === "End") { e.preventDefault(); os[os.length - 1].focus(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (i >= 0) choose(i); }
    else if (e.key === "Tab") closeDD(false);
    else if (e.key.length === 1) { const k = e.key.toLowerCase(), n = os.find((o, j) => j > i && o.textContent.toLowerCase().startsWith(k)) || os.find((o) => o.textContent.toLowerCase().startsWith(k)); n?.focus(); }
  };
  sel.addEventListener("change", paint);
  sel._ddPaint = paint; paint();
  return paint;
}
export const enhanceSelects = (root = document) => root.querySelectorAll("select:not([data-dd])").forEach(enhanceSelect);

// ---------- output formats ----------
export const FORMATS = [
  ["mp3", "MP3", "Small files. Plays everywhere."],
  ["m4a", "M4A", "AAC. Good for Apple devices."],
  ["flac", "FLAC", "Lossless. About half the size of WAV."],
  ["wav", "WAV", "Lossless. The largest files."],
  ["opus", "Opus", "Very small. Good for speech."],
];
// get() returns the chosen ids in click order. set(ids) saves them. The first one is the main format.
export function initFormats(box, { allowed, get, set }) {
  const list = FORMATS.filter(([id]) => allowed.includes(id));
  const hint = box.parentElement.querySelector("small");
  const paint = () => {
    const on = get();
    box.replaceChildren(...list.map(([id, label, note]) => h("button", { class: "key mini fmt", type: "button", role: "checkbox", "aria-checked": String(on.includes(id)), "data-f": id, title: note }, label)));
    if (hint) hint.textContent = on.length > 1 ? `Each file is saved as ${on.map((i) => list.find(([x]) => x === i)[1]).join(", ")}. The player uses ${list.find(([x]) => x === on[0])[1]}.` : list.find(([id]) => id === on[0])?.[2] + " Tick more to save several formats.";
  };
  box.onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const id = b.dataset.f, on = get();
    set(on.includes(id) ? (on.length > 1 ? on.filter((x) => x !== id) : on) : [...on, id]);
    paint();
  };
  paint();
  return paint;
}

// ---------- collapsible sections ----------
// <details class="sec" data-sec="name"> with <span data-sum="name"> inside the summary. The open state is saved.
export function initSections() {
  const st = read("lc.sections", {});
  document.querySelectorAll("details.sec").forEach((d) => {
    const k = d.dataset.sec;
    if (k in st) d.open = !!st[k];
    d.addEventListener("toggle", () => { st[k] = d.open; write("lc.sections", st); });
  });
}
export const setSummary = (key, text) => { const el = document.querySelector(`[data-sum="${key}"]`); if (el) el.textContent = text; };
export function flashSettings() {                // used by the Edit key in the summary bar
  const box = document.querySelector(".settings"); if (!box) return;
  document.querySelectorAll("details.sec").forEach((d) => { d.open = true; });
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  box.classList.remove("flash"); void box.offsetWidth; box.classList.add("flash");
  setTimeout(() => box.querySelector("button, input")?.focus({ preventScroll: true }), 350);
}

// ---------- settings summary bar ----------
export function renderPlan(el, items) {
  el.querySelector(".plan-chips").replaceChildren(...items.map((t) => h("span", { class: "chip", text: t })));
}

// ---------- presets ----------
// opt: { box, fields, defaults, builtin: [{id,name,values}], get(), apply(values) }
export function initPresets(opt) {
  const same = (a, b) => opt.fields.every((f) => a[f] === b[f]);
  const user = () => read("lc.presets", {});
  const all = () => [...opt.builtin.map((p) => ({ key: "b:" + p.id, name: p.name, values: p.values })), ...Object.entries(user()).map(([n, v]) => ({ key: "u:" + n, name: n + " (saved)", values: v, user: n }))];
  const sel = h("select", { "aria-label": "Preset", "data-wide": "1" });
  const nameIn = h("input", { class: "pp-time pre-name", type: "text", maxlength: "30", placeholder: "Preset name", "aria-label": "Preset name" });
  const form = h("form", { class: "pre-save", hidden: true, onsubmit: (e) => { e.preventDefault(); save(); } }, nameIn, h("button", { class: "key mini primary", type: "submit" }, "Save"), h("button", { class: "key mini", type: "button", onclick: () => { form.hidden = true; } }, "Cancel"));
  const saveBtn = h("button", { class: "key mini", type: "button", onclick: () => { form.hidden = !form.hidden; if (!form.hidden) nameIn.focus(); } }, "Save as preset");
  const delBtn = h("button", { class: "key mini danger", type: "button", onclick: () => { const k = sel.value; if (!k.startsWith("u:")) return; const u = user(); delete u[k.slice(2)]; write("lc.presets", u); refresh(); } }, "Delete");
  const resetBtn = h("button", { class: "key mini", type: "button", title: "Restore the default settings", onclick: () => { opt.apply({ ...opt.defaults }); refresh(); } }, "Reset");
  opt.box.replaceChildren(h("div", { class: "pre-row" }, h("span", { class: "label", text: "Preset" }), sel), h("div", { class: "pre-actions" }, saveBtn, delBtn, resetBtn), form);
  sel.onchange = () => { const p = all().find((x) => x.key === sel.value); if (p) opt.apply({ ...p.values }); refresh(); };
  function save() {
    const name = nameIn.value.trim().replace(/[<>]/g, "");
    if (!name) { nameIn.focus(); return; }
    const u = user(); u[name] = Object.fromEntries(opt.fields.map((f) => [f, opt.get()[f]])); write("lc.presets", u);
    nameIn.value = ""; form.hidden = true; refresh();
  }
  function refresh() {
    const cur = opt.get(), list = all(), hit = list.find((p) => same(cur, { ...opt.defaults, ...p.values }));
    sel.replaceChildren(...list.map((p) => h("option", { value: p.key, text: p.name })), h("option", { value: "custom", text: "Custom" }));
    sel.value = hit ? hit.key : "custom";
    sel._ddPaint?.();
    delBtn.disabled = !(hit && hit.user);
  }
  enhanceSelect(sel);
  refresh();
  return { refresh };
}
