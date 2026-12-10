"""Job queue: one worker thread, persisted state, live events for the UI."""
import asyncio, json, queue, shutil, threading, time, uuid
from pathlib import Path
from typing import Optional

from . import media
from .config import DATA, JOBS_DIR, OUTPUT_DIR, PLANS
from .media import MediaError
from .pipeline import Canceled, Runner, process

STATE_FILE = DATA / "jobs.json"
RUNNING = {"prepare", "denoise", "restore", "master", "analyze"}


def _err(code, message, hint="", retryable=True):
    return {"code": code, "message": message, "hint": hint, "retryable": retryable}


class JobManager:
    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.order: list[str] = []
        self.q: "queue.Queue[str]" = queue.Queue()
        self.runners: dict[str, Runner] = {}
        self.listeners: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []
        self.lock = threading.RLock()
        self._last_emit: dict[str, float] = {}
        self._load()
        threading.Thread(target=self._loop, daemon=True, name="job-worker").start()

    # ---- persistence -------------------------------------------------
    def _load(self):
        if not STATE_FILE.exists():
            return
        try:
            data = json.loads(STATE_FILE.read_text())
        except Exception:
            return
        for j in data:
            if j["status"] in RUNNING | {"queued"}:   # the app stopped while this job ran
                j.update(status="error", stage=None, progress=0.0,
                         error=_err("INTERRUPTED", "The app closed before this file finished.", "Retry the file."))
            if not Path(j["src"]).exists() and j["status"] != "done":
                continue
            self.jobs[j["id"]] = j
            self.order.append(j["id"])

    def _save(self):
        with self.lock:
            tmp = STATE_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps([self.jobs[i] for i in self.order]))
            tmp.replace(STATE_FILE)

    # ---- events ------------------------------------------------------
    def subscribe(self, loop):
        q: asyncio.Queue = asyncio.Queue(maxsize=500)
        self.listeners.append((loop, q))
        return q

    def unsubscribe(self, q):
        self.listeners = [(l, x) for l, x in self.listeners if x is not q]

    def public(self, j: dict) -> dict:
        r = j.get("result")
        pub = {k: v for k, v in j.items() if k not in ("dir", "src", "result")}
        if r:
            pub["result"] = {k: v for k, v in r.items() if k not in ("out_path",)}
        return pub

    def emit(self, j: dict, force=True):
        now = time.time()
        if not force and now - self._last_emit.get(j["id"], 0) < 0.2:
            return
        self._last_emit[j["id"]] = now
        msg = self.public(j)
        for loop, q in list(self.listeners):
            loop.call_soon_threadsafe(lambda q=q, m=msg: (q.full() or q.put_nowait(m)))

    def emit_removed(self, jid):
        for loop, q in list(self.listeners):
            loop.call_soon_threadsafe(lambda q=q: q.put_nowait({"id": jid, "removed": True}))

    # ---- api ---------------------------------------------------------
    def add(self, filename: str, saved: Path, size: int, settings: dict, jid: str, error: Optional[dict] = None,
            info: Optional[dict] = None, extra: Optional[dict] = None) -> dict:
        info = info or {}
        j = {"id": jid, "name": filename, "size": size, "dir": str(saved.parent), "src": str(saved),
             "duration": info.get("duration", 0), "sample_rate": info.get("sample_rate", 0),
             "status": "error" if error else "queued", "stage": None, "stage_label": None,
             "progress": 0.0, "stage_progress": 0.0, "eta": None, "speed": None,
             "settings": settings, "error": error, "result": None, "created": time.time(),
             "plan": [{"key": k, "label": l} for k, l, _ in PLANS[settings["mode"]]]}
        if extra:
            j.update(extra)
        with self.lock:
            self.jobs[jid] = j
            self.order.append(jid)
            self._save()
        self.emit(j)
        if not error:
            self.q.put(jid)
        return j

    def add_sample_group(self, name: str, src: Path, info: dict, settings: dict, length: float) -> list:
        """Cut one clip from the middle of a file and queue it once for each mode."""
        gid = uuid.uuid4().hex[:8]
        dur = info["duration"]
        length = min(float(length), dur)
        start = max(0.0, (dur - length) / 2)
        stem = Path(name).stem
        clip = None
        made = []
        for mode in ("fast", "quality", "studio"):
            jid = uuid.uuid4().hex[:10]
            jd = JOBS_DIR / jid
            jd.mkdir(parents=True, exist_ok=True)
            dst = jd / "src.wav"
            if clip is None:
                media.cut(src, dst, start, length)
                clip = dst
            else:
                shutil.copy(clip, dst)
            st = dict(settings, mode=mode, shorten_pauses=False)
            made.append(self.add(f"{stem}_sample_{mode}.wav", dst, dst.stat().st_size, st, jid,
                                 info={"duration": length, "sample_rate": 48000},
                                 extra={"group": gid, "group_info": {"name": name, "start": round(start, 1), "length": round(length, 1)}}))
        return made

    def cancel(self, jid):
        j = self.jobs.get(jid)
        if not j:
            return
        r = self.runners.get(jid)
        if r:
            r.cancel()
        if j["status"] == "queued":
            self._set(j, status="canceled", error=_err("CANCELED", "Canceled.", "", True))

    def cancel_all(self):
        for jid in list(self.order):
            if self.jobs[jid]["status"] in RUNNING | {"queued"}:
                self.cancel(jid)

    def retry(self, jid, settings: Optional[dict] = None):
        j = self.jobs.get(jid)
        if not j or j["status"] in RUNNING | {"queued"}:
            return
        if not Path(j["src"]).exists():
            self._set(j, status="error", error=_err("SOURCE_MISSING", "The uploaded copy is gone.", "Add the file again.", False))
            return
        if settings:
            j["settings"] = settings
            j["plan"] = [{"key": k, "label": l} for k, l, _ in PLANS[settings["mode"]]]
        self._set(j, status="queued", stage=None, stage_label=None, progress=0.0, stage_progress=0.0,
                  error=None, result=None, eta=None, speed=None)
        self.q.put(jid)

    def remove(self, jid):
        j = self.jobs.get(jid)
        if not j:
            return
        if j["status"] in RUNNING | {"queued"}:
            self.cancel(jid)
        with self.lock:
            self.jobs.pop(jid, None)
            self.order.remove(jid)
            self._save()
        shutil.rmtree(j["dir"], ignore_errors=True)
        self.emit_removed(jid)

    def clear_finished(self):
        for jid in list(self.order):
            if self.jobs[jid]["status"] in ("done", "error", "canceled"):
                self.remove(jid)

    def _set(self, j, **kw):
        j.update(kw)
        self._save()
        self.emit(j)

    # ---- worker loop ---------------------------------------------------
    def _loop(self):
        while True:
            jid = self.q.get()
            j = self.jobs.get(jid)
            if not j or j["status"] != "queued":
                continue
            self._run(j)

    def _run(self, j):
        runner = Runner()
        self.runners[j["id"]] = runner
        plan = PLANS[j["settings"]["mode"]]
        weights = {k: w for k, _, w in plan}
        labels = {k: l for k, l, _ in plan}
        done_before = {}
        acc = 0.0
        for k, _, w in plan:
            done_before[k] = acc
            acc += w
        t0 = time.time()

        def report(stage, sp):
            sp = min(max(sp, 0.0), 1.0)
            overall = done_before[stage] + weights[stage] * sp
            el = time.time() - t0
            eta = el * (1 - overall) / overall if overall > 0.03 else None
            speed = (j["duration"] * overall / el) if el > 2 and overall > 0.03 else None
            j.update(status=stage, stage=stage, stage_label=labels[stage], progress=overall,
                     stage_progress=sp, eta=eta, speed=speed)
            self.emit(j, force=(sp in (0.0, 1.0)))

        self._set(j, status="prepare", stage="prepare", stage_label=labels["prepare"], error=None,
                  progress=0.0, started=t0)
        try:
            if shutil.disk_usage(DATA).free < j["duration"] * 48000 * 4 * 3 + 5e8:
                raise MediaError("OUT_OF_DISK", "Not enough free disk space for this file.", "Free some space and retry.")
            res = process(j, runner, report)
            stem = Path(j["name"]).stem
            stamp = time.strftime("%Y%m%d-%H%M%S")
            out_dir = OUTPUT_DIR / "samples" if j.get("group") else OUTPUT_DIR    # sample clips stay apart
            out_dir.mkdir(parents=True, exist_ok=True)
            dest = out_dir / f"{stem}_clean_{stamp}.{res['ext']}"
            n = 2
            while dest.exists():   # two runs in the same second
                dest = out_dir / f"{stem}_clean_{stamp}-{n}.{res['ext']}"
                n += 1
            shutil.move(res["out_tmp"], dest)
            out_size = dest.stat().st_size
            self._set(j, status="done", stage=None, stage_label=None, progress=1.0, eta=None,
                      result={"out_path": str(dest), "out_name": dest.name, "out_size": out_size,
                              "lufs_in": res["lufs_in"], "lufs_out": res["lufs_out"],
                              "peaks_in": res["peaks_in"], "peaks_out": res["peaks_out"],
                              "spec_start": res["spec_start"], "spec_len": res["spec_len"],
                              "spec_start_out": res["spec_start_out"], "pauses": res["pauses"], "segs": res["segs"],
                              "out_duration": res["out_duration"], "shortened": res["shortened"],
                              "seconds": round(time.time() - t0, 1), "format": res["ext"]})
        except Canceled:
            self._set(j, status="canceled", stage=None, progress=0.0, eta=None,
                      error=_err("CANCELED", "Canceled.", "", True))
        except MediaError as e:
            if e.code == "CANCELED":
                self._set(j, status="canceled", stage=None, progress=0.0, eta=None,
                          error=_err("CANCELED", "Canceled.", "", True))
            else:
                self._set(j, status="error", stage=None, eta=None,
                          error=_err(e.code, e.message, e.hint, e.code not in ("UNSUPPORTED_FILE",)))
        except Exception as e:  # noqa
            self._set(j, status="error", stage=None, eta=None,
                      error=_err("UNKNOWN", f"{type(e).__name__}: {e}"[:300], "Retry the file. If it keeps failing, restart the app."))
        finally:
            self.runners.pop(j["id"], None)
            for n in ("in.wav", "stage_a.wav", "stage_b.wav", "trim.wav", "out.flac", "out.wav", "out.mp3", "out.m4a"):
                (Path(j["dir"]) / n).unlink(missing_ok=True)


manager: Optional[JobManager] = None


def get() -> JobManager:
    global manager
    if manager is None:
        manager = JobManager()
    return manager
