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


router.include_router(pilot_router)

preview = FastAPI(title="RakshaPath local rainfall research")
preview.include_router(router)
