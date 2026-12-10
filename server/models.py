from typing import Optional
from pydantic import BaseModel, Field


class Settings(BaseModel):
    mode: str = Field("quality", pattern="^(fast|quality|studio)$")
    strength: float = Field(1.0, ge=0.3, le=1.0)      # 1.0 = fully processed, lower blends the original back
    format: str = Field("mp3", pattern="^(flac|wav|mp3|m4a)$")
    normalize: bool = True
    lufs: float = Field(-16.0, ge=-30.0, le=-10.0)
    shorten_pauses: bool = False                       # cut long pauses in the output file


class JobError(BaseModel):
    code: str
    message: str
    hint: str = ""
    retryable: bool = True
