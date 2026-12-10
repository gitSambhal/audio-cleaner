import asyncio, json, os, shutil, subprocess, sys, uuid, zipfile
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import jobs, media
from .config import CHECKPOINTS, DATA, JOBS_DIR, MODE_INFO, OUTPUT_DIR, PY_CV, PY_DF, WEB_DIR
from .models import Settings

app = FastAPI(title="LectureClean")
MAX_UPLOAD = 4 * 1024**3


def guard(x_lc: str = Header(default="")):
    """Mutating calls need a custom header. A web page on another site cannot send it."""
    if x_lc != "1":
        raise HTTPException(403, "Forbidden")


def mgr():
    return jobs.get()


@app.on_event("startup")
def _startup():
    jobs.get()


@app.get("/api/health")
def health():
    free = shutil.disk_usage(DATA).free
    sr_ready = any((CHECKPOINTS / "MossFormer2_SR_48K").glob("*.pt")) if (CHECKPOINTS / "MossFormer2_SR_48K").exists() else False
    se_ready = any((CHECKPOINTS / "MossFormer2_SE_48K").glob("*.pt")) if (CHECKPOINTS / "MossFormer2_SE_48K").exists() else False
    return {
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "engines": {"fast": PY_DF.exists(), "quality": PY_CV.exists(), "studio": PY_CV.exists()},
        "models_cached": {"quality": se_ready, "studio": se_ready and sr_ready},
        "modes": MODE_INFO,
        "disk_free_gb": round(free / 1e9, 1),
    }


@app.get("/api/jobs")
def list_jobs():
    m = mgr()
    return [m.public(m.jobs[i]) for i in m.order]


@app.post("/api/jobs", dependencies=[Depends(guard)])
async def create_jobs(files: list[UploadFile] = File(...), settings: str = Form("{}")):
    try:
        st = Settings(**json.loads(settings)).model_dump()
    except Exception as e:
        raise HTTPException(422, f"Invalid settings: {e}")
    m = mgr()
    created = []
    for f in files:
        jid = uuid.uuid4().hex[:10]
        jd = JOBS_DIR / jid
        jd.mkdir(parents=True, exist_ok=True)
        suffix = Path(f.filename or "audio").suffix.lower() or ".bin"
        dst = jd / f"src{suffix}"
        size = 0
        too_big = False
        with open(dst, "wb") as out:
            while chunk := await f.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    too_big = True
                    break
                out.write(chunk)
        name = f.filename or "audio"
        if too_big:
            created.append(m.add(name, dst, size, st, jid, error={"code": "TOO_LARGE", "message": "The file is larger than 4 GB.", "hint": "Split the file first.", "retryable": False}))
            continue
        try:
            info = await asyncio.to_thread(media.probe, dst)
            created.append(m.add(name, dst, size, st, jid, info=info))
        except media.MediaError as e:
            created.append(m.add(name, dst, size, st, jid, error={"code": e.code, "message": e.message, "hint": e.hint, "retryable": False}))
    return [m.public(j) for j in created]


@app.post("/api/samples", dependencies=[Depends(guard)])
async def create_samples(files: list[UploadFile] = File(...), settings: str = Form("{}"), length: int = Form(60)):
    """Upload a file, cut a clip from its middle, and queue the clip once per mode."""
    try:
        st = Settings(**json.loads(settings)).model_dump()
    except Exception as e:
        raise HTTPException(422, f"Invalid settings: {e}")
    length = min(max(length, 10), 180)
    m = mgr()
    created = []
    for f in files:
        tmp = JOBS_DIR / ("tmp_" + uuid.uuid4().hex[:8])
        tmp.mkdir(parents=True, exist_ok=True)
        dst = tmp / ("src" + (Path(f.filename or "audio").suffix.lower() or ".bin"))
        try:
            size = 0
            with open(dst, "wb") as out:
                while chunk := await f.read(1024 * 1024):
                    size += len(chunk)
                    if size > MAX_UPLOAD:
                        raise media.MediaError("TOO_LARGE", "The file is larger than 4 GB.", "Split the file first.")
                    out.write(chunk)
            info = await asyncio.to_thread(media.probe, dst)
            created += await asyncio.to_thread(m.add_sample_group, f.filename or "audio", dst, info, st, length)
        except media.MediaError as e:
            jid = uuid.uuid4().hex[:10]
            ed = JOBS_DIR / jid
            ed.mkdir(parents=True, exist_ok=True)
            marker = ed / "src.txt"
            marker.write_text("")
            created.append(m.add(f.filename or "audio", marker, 0, st, jid,
                                 error={"code": e.code, "message": e.message, "hint": e.hint, "retryable": False}))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    return [m.public(j) for j in created]


