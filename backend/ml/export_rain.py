"""Run from backend with python -m ml.export_rain. Use your own locally trained model only.
Research export, specifically for the numeric sklearn model from save_rain_model.py.
Export uses sklearn internals. Check equivalence again whenever sklearn changes.
"""
import json
import os
os.environ.setdefault("OMP_NUM_THREADS", "2")
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import HistGradientBoostingRegressor
from raksh_path.core.rain_estimate import load_local, ARTIFACTS
from raksh_path.core.portable_rain import raw_prediction, validate


def convert(model):
    if (type(model) is not HistGradientBoostingRegressor or model.loss != "squared_error"
            or model._baseline_prediction.size != 1):
        raise ValueError("Unsupported model")
    trees = []
    for stage in model._predictors:
        if len(stage) != 1:
            raise ValueError("Expected a single outcome")
        tree = []
        for n in stage[0].nodes:
            if n["is_leaf"]:
                tree.append([float(n["value"])])
            elif n["is_categorical"]:
                raise ValueError("Categorical splits not supported")
            else:
                tree.append([int(n["feature_idx"]), float(n["num_threshold"]),
                             int(n["left"]), int(n["right"])])
        trees.append(tree)
    return validate(dict(format="rakshapath-rain-numeric-v1", sklearn=sklearn.__version__,
                         task="Research daily rain in mm. Clip negative estimates to zero.",
                         features=list(model.feature_names_in_), trees=trees,
                         baseline=float(model._baseline_prediction.item())))


def main():
    model = load_local()
    doc = convert(model)
    root = Path(__file__).resolve().parent
    df = pd.read_csv(root/"datasets/processed/features_v1/complete_features.csv")
    if df.empty or df.duplicated(["location_id","date_ist"]).any():
        raise ValueError("Missing or duplicate data")
    frame = df[doc["features"]].astype(float)
    if not np.isfinite(frame.to_numpy()).all():
        raise ValueError("Invalid feature data")
    expected = model.predict(frame)
    target = ARTIFACTS/"rain_portable_v1.json"
    with tempfile.TemporaryDirectory(dir=ARTIFACTS) as tmp:
        file = Path(tmp)/target.name
        file.write_text(json.dumps(doc,allow_nan=False,separators=(",",":")),encoding="utf-8")
        check = validate(json.loads(file.read_text(encoding="utf-8")))
        actual = np.array([raw_prediction(check,dict(zip(check["features"],row)))
                           for row in frame.itertuples(index=False,name=None)])
        np.testing.assert_allclose(actual,expected,atol=1e-9,rtol=0,equal_nan=False)
        file.replace(target)
    print("Export parity PASS | rows",len(frame),"| sites",df.location_id.nunique())
    print("Trees",len(doc["trees"]),"| Max absolute difference (mm)",np.max(np.abs(actual-expected)))
    print("Saved",target)
    print("Export check only. Existing API and model unchanged.")


if __name__ == "__main__":
    main()
