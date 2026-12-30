"""Read-only contract for historical, bounded NDMA sample batches."""
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


def directory():
    path = os.getenv("RAKSHAPATH_SACHET_DIR", "").strip()
    return Path(path) if path else Path.home() / "RakshaPath-Pilot" / "sachet-monitor"


class Sample(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    message_type: Literal["Alert", "Update", "Cancel"]
    sent_ist: AwareDatetime
    time_at_check: list[Literal["UNKNOWN", "EXPIRED", "UPCOMING", "WITHIN_WINDOW", "FUTURE_ISSUE"]]
    events: list[Annotated[str, Field(max_length=140)]] = Field(max_length=4)
    area_text_hint: bool
    requires_reference_review: bool
    referenced_in_batch: bool
    reference_format_or_time_issue: bool


class Attempt(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    preview_only: Literal[True]
    verified: Literal[False]
    dispatch_allowed: Literal[False]
    nh107: Literal["UNKNOWN"]
    active_alerts: None
    coverage: Literal["bounded_sample"]
    state: Literal["review_only", "unavailable"]
    checked_at: AwareDatetime
    requested: int
    received: int
    selected: int = 0
    listed: int = 0
    public_records: int = 0
    text_hints: int = 0
    error: str | None = None


class Batch(Attempt):
    samples: list[Sample] = Field(max_length=10)


def read(path, model):
    with path.open("rb") as stream:
        data = stream.read(262145)
    if len(data) > 262144:
        raise ValueError("oversize")
    return model.model_validate_json(data)


def snapshot(health=False):
    result = dict(source="NDMA Sachet", mode="historical_batch", preview_only=True,
                  verified=False, nh107="UNKNOWN", dispatch_allowed=False, active_alerts=None,
                  coverage="bounded_sample", live_monitoring=False, status="unavailable")
    try:
        folder = directory()
        attempt = read(folder / "last_attempt.json", Attempt)
        age = (datetime.now(timezone.utc) - attempt.checked_at).total_seconds()
        if age < 0:
            raise ValueError("future check")
        result.update(checked_at=attempt.checked_at.isoformat(), age_seconds=int(age))
        if attempt.state != "review_only":
            return dict(result, reason="REFRESH_FAILED")
        batch = read(folder / "last_sample.json", Batch)
        if batch.model_dump(exclude={"samples"}) != attempt.model_dump():
            return dict(result, reason="SNAPSHOT_MISMATCH")
        if not (1 <= batch.selected == batch.requested == batch.received <= min(batch.listed, 10)
                and 0 <= batch.text_hints <= batch.listed
                and len(batch.samples) == batch.public_records <= batch.received):
            raise ValueError("invalid counts")
        for item in batch.samples:
            if item.message_type != "Alert" and not item.requires_reference_review:
                raise ValueError("missing review flag")
            if item.message_type == "Cancel" and (item.events or item.time_at_check):
                raise ValueError("invalid cancellation")
        result.update(status="preview", listed=batch.listed, received=batch.received,
                      public_records=batch.public_records, listing_text_hints=batch.text_hints)
        if not health:
            result["samples"] = [item.model_dump(mode="json") for item in batch.samples]
        return result
    except FileNotFoundError:
        return dict(result, reason="CACHE_MISSING")
    except (OSError, ValueError, OverflowError, RecursionError):
        return dict(result, reason="CACHE_INVALID")