@app.post("/api/jobs/{jid}/sample", dependencies=[Depends(guard)])
async def sample_existing(jid: str, request: Request):
    """Run a sample of an already uploaded file through all modes."""
    j = _job(jid)
    body = await request.body()
    length = int(json.loads(body).get("length", 60)) if body else 60
    length = min(max(length, 10), 180)
    src = Path(j["src"])
    if not src.exists() or not j.get("duration"):
        raise HTTPException(404, "The uploaded copy is gone.")
    made = await asyncio.to_thread(mgr().add_sample_group, j["name"], src, {"duration": j["duration"]}, j["settings"], length)
    return [mgr().public(x) for x in made]


@app.post("/api/jobs/{jid}/cancel", dependencies=[Depends(guard)])
def cancel(jid: str):
    mgr().cancel(jid)
    return {"ok": True}


@app.post("/api/cancel-all", dependencies=[Depends(guard)])
def cancel_all():
    mgr().cancel_all()
    return {"ok": True}


@app.post("/api/jobs/{jid}/retry", dependencies=[Depends(guard)])
async def retry(jid: str, request: Request):
    body = await request.body()
    st = None
    if body:
        try:
            st = Settings(**json.loads(body)).model_dump()
        except Exception as e:
            raise HTTPException(422, f"Invalid settings: {e}")
    mgr().retry(jid, st)
    return {"ok": True}


@app.delete("/api/jobs/{jid}", dependencies=[Depends(guard)])
def delete(jid: str):
    mgr().remove(jid)
    return {"ok": True}


@app.post("/api/clear-finished", dependencies=[Depends(guard)])
def clear_finished():
    mgr().clear_finished()
    return {"ok": True}


def _job(jid):
    j = mgr().jobs.get(jid)
    if not j:
        raise HTTPException(404, "Unknown job")
    return j


@app.get("/api/jobs/{jid}/audio/{which}")
def audio(jid: str, which: str):
    j = _job(jid)
    if which == "original":
        p = Path(j["src"])
    elif which == "result" and j.get("result"):
        p = Path(j["result"]["out_path"])
    else:
        raise HTTPException(404)
    if not p.exists():
        raise HTTPException(404, "File is gone")
    return FileResponse(p)  # supports Range requests, so seeking works


@app.get("/api/jobs/{jid}/download")
def download(jid: str):
    j = _job(jid)
    if not j.get("result"):
        raise HTTPException(404)
    p = Path(j["result"]["out_path"])
    return FileResponse(p, filename=p.name)


@app.get("/api/jobs/{jid}/image/{which}")
def image(jid: str, which: str):
    j = _job(jid)
    p = Path(j["dir"]) / ("spec_in.png" if which == "in" else "spec_out.png")
    if not p.exists():
        raise HTTPException(404)
    return FileResponse(p, media_type="image/png")


def show_in_folder(path: Path, select: bool = True):
    """Open the file manager on any OS."""
    path = Path(path)
    if sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)] if select else ["open", str(path)])
    elif os.name == "nt":
        subprocess.Popen(["explorer", f"/select,{path}"] if select else ["explorer", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path.parent if select else path)])


@app.post("/api/jobs/{jid}/reveal", dependencies=[Depends(guard)])
def reveal(jid: str):
    j = _job(jid)
    if not j.get("result"):
        raise HTTPException(404)
    show_in_folder(Path(j["result"]["out_path"]))
    return {"ok": True}


@app.post("/api/open-output", dependencies=[Depends(guard)])
def open_output():
    show_in_folder(OUTPUT_DIR, select=False)
    return {"ok": True}


@app.get("/api/download-all")
def download_all():
    m = mgr()
    done = [m.jobs[i] for i in m.order if m.jobs[i]["status"] == "done"]
    if not done:
        raise HTTPException(404, "Nothing to download")
    zp = DATA / "all_clean.zip"
    with zipfile.ZipFile(zp, "w", zipfile.ZIP_STORED) as z:
        for j in done:
            z.write(j["result"]["out_path"], Path(j["result"]["out_path"]).name)
    return FileResponse(zp, filename="LectureClean_all.zip")


@app.get("/api/events")
async def events(request: Request):
    m = mgr()
    q = m.subscribe(asyncio.get_running_loop())

    async def gen():
        try:
            yield "retry: 1500\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {json.dumps(msg)}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            m.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
