"""Leave one location out, using fixed settings from Step 10.
Retrospective evaluation with historical weather estimates. No saved model changes.
Each test site is removed from fitting. Nearby cities may remain in training.
"""
from save_rain_model import BASE, holdout, prepare, COLS, metrics
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor


def main():
    raw = pd.read_csv(BASE/"datasets/processed/features_v1/complete_features.csv")
    sites = pd.read_csv(BASE/"datasets/india_locations.csv").set_index("location_id", verify_integrity=True)
    earlier, later = prepare(raw), holdout(raw)
    ids = sorted(later.location_id.unique())
    if len(ids) < 2 or set(ids) != set(earlier.location_id) or set(ids) != set(sites.index):
        raise ValueError("Check location IDs across features, years and india_locations.csv")
    parts = []
    scores = []
    for i, site in enumerate(ids, 1):
        train = earlier[earlier.location_id != site]
        test = later[later.location_id == site]
        if (set(train.location_id) & set(test.location_id) or
                train.date_ist.max() >= test.date_ist.min()):
            raise ValueError("Overlapping sites or dates")
        model = HistGradientBoostingRegressor(max_iter=100, max_leaf_nodes=15,
            min_samples_leaf=40, random_state=42, early_stopping=False)
        model.fit(train[COLS], train.rain_mm)
        y = test.rain_mm.to_numpy()
        baseline = test.rain_sum_lag1.to_numpy()
        estimate = np.maximum(0, model.predict(test[COLS]))
        if not np.isfinite(estimate).all():
            raise ValueError("Invalid predictions")
        parts.append(np.column_stack([y,baseline,estimate]))
        ref = metrics(y, baseline)
        score = metrics(y, estimate)
        city = sites.at[site,"city"]
        scores.append(dict(location_id=site,city=city,rows=len(y),
            previous_MAE_mm=ref["MAE_mm"], model_MAE_mm=score["MAE_mm"],
            gain_mm=ref["MAE_mm"]-score["MAE_mm"], model_RMSE_mm=score["RMSE_mm"],
            previous_RMSE_mm=ref["RMSE_mm"], bias_mm=score["bias_mm"]))
        print(f"{i}/{len(ids)} held out: {city}",flush=True)
    y, prev, pred = np.vstack(parts).T
    if len(y) != len(later):
        raise ValueError("Incomplete test coverage")
    summary = pd.DataFrame({"previous_day":metrics(y,prev),
                            "gradient_boosting":metrics(y,pred)}).T
    results = pd.DataFrame(scores)
    out = BASE/"datasets/processed/unseen_rain_v1"
    out.mkdir(parents=True,exist_ok=True)
    results.to_csv(out/"by_city.csv",index=False)
    summary.to_csv(out/"summary.csv",index_label="method")
    print(summary.round(3))
    print("2025 rows",len(y),"| Lower MAE at",int((results.gain_mm>0).sum()),"/",len(ids),"sites")
    print(results[results.city.isin(["Agra","Mumbai","Manali","Hathras"])].round(3).to_string(index=False))
    print("Results",out)
    print("Rainfall research only. Saved model unchanged.")

if __name__ == "__main__":
    main()
