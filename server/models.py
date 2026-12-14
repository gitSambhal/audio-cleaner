from typing import Optional
from pydantic import BaseModel, Field


class Settings(BaseModel):
    mode: str = Field("quality", pattern="^(fast|quality|studio)$")
    strength: float = Field(1.0, ge=0.3, le=1.0)      # 1.0 = fully processed, lower blends the original back
    format: str = Field("mp3", pattern="^(flac|wav|mp3|m4a|opus)$")
    formats: Optional[list[str]] = Field(None, max_length=5)   # save several formats in one run. The first is the main one.
    normalize: bool = True
    lufs: float = Field(-16.0, ge=-30.0, le=-10.0)
    shorten_pauses: bool = False                       # cut long pauses in the output file


ALL_FORMATS = ("mp3", "m4a", "flac", "wav", "opus")


def pick_formats(s: dict) -> list:
    """The list of output formats for a settings dict, without repeats. The first one is the main format."""
    out = []
    for f in (s.get("formats") or [s.get("format", "mp3")]):
        if f in ALL_FORMATS and f not in out:
            out.append(f)
    return out or ["mp3"]


class JobError(BaseModel):
    code: str
    message: str
    hint: str = ""
    retryable: bool = True
