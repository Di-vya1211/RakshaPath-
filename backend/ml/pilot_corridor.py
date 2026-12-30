"""Extract NH107 geometry for manual review. Never a vehicle-routing graph."""
import argparse
from collections import defaultdict
import hashlib
import json
from math import asin, cos, isfinite, radians, sin, sqrt
from pathlib import Path

PLACES = ("Guptkashi", "Sonprayag", "Gaurikund")
MAX_GAP_M = 500  # Review cutoff for place-to-vertex matching, not GPS accuracy.


def metres(a, b):
    x, y, u, v = map(radians, (*a, *b))
    h = sin((v-y)/2)**2 + cos(y)*cos(v)*sin((u-x)/2)**2
    return 12742000 * asin(sqrt(min(h, 1)))


def point(xy):
    if len(xy) != 2 or not all(type(x) in (float, int) and isfinite(x) for x in xy):
        raise ValueError("Invalid geographic coordinate")
    if not (78.9 <= xy[0] <= 79.2 and 30.4 <= xy[1] <= 30.75):
        raise ValueError("Outside pilot area or reversed coordinates")
    return xy


def build(layer):
    nodes, ways, graph = {}, {}, defaultdict(set)
    features = {f["id"]: f for f in layer["features"]}
    if len(features) != len(layer["features"]):
        raise ValueError("Duplicate feature")
    for key, feature in features.items():
        props = feature["properties"]
        tags = props["tags"]
        if tags.get("ref") != "NH107" or tags.get("highway") != "trunk":
            continue
        ids, geom = props["node_ids"], feature["geometry"]
        if geom["type"] != "LineString" or len(ids) < 2 or len(ids) != len(geom["coordinates"]):
            raise ValueError("Broken way " + key)
        for n, xy in zip(ids, geom["coordinates"]):
            if nodes.setdefault(n, point(xy)) != xy:
                raise ValueError("Inconsistent OSM vertex")
        for a, b in zip(ids, ids[1:]):
            if a == b or b in graph[a] or not 0 < metres(nodes[a], nodes[b]) <= 1000:
                raise ValueError("Repeated, zero or long edge. Review geometry")
            graph[a].add(b)
            graph[b].add(a)
            ways[a, b] = ways[b, a] = key

    # Expected pilot snapshot is a simple chain. Never guess through forks.
    ends = [n for n in graph if len(graph[n]) == 1]
    if len(ends) != 2 or any(len(ns) > 2 for ns in graph.values()):
        raise ValueError("Disconnected or ambiguous NH107. Manual review required")
    chain = [ends[0]]
    while True:
        nxt = graph[chain[-1]] - set(chain[-2:])
        if not nxt:
            break
        chain.append(next(iter(nxt)))
    if len(chain) != len(nodes):
        raise ValueError("Disconnected NH107")
    anchors = {}
    for label in PLACES:
        matches = layer["anchor_candidates"][label]
        if len(matches) != 1:
            raise ValueError("Missing or ambiguous " + label)
        loc = point(features[matches[0]]["geometry"]["coordinates"])
        gap, vertex = min((metres(loc, xy), n) for n, xy in nodes.items())
        if gap > MAX_GAP_M:
            raise ValueError("Anchor too distant: " + label)
        anchors[label] = dict(place_id=matches[0], vertex=vertex, gap_m=round(gap, 1))
    start, mid, end = [chain.index(anchors[k]["vertex"]) for k in PLACES]
    if start > end:
        chain.reverse()
        start, mid, end = (len(chain)-1-i for i in (start, mid, end))
    if not start < mid < end:
        raise ValueError("Unexpected anchor order")

    rows = []
    for leg, lo, hi in zip(("Guptkashi-Sonprayag", "Sonprayag-Gaurikund"), (start, mid), (mid, end)):
        i = lo
        while i < hi:
            way = ways[chain[i], chain[i+1]]
            j, length = i, 0.0
            while j < hi and ways[chain[j], chain[j+1]] == way:
                step = metres(nodes[chain[j]], nodes[chain[j+1]])
                if length + step > 1000:
                    break
                length += step
                j += 1
            coords = [nodes[n] for n in chain[i:j+1]]
            digest = hashlib.sha256(json.dumps([way, chain[i:j+1], coords]).encode()).hexdigest()
            sid = "NH107-" + digest[:20]
            tags = features[way]["properties"]["tags"]
            props = dict(segment_id=sid, leg=leg, osm_way=way, start_node=chain[i],
                         end_node=chain[j], length_m=round(length, 2), osm_tags=tags,
                         bridge_tag=tags.get("bridge"), status="UNKNOWN",
                         verified_at=None, expires_at=None, verified_source=None,
                         preview_only=True, dispatch_allowed=False)
            rows.append(dict(type="Feature", id=sid, properties=props,
                             geometry=dict(type="LineString", coordinates=coords)))
            i = j
    return dict(type="FeatureCollection", features=rows, review_only=True,
                attribution=layer["attribution"], osm_base_time=layer["osm_base_time"],
                anchors=anchors, note="OSM geometry only. No road access or vehicle permission inferred.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("review", type=Path)
    args = parser.parse_args()
    out = build(json.loads(args.review.read_text(encoding="utf-8")))
    target = args.review.with_name("nh107_review.geojson")
    with target.open("x", encoding="utf-8") as stream:
        json.dump(out, stream, allow_nan=False)
    for k, v in out["anchors"].items():
        print(k, "nearest vertex gap (m):", v["gap_m"])
    rows = [f["properties"] for f in out["features"]]
    for leg in dict.fromkeys(r["leg"] for r in rows):
        part = [r for r in rows if r["leg"] == leg]
        print(leg, len(part), "segments,", round(sum(r["length_m"] for r in part)/1000, 2), "km")
    print(len(rows), "UNKNOWN | bridge=yes ways:", len({r["osm_way"] for r in rows if r["bridge_tag"] == "yes"}))
    print("Review only. Saved", target)


if __name__ == "__main__":
    main()
