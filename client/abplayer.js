// A/B player. Both files play in step and one is muted, so switching keeps the position with no gap.
// When pauses were shortened the files differ in length. Then the player maps time between them.
let activePlayer = null;
const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function abPlayer(li, job) {
  const [clean, orig] = li.querySelectorAll("audio"), q = (k) => li.querySelector(`[data-p="${k}"]`);
  const segs = job.result.shortened ? job.result.segs : null;           // [outStart, srcStart, length] in seconds
  const toClean = (t) => { if (!segs) return t; for (const [o, s, l] of segs) { if (t < s) return o; if (t < s + l) return o + (t - s); } return clean.duration || 0; };
  const toOrig = (t) => { if (!segs) return t; let r = segs[0][1]; for (const [o, s] of segs) { if (o <= t) r = s + (t - o); else break; } return r; };
  const gain = Math.pow(10, (job.result.lufs_in - job.result.lufs_out) / 20);   // lowers the cleaned file to the level of the original
  let side = "B";
  const vol = () => { clean.volume = side === "B" ? (q("match").checked ? Math.min(1, gain) : 1) : 0; orig.volume = side === "A" ? 1 : 0; };
  const show = () => { const d = clean.duration || job.result.out_duration; q("time").textContent = fmtT(clean.currentTime) + " / " + fmtT(d); q("seek").value = d ? Math.round(1000 * clean.currentTime / d) : 0; };
  const play = () => { activePlayer = api; orig.currentTime = toOrig(clean.currentTime); Promise.all([clean.play(), orig.play()]).catch(() => { }); q("play").textContent = "Pause"; };
  const pause = () => { clean.pause(); orig.pause(); q("play").textContent = "Play"; };
  const api = {
    toggle: () => (clean.paused ? play() : pause()),
    loop: () => { const l = q("loop"); if (l) l.checked = !l.checked; },
    ab: (s = side === "B" ? "A" : "B") => {
      side = s; activePlayer = api;
      if (Math.abs(orig.currentTime - toOrig(clean.currentTime)) > 0.15) orig.currentTime = toOrig(clean.currentTime);
      vol(); li.querySelectorAll(".ab2 button").forEach((b) => b.setAttribute("aria-checked", b.dataset.p === side));
    },
    seekBy: (d) => { clean.currentTime = Math.max(0, clean.currentTime + d); orig.currentTime = toOrig(clean.currentTime); show(); },
  };
  vol();
  if (segs) {          // the audible side drives the clock; the other side follows through the time map
    orig.ontimeupdate = () => { if (side === "A") { clean.currentTime = toClean(orig.currentTime); show(); } };
    clean.ontimeupdate = () => { if (side === "B") { orig.currentTime = toOrig(clean.currentTime); show(); } };
  } else {
    clean.ontimeupdate = () => { if (Math.abs(orig.currentTime - clean.currentTime) > 0.15) orig.currentTime = clean.currentTime; show(); };
  }
  clean.onloadedmetadata = show;
  clean.onended = () => { if (q("loop") && q("loop").checked) { clean.currentTime = 0; orig.currentTime = 0; Promise.all([clean.play(), orig.play()]).catch(() => { }); } else pause(); };
  q("play").onclick = api.toggle;
  li.querySelectorAll(".ab2 button").forEach((b) => (b.onclick = () => api.ab(b.dataset.p)));
  q("match").onchange = vol;
  q("speed").onchange = () => { clean.playbackRate = orig.playbackRate = +q("speed").value; };
  q("seek").oninput = () => { const t = (q("seek").value / 1000) * (clean.duration || 0); clean.currentTime = t; orig.currentTime = toOrig(t); show(); };
  li.addEventListener("pointerdown", () => { activePlayer = api; });
}

addEventListener("keydown", (e) => {
  const t = e.target.tagName;
  if (!activePlayer || t === "SELECT" || (t === "INPUT" && e.target.type === "text")) return;
  if (document.querySelector(".pp")) return;       // the part picker has its own keys
  if (e.key === "b" || e.key === "B") { activePlayer.ab(); e.preventDefault(); }
  else if (e.key === "l" || e.key === "L") { activePlayer.loop(); e.preventDefault(); }
  else if (e.key === " " && t !== "BUTTON" && t !== "A") { activePlayer.toggle(); e.preventDefault(); }
  else if (e.key === "ArrowLeft" && e.target.type !== "range") activePlayer.seekBy(-5);
  else if (e.key === "ArrowRight" && e.target.type !== "range") activePlayer.seekBy(5);
});
