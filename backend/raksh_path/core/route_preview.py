"""Public route geometry. No segment-level access evidence is supplied here."""
from math import radians, sin, cos, asin, sqrt


def _gap_m(point, requested):
    if point is None or None in requested:
        return None
    lon, lat = map(radians, point[:2])
    y, x = map(radians, map(float, requested))
    h = sin((lat-y)/2)**2 + cos(lat)*cos(y)*sin((lon-x)/2)**2
    return round(12742000 * asin(sqrt(min(1.0, h))), 1)


def route_preview(result, origin, destination):
    primary = result["primary_route"]
    backup = result.get("backup_route") if result.get("has_distinct_backup") else None
    graph = result.get("graph_source") or "unknown"

    def geometry(route):
        coords = route["coordinates"]
        segments = []
        for segment in route.get("segments", []):
            # Keep warnings, never promote a simulated pass to verified access.
            row = dict(segment)
            row.update(water_depth_m=None, pass_probability=None,
                       is_passable=False if row.get("is_passable") is False else None,
                       road_access_verified=False)
            segments.append(row)
        flagged = any(s["is_passable"] is False for s in segments)
        return {
            "coordinates": coords, "segments": segments,
            "total_distance_km": route["total_distance_km"],
            "estimated_transit_time_min": route["total_duration_minutes"],
            "origin_gap_m": _gap_m(coords[0] if coords else None, origin),
            "destination_gap_m": _gap_m(coords[-1] if coords else None, destination),
            "safety_grade": "UNVERIFIED", "average_risk_multiplier": None,
            "is_fully_passable": False if flagged else None,
            "status_reason": ("Route preview contains flagged segments. " if flagged else "")
                             + "Road access unverified. Do not use for dispatch.",
        }

    return {
        "graph_source": graph, "is_road_verified": False,
        "data_quality": "unverified_road_access", "preview_only": True,
        "both_routes_closed": None,
        "has_distinct_backup": bool(backup),
        "shared_crossings": result.get("shared_crossings", []),
        "shares_critical_crossing": result.get("shares_critical_crossing", False),
        "safe_corridor": geometry(primary),
        "shortest_naive": geometry(backup) if backup else None,
        "comparison": {
            "distance_diff_km": round(abs(primary["total_distance_km"] -
                                          backup["total_distance_km"]), 2) if backup else None,
            "risk_reduction_pct": None, "hazards_avoided_count": None,
        },
    }
