"""Read-only NH107 map preview. Set RAKSHAPATH_PILOT_DIR to a trusted snapshot folder."""
import json
import os
import re
from datetime import datetime, timezone, timedelta
from pathlib import Path

from fastapi import APIRouter, HTTPException

from raksh_path.core.feature_engineering import number

pilot_router = APIRouter(prefix="/corridor", tags=["NH107 review"])
ERRORS = (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError)


def _require(ok):
    if not ok:
        raise ValueError("Invalid snapshot")


def _read(path):
    _require(path.stat().st_size <= 8_000_000)
    return json.loads(path.read_text(encoding="utf-8"))


def _date(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    _require(t.utcoffset() is not None)
    return t.astimezone(timezone.utc)


def _geometry(doc):
    _require(doc["review_only"] is True and doc["type"] == "FeatureCollection")
    _date(doc["osm_base_time"])
    _require(0 < len(doc["features"]) <= 200)
    items = {}
    for f in doc["features"]:
        p = f["properties"]
        sid = p["segment_id"]
        _require(sid == f["id"] and sid not in items and re.fullmatch("NH107-[0-9a-f]{20}", sid))
        _require(p["preview_only"] is True and p["dispatch_allowed"] is False and p["status"] == "UNKNOWN")
        _require(p["leg"] in ("Guptkashi-Sonprayag", "Sonprayag-Gaurikund"))
        coords = f["geometry"]["coordinates"]
        _require(f["geometry"]["type"] == "LineString" and len(coords) >= 2)
        for lon, lat in coords:
            number(lon, 78.9, 79.2)
            number(lat, 30.4, 30.75)
        props = dict(segment_id=sid, leg=p["leg"], length_m=number(p["length_m"], 0.01, 1000),
                     bridge_tag=p["bridge_tag"] if p.get("bridge_tag") in ("yes","no") else None,
                     status="UNKNOWN", reason="No linked authorised road verification",
                     verified_at=None, expires_at=None, verified_source=None,
                     preview_only=True, dispatch_allowed=False,
                     weather={"status":"unavailable"}, terrain={"status":"unavailable"})
        items[sid] = dict(type="Feature", id=sid, properties=props,
                          geometry=dict(type="LineString", coordinates=coords))
    return items


def _sample(src, fields):
    try:
        _require(src["status"] == "available")
        return dict(status="available", **{k:number(src[k], *limits) for k, limits in fields.items()})
    except ERRORS:
        return dict(status="unavailable")


def _context(folder, items, stamp, now):
    files = [p for p in folder.glob("nh107_context_*.json")
             if re.fullmatch(r"nh107_context_[0-9]{8}T[0-9]{12}Z\.json", p.name)]
    if not files:
        return dict(status="missing")
    doc = _read(max(files, key=lambda p:p.name))
    _require(doc["review_only"] is True and doc["osm_base_time"] == stamp)
    rows = {r["segment_id"]:r for r in doc["segments"]}
    _require(len(rows) == len(doc["segments"]) and rows.keys() == items.keys())
    requested, start, end = [_date(doc[k]) for k in ("requested_utc","start_ist","end_ist")]
    _require(requested <= now and requested <= start < requested+timedelta(hours=1)
             and end-start == timedelta(hours=6))
    pending = {}
    for key, row in rows.items():
        _require(row["leg"] == items[key]["properties"]["leg"] and row["status"] == "UNKNOWN"
                 and row["preview_only"] is True and row["dispatch_allowed"] is False)
        x, y = row["midpoint_lon_lat"]
        location = [number(x,78.9,79.2), number(y,30.4,30.75)]
        weather = _sample(row.get("weather"), dict(grid_lat=(-90,90), grid_lon=(-180,180),
            grid_km=(0,40), precipitation_mm=(0,), snowfall_cm=(0,),
            peak_sampled_wind_kmh=(0,), peak_gust_kmh=(0,)))
        terrain = _sample(row.get("terrain"), dict(elevation_m=(-500,9000),
                          slope_deg=(0,90), local_relief_m=(0,9500)))
        pending[key] = dict(midpoint_lon_lat=location, terrain=terrain,
                            weather=weather if now < end else dict(status="expired"))
    for key, data in pending.items():
        items[key]["properties"].update(data)
    state = "expired" if now >= end else ("upcoming" if now < start else "in_window")
    return dict(status="loaded", forecast_window=state, requested_utc=doc["requested_utc"],
                start_ist=doc["start_ist"], end_ist=doc["end_ist"],
                source="Open-Meteo and Copernicus GLO-90")


def _load():
    root = os.environ.get("RAKSHAPATH_PILOT_DIR")
    try:
        _require(root and Path(root).is_absolute())
        folder = Path(root)
        layer = _read(folder / "nh107_review.geojson")
        items = _geometry(layer)
    except ERRORS:
        raise HTTPException(503, "Pilot geometry missing or invalid") from None
    try:
        context = _context(folder, items, layer["osm_base_time"], datetime.now(timezone.utc))
    except ERRORS:
        context = dict(status="invalid")
    meta = dict(corridor="NH107", segment_count=len(items), preview_only=True,
                dispatch_allowed=False, osm_base_time=layer["osm_base_time"],
                attribution="© OpenStreetMap contributors https://www.openstreetmap.org/copyright",
                context=context, note="Map review only. Weather and terrain do not confirm access.")
    return meta, items


@pilot_router.get("")
def summary():
    meta, items = _load()
    props = [f["properties"] for f in items.values()]
    return dict(**meta, unknown_count=len(items),
                weather_available=sum(p["weather"]["status"] == "available" for p in props),
                terrain_available=sum(p["terrain"]["status"] == "available" for p in props))


@pilot_router.get("/segments")
def segments():
    meta, items = _load()
    return dict(**meta, type="FeatureCollection", features=list(items.values()))


@pilot_router.get("/segments/{segment_id}")
def segment(segment_id: str):
    meta, items = _load()
    if segment_id not in items:
        raise HTTPException(404, "Unknown pilot segment")
    return dict(**meta, **items[segment_id])
