"""Retrospective daily rain experiment only. No flood or routing decisions.
Fixed selection by 2024 MAE. No tuning or model selection on 2025.
"""
from pathlib import Path
import json
import platform
import tempfile
from rain_experiment import COLS, KEYS, prepare
import numpy as np
import pandas as pd
import joblib
import sklearn
from sklearn.ensemble import HistGradientBoostingRegressor

BASE = Path(__file__).resolve().parent


def holdout(data):
    x = data[KEYS + COLS].copy()
    x["date_ist"] = pd.to_datetime(x.date_ist, format="%Y-%m-%d")
    x = x.loc[x.date_ist.dt.year == 2025].sort_values(KEYS).copy()
    if x.empty or x.duplicated(KEYS).any() or x[KEYS].isna().any().any():
        raise ValueError("Missing or duplicate 2025 keys")
    if not np.isfinite(x[COLS].to_numpy(dtype=float)).all() or (x.rain_sum_lag1 < 0).any():
        raise ValueError("Invalid 2025 inputs")
    # Next day's lag is today's total. Never use it as an input.
    group = x.groupby("location_id")
    x["rain_mm"] = group.rain_sum_lag1.shift(-1)
    contiguous = group.date_ist.shift(-1) - x.date_ist == pd.Timedelta(days=1)
    result = x.loc[contiguous].copy()
    if result.empty:
        raise ValueError("No consecutive dates in 2025")
    return result


def metrics(y, pred):
    err = pred-y
    return {"MAE_mm":float(np.abs(err).mean()), "RMSE_mm":float(np.sqrt(np.mean(err**2))),
            "bias_mm":float(err.mean())}


def main():
    data = pd.read_csv(BASE/"datasets/processed/features_v1/complete_features.csv")
    train = prepare(data)
    if set(train.date_ist.dt.year) != {2023, 2024}:
        raise ValueError("Expected both training years")
    model = HistGradientBoostingRegressor(max_iter=100, max_leaf_nodes=15,
        min_samples_leaf=40, random_state=42, early_stopping=False)
    model.fit(train[COLS], train.rain_mm)
    test = holdout(data)
    y = test.rain_mm.to_numpy()
    pred = model.predict(test[COLS])
    prev = test.rain_sum_lag1.to_numpy()
    report = dict(task="Historical daily rain_sum in mm, research only",
        selection="Lowest 2024 MAE among Step 9 methods", train_years=[2023,2024],
        train_rows=len(train), test_year=2025, test_rows=len(test),
        sites=test.location_id.nunique(), seen_sites=len(set(train.location_id)&set(test.location_id)),
        previous_day=metrics(y,prev), gradient_boosting=metrics(y,pred),
        features=COLS, sklearn=sklearn.__version__, python=platform.python_version())
    out = BASE/"models/rain_research_v1"
    out.mkdir(parents=True,exist_ok=True)
    (out/".gitignore").write_text("*\n", encoding="utf-8")
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        path = Path(tmp)/"rain_model.joblib"
        joblib.dump(model,path,compress=3)
        # Read only the file just produced locally.
        restored = joblib.load(path)
        np.testing.assert_allclose(restored.predict(test[COLS]),pred,rtol=0,atol=0)
        path.replace(out/path.name)
    report["reload_check"]="PASS"
    (out/"metrics.json").write_text(json.dumps(report,indent=2,allow_nan=False),encoding="utf-8")
    by_site = test[KEYS+["rain_mm"]].copy()
    by_site["absolute_error_mm"] = abs(pred-y)
    by_site["previous_day_error_mm"] = abs(prev-y)
    by_site.groupby("location_id").agg(rows=("rain_mm","size"),
        MAE_mm=("absolute_error_mm","mean"), previous_MAE_mm=("previous_day_error_mm","mean")
        ).to_csv(out/"by_site.csv")
    print("2023-24 training",len(train),"| 2025 test",len(test),"| sites",report["sites"])
    print(pd.DataFrame({k:report[k] for k in ["previous_day","gradient_boosting"]}).T.round(3))
    print("Reload check PASS | Saved to",out)
    print("Research only. No flood or road prediction.")


if __name__ == "__main__":
    main()
