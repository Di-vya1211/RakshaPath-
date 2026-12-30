"""Offline rainfall experiment. No flood labels, road decisions or deployment.
Use daily rainfall in mm (rain_sum), not total precipitation. For date D,
the next calendar row's rain_sum_lag1 is D's rain. Join by site and date.
Historical model estimates are not live sensor measurements.
"""
from pathlib import Path
import os
os.environ.setdefault("OMP_NUM_THREADS", "2")
import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error

COLS = ("rain_sum_lag1 precipitation_sum_lag1 temperature_2m_min_lag1 "
        "temperature_2m_max_lag1 wind_speed_10m_max_lag1 rain_prev_3d_mm "
        "rain_prev_7d_mm rain_prev_14d_mm rain_peak_prev_7d_mm elevation_m "
        "slope_deg local_relief_m season_sin season_cos").split()
KEYS = ["location_id", "date_ist"]


def prepare(data):
    x = data[KEYS + COLS].copy()
    x["date_ist"] = pd.to_datetime(x.date_ist, format="%Y-%m-%d")
    x = x[x.date_ist.dt.year.isin([2023, 2024])].copy()
    if x.duplicated(KEYS).any() or x[KEYS].isna().any().any():
        raise ValueError("Check site and date keys")
    if not np.isfinite(x[COLS].to_numpy(dtype=float)).all() or (x.rain_sum_lag1 < 0).any():
        raise ValueError("Check numeric feature values")
    target = x[KEYS + ["rain_sum_lag1"]].rename(columns={"rain_sum_lag1":"rain_mm"})
    target["date_ist"] -= pd.Timedelta(days=1)
    pairs = x.merge(target, on=KEYS, validate="one_to_one")
    # No label from the validation year is used to build the training set.
    return pairs[pairs.date_ist.dt.year == (pairs.date_ist + pd.Timedelta(days=1)).dt.year]


def main():
    base = Path(__file__).resolve().parent
    data = pd.read_csv(base/"datasets/processed/features_v1/complete_features.csv")
    pairs = prepare(data)
    train = pairs[pairs.date_ist.dt.year == 2023]
    valid = pairs[pairs.date_ist.dt.year == 2024]
    if train.empty or valid.empty:
        raise ValueError("Both 2023 and 2024 are needed")
    print("Rainfall only. 2023 train",len(train),"2024 validation",len(valid),
          "sites",pairs.location_id.nunique())
    print("2025 excluded. No flood predictions.")
    result = []
    for name, model in [
        ("Previous day", None),
        ("Ridge", make_pipeline(StandardScaler(), Ridge(alpha=1))),
        ("Gradient boosting", HistGradientBoostingRegressor(max_iter=100,
          max_leaf_nodes=15, min_samples_leaf=40, random_state=42, early_stopping=False))]:
        if model is None:
            pred = valid.rain_sum_lag1.to_numpy()
        else:
            model.fit(train[COLS], train.rain_mm)
            pred = np.maximum(model.predict(valid[COLS]), 0)
        result.append(dict(method=name, MAE_mm=mean_absolute_error(valid.rain_mm,pred),
                           RMSE_mm=np.sqrt(mean_squared_error(valid.rain_mm,pred))))
    scores = pd.DataFrame(result)
    print(scores.round(3).to_string(index=False))
    out = base/"datasets/processed/rain_experiment_v1"
    out.mkdir(parents=True,exist_ok=True)
    scores.to_csv(out/"validation_2024.csv",index=False)


if __name__ == "__main__":
    main()
