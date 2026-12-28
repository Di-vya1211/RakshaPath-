"""One-off pilot review snapshot, never an access decision or a live alert."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
from urllib.error import HTTPError
from http.client import HTTPException

from ml.pilot_corridor import metres, point
from raksh_path.core.feature_engineering import ELEVATION, IST, WEATHER, grid, terrain
from raksh_path.core.regional_forecast import WEATHER_FIELDS, parse, window


def midpoint(coords):
    pts = [point(c) for c in coords]
    lengths = [metres(a, b) for a, b in zip(pts, pts[1:])]
    if not lengths or min(lengths) <= 0 or sum(lengths) > 1000.01:
        raise ValueError("Invalid pilot segment")
    left = sum(lengths) / 2
    for a, b, length in zip(pts, pts[1:], lengths):
        if left <= length:
            return [round(x+(y-x)*left/length, 7) for x, y in zip(a, b)]
        left -= length
    raise ValueError("No midpoint")


def fetch(url, params):
    with urlopen(url + "?" + urlencode(params, safe=","), timeout=30) as r:
        return json.load(r)


def batch(job, hours, get):
    kind, pts = job
    n = len(pts)
    try:
        if kind == "terrain":
            grids = [grid(lat, lon) for lon, lat in pts]
            params = {k: ",".join(g[k] for g in grids) for k in grids[0]}
            values = get(ELEVATION, params)["elevation"]
            if not isinstance(values, list) or len(values) != 9*n:
                raise ValueError("Elevation count mismatch")
            rows = [values[i:i+9] for i in range(0, len(values), 9)]
        else:
            rows = get(WEATHER, dict(latitude=",".join(str(p[1]) for p in pts),
                       longitude=",".join(str(p[0]) for p in pts), timezone="GMT",
                       forecast_days=2, hourly=",".join(WEATHER_FIELDS)))
            if isinstance(rows, dict) and n == 1:
                rows = [rows]
            if not isinstance(rows, list) or len(rows) != n or any(
                    r.get("location_id", 0) != i for i, r in enumerate(rows)):
                raise ValueError("Forecast count or order mismatch")
    except (OSError, HTTPException, KeyError, ValueError, TypeError, AttributeError) as exc:
        reason = f"HTTP {exc.code}" if isinstance(exc, HTTPError) else type(exc).__name__
        return [dict(status="unavailable", reason=reason) for _ in pts]
    result = []
    for row, (lon, lat) in zip(rows, pts):
        try:
            if kind == "terrain":
                item = dict(status="available", **terrain(row))
            else:
                item = parse(row, hours, lat, lon, False)
        except (TypeError, ValueError, KeyError, IndexError, AttributeError, OverflowError):
            item = dict(status="unavailable", reason="Invalid sample, time, grid or units")
        result.append(item)
    return result


def snapshot(layer, now, get=fetch):
    features = layer["features"]
    if layer.get("review_only") is not True or not 1 <= len(features) <= 200:
        raise ValueError("Expected a pilot review layer")
    seen, pts = set(), []
    for f in features:
        p = f["properties"]
        sid = p["segment_id"]
        if (sid in seen or sid != f["id"] or not sid.startswith("NH107-")
                or p["status"] != "UNKNOWN" or p["preview_only"] is not True
                or p["dispatch_allowed"] is not False or f["geometry"]["type"] != "LineString"):
            raise ValueError("Use the original nh107_review.geojson")
        seen.add(sid)
        pts.append(midpoint(f["geometry"]["coordinates"]))
    start, hours = window(now)
    kinds = ("weather", "terrain")
    jobs = [(k, pts[i:i+9]) for i in range(0, len(pts), 9) for k in kinds]
    samples = {k: [] for k in kinds}
    with ThreadPoolExecutor(max_workers=2) as pool:
        for (k, _), results in zip(jobs, pool.map(lambda job: batch(job, hours, get), jobs)):
            samples[k].extend(results)
    rows = []
    for i, f in enumerate(features):
        p = f["properties"]
        rows.append(dict(segment_id=f["id"], leg=p["leg"], midpoint_lon_lat=pts[i],
                         status="UNKNOWN", preview_only=True, dispatch_allowed=False,
                         weather=samples["weather"][i], terrain=samples["terrain"][i]))
    return dict(review_only=True, requested_utc=now.isoformat(),
                start_ist=start.astimezone(IST).isoformat(), end_ist=hours[-1].astimezone(IST).isoformat(),
                osm_base_time=layer["osm_base_time"], attribution=layer["attribution"],
                source="Open-Meteo forecast and Copernicus GLO-90 via Open-Meteo",
                note="Static snapshot. Multiple segments may share a grid. Terrain slope is not road grade.",
                segments=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("layer", type=Path)
    args = parser.parse_args()
    data = snapshot(json.loads(args.layer.read_text(encoding="utf-8")), datetime.now(timezone.utc))
    rows = data["segments"]
    target = args.layer.with_name(datetime.now(timezone.utc).strftime("nh107_context_%Y%m%dT%H%M%S%fZ.json"))
    with target.open("x", encoding="utf-8") as stream:
        json.dump(data, stream, allow_nan=False, indent=2)
    print("Forecast IST", data["start_ist"], "to", data["end_ist"])
    for key in ("weather", "terrain"):
        errors = [r[key]["reason"] for r in rows if r[key]["status"] != "available"]
        print(key, len(rows)-len(errors), "/", len(rows), "available", sorted(set(errors)))
    print("Distinct forecast grid points:", len({(w["grid_lat"], w["grid_lon"])
          for w in (r["weather"] for r in rows) if w["status"] == "available"}))
    print(len(rows), "UNKNOWN | review only")
    print("Saved", target)
