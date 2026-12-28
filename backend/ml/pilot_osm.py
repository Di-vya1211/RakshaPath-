"""Collect a review layer for Guptkashi, Sonprayag and Gaurikund. No routing."""
import argparse
import json
import math
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

URL = "https://overpass-api.de/api/interpreter"
# Broad search window only, not an administrative or corridor boundary.
BOX = (30.47, 78.92, 30.69, 79.14)
BBOX = ",".join(map(str, BOX))
QUERY = f"""[out:json][timeout:60];
(
  node["place"]["name"]({BBOX});
  way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|service|road|construction|motorway)(_link)?$"]({BBOX});
);
out body geom;"""
ALIASES = {
    "Guptkashi": {"guptkashi", "guptakashi", "guptkasi", "guptakasi", "गुप्तकाशी"},
    "Sonprayag": {"sonprayag", "sonaprayag", "सोनप्रयाग"},
    "Gaurikund": {"gaurikund", "gaurikunda", "गौरीकुंड", "गौरीकुण्ड"},
}
CREDIT = "© OpenStreetMap contributors, ODbL https://www.openstreetmap.org/copyright"


def point(d):
    lat, lon = d.get("lat"), d.get("lon")
    if not all(type(v) in (float, int) and math.isfinite(v) for v in (lat, lon)):
        raise ValueError("Missing or invalid coordinate")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("Coordinate outside Earth bounds")
    return [lon, lat]


def inside(p):
    return BOX[0] <= p[1] <= BOX[2] and BOX[1] <= p[0] <= BOX[3]


def convert(data):
    if "remark" in data:
        raise ValueError("Incomplete Overpass response: " + str(data["remark"])[:200])
    stamp = data["osm3s"]["timestamp_osm_base"]
    if datetime.fromisoformat(stamp.replace("Z", "+00:00")).tzinfo is None:
        raise ValueError("Missing source timezone")
    features, seen = [], set()
    matches = {k: [] for k in ALIASES}
    for obj in data["elements"]:
        kind, tags = obj["type"], obj.get("tags", {})
        key = f'{kind}/{obj["id"]}'
        if key in seen:
            raise ValueError("Repeated OSM ID " + key)
        seen.add(key)
        props = {"osm_id": key, "tags": tags}
        if kind == "node" and "place" in tags:
            coords = point(obj)
            if not inside(coords):
                continue
            names = {re.sub(r"[\s-]+", "", n.casefold()) for field in
                     ("name", "name:en", "name:hi", "alt_name")
                     for n in tags.get(field, "").split(";")}
            for label, variants in ALIASES.items():
                if names & variants:
                    matches[label].append(key)
            shape = "Point"
        elif kind == "way" and "highway" in tags and tags.get("area") != "yes":
            coords = [point(p) for p in obj["geometry"]]
            if len(coords) != len(obj["nodes"]) or len(set(map(tuple, coords))) < 2:
                raise ValueError("Broken road geometry " + key)
            if not any(map(inside, coords)):
                continue
            props.update(node_ids=obj["nodes"], road_status="UNKNOWN",
                         access_verified=False, corridor_confirmed=False)
            shape = "LineString"
        else:
            continue
        features.append(dict(type="Feature", id=key, properties=props,
                             geometry=dict(type=shape, coordinates=coords)))
    if not any(f["geometry"]["type"] == "LineString" for f in features):
        raise ValueError("No road candidates in the pilot window")
    return dict(type="FeatureCollection", attribution=CREDIT, osm_base_time=stamp,
                review_only=True, anchor_candidates=matches, features=features)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, help="Raw Overpass JSON for offline replay")
    parser.add_argument("--out", type=Path, default=Path.home() / "RakshaPath-Pilot")
    args = parser.parse_args()
    if args.input:
        raw = args.input.read_bytes()
    else:
        print("Downloading candidate map data from OpenStreetMap via Overpass...")
        req = Request(URL, data=urlencode({"data": QUERY}).encode(),
                      headers={"User-Agent": "RakshaPath-PilotReview/1.0"})
        with urlopen(req, timeout=95) as response:
            raw = response.read()
    layer = convert(json.loads(raw))
    folder = args.out / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    folder.mkdir(parents=True, exist_ok=False)
    (folder / "source.json").write_bytes(raw)
    (folder / "review.geojson").write_text(json.dumps(layer, allow_nan=False), encoding="utf-8")
    print("OSM snapshot:", layer["osm_base_time"])
    print("Road candidates:", sum(f["geometry"]["type"] == "LineString" for f in layer["features"]))
    for name, ids in layer["anchor_candidates"].items():
        print(name, ", ".join(ids) or "MISSING", "- manual review required")
    print("All roads UNKNOWN. No route, verified access or dispatch guidance.")
    print("Saved:", folder)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        sys.exit(f"Collection failed ({type(exc).__name__}): {exc}")
