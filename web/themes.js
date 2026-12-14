// Theme list, layout options and the menu. Shared by the web app and the browser version.
export const THEMES = [
  { id: "auto", name: "Auto", note: "Follow the system" },
  { id: "light", name: "Studio light", note: "Warm gray, orange keys", sw: ["#d8d5ce", "#ff9d34", "#f3d28b"] },
  { id: "dark", name: "Studio dark", note: "Charcoal, orange keys", sw: ["#1c1b19", "#ff9d34", "#d9a950"] },
  { id: "midnight", name: "Midnight blue", note: "Flat glass, cyan glow", sw: ["#0a111f", "#2bb8f5", "#0d2b3f"] },
  { id: "terminal", name: "Amber terminal", note: "Black screen, mono text", sw: ["#050403", "#ffb000", "#120d03"] },
  { id: "forest", name: "Forest green", note: "Soft pills, mint accent", sw: ["#0c1812", "#3fdc86", "#17321f"] },
  { id: "paper", name: "Paper cream", note: "Ink lines, serif titles", sw: ["#f3ead4", "#d63a21", "#fff3cd"] },
  { id: "synthwave", name: "Synthwave", note: "Neon pink, grid horizon", sw: ["#2b0f55", "#ff2bd6", "#4df3ff"] },
  { id: "brutalist", name: "Brutalist", note: "Thick black lines, yellow", sw: ["#f0f0e8", "#000000", "#ffe600"] },
  { id: "aurora", name: "Aurora glass", note: "Frosted glass, moving color", sw: ["#070b1c", "#7cf7d4", "#8d9bff"] },
  { id: "retro", name: "Retro 95", note: "Gray bevels, teal desktop", sw: ["#008080", "#c0c0c0", "#000080"] },
  { id: "blueprint", name: "Blueprint", note: "White lines on blue paper", sw: ["#12407a", "#ffffff", "#ffd166"] },
  { id: "contrast", name: "High contrast", note: "Black, white, yellow", sw: ["#000000", "#ffffff", "#ffff00"] },
];
// Layout options. The first value of each option is the default.
export const LAYOUT = [
  { key: "density", label: "Density", values: [["comfortable", "Roomy"], ["compact", "Compact"]] },
  { key: "flow", label: "Layout", values: [["side", "Side panel"], ["stacked", "Stacked"]] },
  { key: "size", label: "Key size", values: [["normal", "Normal"], ["large", "Large"]] },
];
const KEY = "lc.theme", LKEY = "lc.layout";
const byId = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
const swatch = (t) => (t.sw ? `<span class="sw">${t.sw.map((c) => `<i style="background:${c}"></i>`).join("")}</span>` : `<span class="sw auto"></span>`);
const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };

export function savedTheme() { const v = read(KEY, "auto"); return THEMES.some((t) => t.id === v) ? v : "auto"; }
export function savedLayout() {
  const s = read(LKEY, {}), out = {};
  for (const o of LAYOUT) out[o.key] = o.values.some(([v]) => v === s[o.key]) ? s[o.key] : o.values[0][0];
  return out;
}

// Set the theme on the page. "auto" removes the attribute so the system choice applies.
export function applyTheme(id) {
  const t = byId(id), root = document.documentElement;
  if (t.id === "auto") delete root.dataset.theme; else root.dataset.theme = t.id;
  write(KEY, t.id === "auto" ? null : t.id);
  requestAnimationFrame(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg").trim() || meta.content;
  });
  return t;
}
export function applyLayout(l) {
  for (const o of LAYOUT) document.documentElement.dataset[o.key] = l[o.key];
  write(LKEY, l);
}

// Turn the header button into a menu. onChange runs after each change.
export function initThemes(button, onChange = () => {}) {
  const menu = document.createElement("div");
  menu.className = "theme-menu"; menu.id = "theme-menu"; menu.hidden = true; menu.setAttribute("role", "dialog"); menu.setAttribute("aria-label", "Theme and layout");
  menu.innerHTML = `<div class="menu-title">Theme</div><div class="theme-grid" role="radiogroup" aria-label="Theme">` + THEMES.map((t) =>
    `<button class="theme-item" role="radio" data-id="${t.id}" title="${t.note}" aria-checked="false">${swatch(t)}<span><b>${t.name}</b></span></button>`).join("") + `</div>` +
    `<div class="menu-title">Layout</div>` + LAYOUT.map((o) =>
      `<div class="opt-row"><span id="opt-${o.key}">${o.label}</span><div class="opt-seg" role="radiogroup" aria-labelledby="opt-${o.key}">` +
      o.values.map(([v, l]) => `<button class="key mini" role="radio" data-key="${o.key}" data-v="${v}" aria-checked="false">${l}</button>`).join("") + `</div></div>`).join("");
  button.parentElement.appendChild(menu);
  button.setAttribute("aria-haspopup", "dialog"); button.setAttribute("aria-expanded", "false"); button.setAttribute("aria-controls", "theme-menu");
  button.classList.add("theme-btn");

  const items = () => [...menu.querySelectorAll(".theme-item")];
  const paint = () => {
    const cur = byId(savedTheme()), lay = savedLayout();
    button.innerHTML = `${swatch(cur)}<span>${cur.id === "auto" ? "Theme" : cur.name}</span>`;
    items().forEach((b) => b.setAttribute("aria-checked", b.dataset.id === cur.id));
    menu.querySelectorAll("[data-key]").forEach((b) => b.setAttribute("aria-checked", lay[b.dataset.key] === b.dataset.v));
  };
  const close = (focus) => { menu.hidden = true; button.setAttribute("aria-expanded", "false"); if (focus) button.focus(); };
  const open = () => {
    menu.hidden = false; button.setAttribute("aria-expanded", "true");
    (items().find((b) => b.getAttribute("aria-checked") === "true") || items()[0]).focus();
    const cur = items().find((b) => b.getAttribute("aria-checked") === "true"); if (cur) cur.scrollIntoView({ block: "nearest" });
  };

  button.onclick = () => (menu.hidden ? open() : close(true));
  menu.addEventListener("click", (e) => {
    const t = e.target.closest(".theme-item"), o = e.target.closest("[data-key]");
    if (t) { applyTheme(t.dataset.id); paint(); onChange(); }
    else if (o) { applyLayout({ ...savedLayout(), [o.dataset.key]: o.dataset.v }); paint(); onChange(); }
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(true); return; }
    const list = items(), i = list.indexOf(document.activeElement);
    if (i < 0) return;
    const cols = 2;
    const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (move) { e.preventDefault(); list[Math.min(Math.max(i + move, 0), list.length - 1)].focus(); }
    else if (e.key === "Home") { e.preventDefault(); list[0].focus(); }
    else if (e.key === "End") { e.preventDefault(); list[list.length - 1].focus(); }
  });
  menu.addEventListener("focusout", (e) => { if (!menu.hidden && e.relatedTarget && !menu.contains(e.relatedTarget) && e.relatedTarget !== button) close(false); });
  document.addEventListener("mousedown", (e) => { if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close(false); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (savedTheme() === "auto") onChange(); });
  paint();
}
