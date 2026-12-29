"""
Server-side report region resolution using NH107 pilot geometry first,
then configured region bounding boxes (only when unambiguous).
Never silently defaults to 'prayagraj' and never invents a routing graph.
"""
import json
import math
import os
from functools import lru_cache
from pathlib import Path
from typing import Optional, Tuple, List

from raksh_path.config import DATA_DIR
from raksh_path.regions import region_manager

PILOT_REGION_ID = "rudraprayag"
NH107_CORRIDOR_BUFFER_M = 250.0
NOT_SUBMITTED_SUFFIX = "The report was not submitted. If you are in danger, call 112 now."


def _pilot_geojson_path() -> Path:
    env_dir = os.environ.get("RAKSHAPATH_PILOT_DIR")
    if env_dir:
        candidate = Path(env_dir) / "nh107_review.geojson"
        if candidate.exists():
            return candidate
    return DATA_DIR / "pilot" / "nh107_review.geojson"


@lru_cache(maxsize=2)
def _load_nh107_polylines(path_str: str) -> List[List[Tuple[float, float]]]:
    doc = json.loads(Path(path_str).read_text(encoding="utf-8"))
    lines: List[List[Tuple[float, float]]] = []
    for feat in doc.get("features") or []:
        geom = feat.get("geometry") or {}
        if geom.get("type") == "LineString":
            coords = [(float(c[0]), float(c[1])) for c in (geom.get("coordinates") or []) if len(c) >= 2]
            if len(coords) >= 2:
                lines.append(coords)
    return lines


def _point_to_segment_m(
    lat: float,
    lon: float,
    lon1: float,
    lat1: float,
    lon2: float,
    lat2: float,
) -> float:
    """Minimum distance in metres from (lat, lon) to segment (lon1,lat1)-(lon2,lat2)."""
    ref_lat_rad = math.radians(lat)
    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * math.cos(ref_lat_rad)

    ax = (lon1 - lon) * m_per_deg_lon
    ay = (lat1 - lat) * m_per_deg_lat
    bx = (lon2 - lon) * m_per_deg_lon
    by = (lat2 - lat) * m_per_deg_lat
    dx = bx - ax
    dy = by - ay
    seg_len_sq = dx * dx + dy * dy
    if seg_len_sq == 0.0:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_len_sq))
    px = ax + t * dx
    py = ay + t * dy
    return math.hypot(px, py)


def is_within_nh107_corridor(lat: float, lon: float, buffer_m: float = NH107_CORRIDOR_BUFFER_M) -> bool:
    """Returns True if (lat, lon) lies within buffer_m metres of any NH107 pilot LineString."""
    path = _pilot_geojson_path()
    if not path.exists():
        return False
    for line in _load_nh107_polylines(str(path)):
        for i in range(len(line) - 1):
            lon1, lat1 = line[i]
            lon2, lat2 = line[i + 1]
            if _point_to_segment_m(lat, lon, lon1, lat1, lon2, lat2) <= buffer_m:
                return True
    return False


def matching_bbox_regions(lat: float, lon: float) -> List[str]:
    """Returns configured non-pilot region IDs whose bbox contains (lat, lon)."""
    matches: List[str] = []
    for r_id, data in (region_manager.regions or {}).items():
        if r_id == PILOT_REGION_ID:
            continue
        bbox = data.get("bbox") or {}
        try:
            min_lat = float(bbox["min_lat"])
            max_lat = float(bbox["max_lat"])
            min_lon = float(bbox["min_lon"])
            max_lon = float(bbox["max_lon"])
        except (KeyError, TypeError, ValueError):
            continue
        if min_lat <= lat <= max_lat and min_lon <= lon <= max_lon:
            matches.append(r_id)
    return matches


def resolve_report_region(
    requested_region_id: Optional[str],
    lat: Optional[float],
    lon: Optional[float],
    corridor: Optional[str] = None,
) -> str:
    """
    Resolves report region_id strictly from GPS (no silent 'prayagraj' default):
    1. Missing GPS -> ValueError (HTTP 422).
    2. NH107 pilot geometry (250 m buffer) checked first -> 'rudraprayag'.
       Sent region_id disagreeing with NH107 -> ValueError (HTTP 422).
    3. Sent region_id='rudraprayag'/'nh107' or corridor='NH107' outside 250 m -> ValueError (HTTP 422).
    4. Otherwise match configured region bboxes:
       - If region_id omitted: accept ONLY when exactly one region matches.
       - If region_id sent: accept ONLY when it is configured and its bbox contains (lat, lon).
    """
    req = (requested_region_id or "").strip().lower()
    corr = (corridor or "").strip().upper()
    wants_pilot = corr == "NH107" or req in ("nh107", PILOT_REGION_ID)

    if lat is None or lon is None:
        raise ValueError(
            f"GPS coordinates (lat, lon) are required to assign a region. {NOT_SUBMITTED_SUFFIX}"
        )

    f_lat = float(lat)
    f_lon = float(lon)
    in_corridor = is_within_nh107_corridor(f_lat, f_lon)

    if in_corridor:
        if req and not wants_pilot:
            raise ValueError(
                f"Submitted region_id '{req}' does not match GPS location inside the NH107 corridor "
                f"('{PILOT_REGION_ID}'). {NOT_SUBMITTED_SUFFIX}"
            )
        return PILOT_REGION_ID

    if wants_pilot:
        raise ValueError(
            f"Coordinates ({f_lat}, {f_lon}) are outside the NH107 pilot corridor "
            f"(>{NH107_CORRIDOR_BUFFER_M:.0f}m from geometry); cannot assign to region '{PILOT_REGION_ID}'. "
            f"{NOT_SUBMITTED_SUFFIX}"
        )

    matches = matching_bbox_regions(f_lat, f_lon)

    if not req:
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise ValueError(
                f"GPS location matches multiple overlapping regions ({', '.join(matches)}); "
                f"please specify region_id explicitly. {NOT_SUBMITTED_SUFFIX}"
            )
        raise ValueError(
            f"GPS location ({f_lat}, {f_lon}) does not match any configured region or the NH107 corridor. "
            f"{NOT_SUBMITTED_SUFFIX}"
        )

    if req not in matches:
        raise ValueError(
            f"Submitted region_id '{req}' does not match GPS location ({f_lat}, {f_lon}). "
            f"{NOT_SUBMITTED_SUFFIX}"
        )
    return req
