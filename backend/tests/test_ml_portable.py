import unittest
from datetime import datetime
from unittest.mock import patch
from fastapi.testclient import TestClient
from raksh_path.api import ml_routes as api
from raksh_path.core import portable_rain as rain


class PortableTests(unittest.TestCase):
    def setUp(self):
        api._model.cache_clear()
        self.addCleanup(api._model.cache_clear)
        self.client = TestClient(api.preview)
        self.addCleanup(self.client.close)

    def test_absent_artifact(self):
        with patch.object(rain, "load_local", side_effect=FileNotFoundError):
            self.assertEqual(self.client.get("/api/ml/health").status_code, 503)

    def test_bad_tree(self):
        doc = dict(format="rakshapath-rain-numeric-v1",baseline=1,
                   features=list("abcdefghijklmn"),trees=[[[0,1,0,0]]])
        self.assertRaises(ValueError, rain.validate, doc)

    def test_clipping(self):
        doc = dict(features=["x"],trees=[[[-1.0]]],baseline=0)
        data = dict(features={"x":1}, source="fixture", date_ist="2025-01-01")
        self.assertTrue(rain.estimate(doc,data,1,2)["clipped_to_zero"])

    def test_endpoint(self):
        doc = dict(features=["x"],trees=[[[0,1,1,2],[0.25],[1.0]]],baseline=0)
        data = dict(features={"x":1},source="fixture",date_ist=datetime.now(api.features.IST).date().isoformat())
        with patch.object(rain,"load_local",return_value=doc), patch.object(
                api.features,"fetch_features",return_value=data):
            result = self.client.post("/api/ml/rainfall",json={"lat":27.1,"lon":78.1}).json()
            self.assertEqual(result["inference_backend"],"portable_json")
            self.assertEqual(result["daily_rain_estimate_mm"],0.25)
