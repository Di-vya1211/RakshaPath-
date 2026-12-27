"""Offline review only. Run from project root with python backend/ml/label_review.py.
Read review_queue.csv. Only after checking source, city boundary and IST date,
record decisions in datasets/raw/verified_city_days.csv using Notebook 10 columns.
1 = documented flooding under the chosen definition. 0 = monitored clear city-day.
Skip unknowns. Keep a representative sampling plan separate from news leads.
"""
import csv
import math
from pathlib import Path
from datetime import date

BASE = Path(__file__).resolve().parent / "datasets"
LEADS = {
    "2024-07-08": "mumbai-heaviest-rain-in-24-hours-in-5-years-train-bus-services-hit-schools-closed-9439703/",
    "2025-08-18": "heavy-rain-cripples-mumbai-traffic-goes-haywire-as-subways-roads-closed-10197631/lite/",
}


def rows(path, required):
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        missing = set(required.split()) - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"{path.name} missing columns {missing}")
        for row in reader:
            yield {k: (v or "").strip() for k, v in row.items() if k}


def key(row):
    day = date.fromisoformat(row["date_ist"])
    loc = str(int(row["location_id"].removesuffix(".0")))
    if not 2023 <= day.year <= 2025:
        raise ValueError(f"Date outside 2023-25: {day}")
    return loc, day.isoformat()


def run(base=BASE):
    proc = base / "processed"
    sites = {r["location_id"]: r["city"] for r in rows(base/"india_locations.csv", "location_id city")}
    features = set()
    for row in rows(proc/"features_v1/complete_features.csv", "location_id date_ist"):
        k = key(row)
        values = [v for name, v in row.items() if name not in ("location_id", "date_ist")]
        if (k in features or k[0] not in sites or len(values) != 14
                or not all(math.isfinite(float(v)) for v in values)):
            raise ValueError(f"Check feature data at {k}")
        features.add(k)
    if not features:
        raise ValueError("Empty feature file")
    labels = {}
    raw = base/"raw/verified_city_days.csv"
    if raw.is_file():
        for row in rows(raw, "location_id date_ist flood source_ref reviewer"):
            k = key(row)
            if (k in labels or k[0] not in sites or row["flood"] not in ("0", "1")
                    or not row["source_ref"] or not row["reviewer"]):
                raise ValueError(f"Check duplicate or invalid label at {k}")
            labels[k] = int(row["flood"])
    leads = {}
    path = proc/"regional_v1/reports_to_check.csv"
    if path.is_file():
        for row in rows(path, "location_id date_ist city scope source_url"):
            k = key(row)
            if not row["city"] or sites.get(k[0], "").casefold() != row["city"].casefold():
                raise ValueError(f"City mismatch at {k}")
            leads.setdefault(k, set()).add((row["scope"], row["source_url"]))
    else:
        print("Notebook 11 reports_to_check.csv missing. Only bundled leads available.")
    for loc, city in sites.items():
        if city == "Mumbai":
            for day, slug in LEADS.items():
                leads.setdefault((loc, day), set()).add(("city_report", "https://indianexpress.com/article/cities/mumbai/"+slug))
    out = proc/"label_review_v1"
    out.mkdir(exist_ok=True, parents=True)
    with (out/"review_queue.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["location_id","date_ist","city","scope","source_url","features_available","existing_label"])
        for k in sorted(leads, key=lambda x: x[1]):
            for scope, url in sorted(leads[k]):
                writer.writerow([*k, sites[k[0]], scope, url, k in features, labels.get(k, "")])
    print("Feature rows", len(features), "| Locations", len({k[0] for k in features}))
    print("Candidate city-days", len(leads), "| Candidates with features", len(features & leads.keys()))
    print("Existing labels", len(labels), "| Outside feature history", len(labels.keys()-features))
    ready = True
    for period, test in [("2023-24 train", False), ("2025 holdout", True)]:
        y = [v for k,v in labels.items() if k in features and k[1].startswith("2025") == test]
        print(period, "| Flood", y.count(1), "| Monitored clear", y.count(0))
        ready &= set(y) == {0, 1}
    print("Review sampling and evidence before training" if ready else "TRAINING PAUSED - need both classes in both periods")
    print("Review only. Labels unchanged.", out/"review_queue.csv")


if __name__ == "__main__":
    run()
