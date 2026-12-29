"""Read-only research endpoints. Local preview has no database or dispatch.
Use /api/ml/health and POST JSON {"lat": 27.1767, "lon": 78.0081}.
"""
import asyncio
from datetime import datetime, timezone
from functools import lru_cache
import logging
from typing import Annotated

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Response, Depends
from pydantic import BaseModel, ConfigDict, Field

from raksh_path.core import regional_forecast as regional
from raksh_path.core import feature_engineering as features
from raksh_path.api.pilot_routes import pilot_router

log = logging.getLogger(__name__)


def private_response(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/ml", tags=["Rain research"],
                   dependencies=[Depends(private_response)])


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    lat: Annotated[float, Field(strict=True, ge=-89, le=89)]
    lon: Annotated[float, Field(strict=True, ge=-179, le=179)]


@lru_cache(maxsize=1)
def _model():
    from raksh_path.core import portable_rain
    return portable_rain, portable_rain.load_local()


def _ready():
    try:
        return _model()
    except Exception as exc:
        log.warning("Local model load failed (%s)", type(exc).__name__)
        raise HTTPException(503, "Rain model unavailable. Check local model and Python environment.") from exc


@router.get("/health")
def health():
    """Check locally generated model. Upstream weather connectivity is separate."""
    _ready()
    return {"model":"rain_research_v1", "status":"ready", "inference_backend":"portable_json", "research_only":True,
            "weather_provider":"not_checked", "flood_prediction":False}


async def _fetch(task):
    try:
        return await asyncio.wait_for(task, timeout=28)
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise HTTPException(504, "Forecast provider timeout") from exc
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError,
            AttributeError, OverflowError) as exc:
        raise HTTPException(502, "Upstream data missing or invalid") from exc


@router.post("/rainfall")
async def rainfall(p: Point):
    """Whole IST calendar day estimate from prior days. No flood or road assessment."""
    module, model = await asyncio.to_thread(_ready)
    data = await _fetch(features.fetch_features(p.lat, p.lon))
    if data["date_ist"] != datetime.now(features.IST).date().isoformat():
        raise HTTPException(502, "Weather date mismatch")
    try:
        return await asyncio.to_thread(module.estimate, model, data, p.lat, p.lon)
    except (ValueError, KeyError, TypeError, IndexError, OverflowError) as exc:
        raise HTTPException(503, "Incompatible model or features") from exc


async def _weather(p):
    start, hours = regional.window(datetime.now(timezone.utc))
    async with httpx.AsyncClient(timeout=15) as client:
        result = await regional._part("weather", client, p.lat, p.lon, hours)
    if result["status"] != "available":
        raise HTTPException(502, "Weather unavailable")
    return dict(result, start_ist=start.astimezone(features.IST).isoformat(),
                end_ist=hours[-1].astimezone(features.IST).isoformat(),source="Open-Meteo")


@router.post("/weather")
async def weather(p: Point):
    """Six complete future hourly slots. Precipitation includes snow."""
    return await _fetch(_weather(p))


async def _terrain(p):
    params = features.grid(p.lat, p.lon)
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.get(features.ELEVATION, params=params)
        response.raise_for_status()
    return dict(features.terrain(response.json()["elevation"]),source="Copernicus GLO-90 via Open-Meteo")


@router.post("/terrain")
async def terrain(p: Point):
    return await _fetch(_terrain(p))


async def _region(mode, p):
    data = await _fetch(regional.regional_forecast(mode, p.lat, p.lon))
    if data["status"] == "unavailable":
        raise HTTPException(502, "Regional data unavailable")
    return data


@router.post("/mountain")
async def mountain(p: Point):
    return await _region("mountain", p)


@router.post("/coastal")
async def coastal(p: Point):
    return await _region("coastal", p)


def _sachet_snapshot():
    from pathlib import Path
    from xml.etree.ElementTree import ParseError

    now = datetime.now(timezone.utc)
    result = dict(source="NDMA Sachet", mode="cached_single_sample", checked_at=now.isoformat(),
                  preview_only=True, verified=False, nh107="UNKNOWN", dispatch_allowed=False,
                  live_monitoring=False, active_alerts=None)
    try:
        # The standalone rainfall kit can run without the offline review modules.
        from ml import sachet_review as sachet
    except ImportError:
        return dict(result, status="unavailable", reason="REVIEW_MODULE_MISSING")
    try:
        folder = Path.home() / "RakshaPath-Pilot" / "sachet-preview"
        root = sachet.sample(folder)
        if sachet.field(root, "scope") != "Public" or sachet.field(root, "status") != "Actual":
            return dict(result, status="withheld", reason="NON_PUBLIC_OR_NON_ACTUAL")
        review = sachet.review(root, now, folder)
        if review["reason"] in ("MISSING_METADATA", "UNSUPPORTED", "NO_INFO"):
            return dict(result, status="withheld", reason=review["reason"])
        rows = review.get("update_preview_only", review["blocks"])
        return dict(result, status="preview", reason=review["reason"],
                    message_type=review["message_type"], reference_check=review.get("reference_check"),
                    time_windows=sorted({row["time_window"] for row in rows}),
                    sample_details=rows)
    except FileNotFoundError:
        return dict(result, status="unavailable", reason="CACHE_MISSING")
    except (OSError, ParseError, ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
        return dict(result, status="unavailable", reason="CACHE_UNREADABLE")


@router.get("/official-alerts/health")
def official_alerts_health():
    """Local sample readability only. Does not test provider connectivity."""
    snapshot = _sachet_snapshot()
    snapshot.pop("sample_details", None)
    return snapshot


@router.get("/official-alerts")
def official_alerts():
    """Review a cached sample, including expired records. Live coverage is unknown."""
    return _sachet_snapshot()


def _sachet_batch(health=False):
    try:
        from ml.sachet_batch import snapshot
    except ImportError:
        return dict(status="unavailable", reason="BATCH_MODULE_MISSING", preview_only=True,
                    verified=False, active_alerts=None, dispatch_allowed=False, nh107="UNKNOWN")
    return snapshot(health)


@router.get("/official-alerts/batch")
def official_batch():
    """Historical samples only. Time labels reflect the recorded check."""
    return _sachet_batch()


@router.get("/official-alerts/batch/health")
def official_batch_health():
    """Checks the stored batch, not network connectivity or worker liveness."""
    return _sachet_batch(health=True)


router.include_router(pilot_router)

preview = FastAPI(title="RakshaPath local rainfall research")
preview.include_router(router)
