import unittest
from unittest.mock import patch
from datetime import datetime
import httpx
from fastapi.testclient import TestClient
from raksh_path.api import ml_routes as api


class Routes(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(api.preview)
        self.addCleanup(self.client.close)
        self.point = {"lat":27.1767,"lon":78.0081}

    def post(self, route):
        return self.client.post("/api/ml/"+route, json=self.point)

    def test_health(self):
        with patch.object(api, "_model", return_value=(None,None)):
            r = self.client.get("/api/ml/health")
            self.assertEqual(r.json()["status"], "ready")
            self.assertEqual(r.headers["cache-control"], "no-store")

    def test_missing(self):
        with patch.object(api, "_model", side_effect=FileNotFoundError()):
            self.assertEqual(self.post("rainfall").status_code,503)
            self.assertEqual(self.client.get("/api/ml/health").status_code,503)

    def test_bad_gps(self):
        for lat in (95,True,"bad",None):
            self.point["lat"] = lat
            self.assertEqual(self.post("rainfall").status_code,422)

    def test_extra_field(self):
        self.point["risk_category"]="GREEN"
        self.assertEqual(self.post("terrain").status_code,422)

    def test_rain(self):
        with patch.object(api,"_model") as load, patch.object(api.features,"fetch_features") as f:
            load.return_value = (load, None)
            load.estimate.return_value = {"daily_rain_estimate_mm":0.0}
            f.return_value = {"date_ist":datetime.now(api.features.IST).date().isoformat()}
            self.assertEqual(self.post("rainfall").json()["daily_rain_estimate_mm"],0)
            f.assert_awaited_once_with(27.1767,78.0081)

    def test_stale(self):
        with patch.object(api,"_model",return_value=(None,None)), patch.object(
                api.features,"fetch_features",return_value={"date_ist":"2020-01-01"}):
            self.assertEqual(self.post("rainfall").status_code,502)

    def test_terrain(self):
        with patch.object(api,"_terrain",return_value={"elevation_m":170}):
            self.assertEqual(self.post("terrain").json()["elevation_m"],170)

    def test_weather_timeout(self):
        with patch.object(api,"_weather",side_effect=httpx.ReadTimeout("offline")):
            self.assertEqual(self.post("weather").status_code,504)

    def test_weather(self):
        with patch.object(api,"_weather",return_value={"status":"available"}):
            self.assertEqual(self.post("weather").status_code,200)

    def test_partial(self):
        with patch.object(api.regional,"regional_forecast",return_value={"status":"partial"}) as f:
            self.assertEqual(self.post("coastal").json()["status"],"partial")
            f.assert_awaited_once_with("coastal",27.1767,78.0081)

    def test_no_data(self):
        with patch.object(api.regional,"regional_forecast",return_value={"status":"unavailable"}):
            self.assertEqual(self.post("mountain").status_code,502)
