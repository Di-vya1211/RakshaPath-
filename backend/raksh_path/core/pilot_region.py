"""
Server-side NH107 pilot corridor geometry check.
Maps reports on the NH107 Guptkashi -> Sonprayag -> Gaurikund corridor to region_id 'rudraprayag'
WITHOUT inventing a routing graph or synthetic road edges.
"""
import json
import math
import os
from functools import lru_cache
from pathlib import Path
from typing import Optional, Tuple, List

from raksh_path.config import DATA_DIR

PILOT_REGION_ID = "rudraprayag"
NH107_CORRIDOR_BUFFER_M = 250.0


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


def resolve_report_region(
    requested_region_id: Optional[str],
    lat: Optional[float],
    lon: Optional[float],
    corridor: Optional[str] = None,
) -> str:
    """
    Maps NH107 pilot corridor reports to 'rudraprayag' using nh107_review.geojson.
    Rejects reports explicitly claiming NH107/rudraprayag when coordinates are outside the corridor.
    Never silently assigns out-of-corridor reports to 'rudraprayag'.
    """
    req = (requested_region_id or "").strip().lower()
    corr = (corridor or "").strip().upper()
    wants_pilot = corr == "NH107" or req in ("nh107", PILOT_REGION_ID)

    if lat is None or lon is None:
        if wants_pilot:
            raise ValueError(
                f"Coordinates (lat, lon) are required to verify membership in the NH107 corridor ('{PILOT_REGION_ID}')."
            )
        return req or "prayagraj"

    in_corridor = is_within_nh107_corridor(float(lat), float(lon))
    if in_corridor and (wants_pilot or req == ""):
        return PILOT_REGION_ID
    if wants_pilot and not in_corridor:
        raise ValueError(
            f"Coordinates ({lat}, {lon}) are outside the NH107 pilot corridor "
            f"(>{NH107_CORRIDOR_BUFFER_M:.0f}m from geometry); cannot assign to region '{PILOT_REGION_ID}'."
        )
    if req == "prayagraj" and in_corridor:
        return PILOT_REGION_ID
    return req or "prayagraj"
