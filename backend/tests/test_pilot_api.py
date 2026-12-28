import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import httpx
import asyncio
from raksh_path.api.ml_routes import preview


class PilotAPI(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(os.environ, RAKSHAPATH_PILOT_DIR=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.sid = "NH107-" + "a"*20
        self.p = dict(segment_id=self.sid, status="UNKNOWN", preview_only=True,
                      dispatch_allowed=False, leg="Sonprayag-Gaurikund", length_m=120)
        self.f = dict(id=self.sid, properties=self.p, geometry=dict(
            type="LineString", coordinates=[[79,30.5],[79,30.501]]))
        self.doc = dict(review_only=True, type="FeatureCollection",
                        osm_base_time="2026-01-01T00:00:00Z", features=[self.f])
        self.file = self.root/"nh107_review.geojson"
        self.file.write_text(json.dumps(self.doc))
        self.path = self.root/"nh107_context_20260101T000000000000Z.json"

    def snapshot(self, hours=1, sid=None):
        t = datetime.now(timezone.utc)-timedelta(hours=hours)
        r = dict(self.p, segment_id=sid or self.sid, midpoint_lon_lat=[79,30.5005],
                 weather=dict(status="available", grid_lat=30.5, grid_lon=79, grid_km=0,
                              precipitation_mm=3, snowfall_cm=0, peak_sampled_wind_kmh=2,
                              peak_gust_kmh=10),
                 terrain=dict(status="available", slope_deg=5, elevation_m=1234, local_relief_m=3))
        self.path.write_text(json.dumps(dict(review_only=True, osm_base_time=self.doc["osm_base_time"],
            segments=[r], requested_utc=t.isoformat(), start_ist=t.isoformat(),
            end_ist=(t+timedelta(hours=6)).isoformat())))

    def get(self, suffix=""):
        async def request():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=preview),
                                         base_url="http://localhost") as client:
                return await client.get("/api/ml/corridor"+suffix)
        return asyncio.run(request())

    def test_summary(self):
        self.snapshot()
        r = self.get()
        self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertEqual(r.json()["weather_available"], 1)
        self.assertEqual(r.json()["unknown_count"], 1)

    def test_map(self):
        r = self.get("/segments").json()
        self.assertEqual(r["context"]["status"], "missing")
        self.assertEqual(r["features"][0]["geometry"], self.f["geometry"])
        self.assertFalse(r["features"][0]["properties"]["dispatch_allowed"])

    def test_expiry(self):
        self.snapshot(7)
        p = self.get("/segments/"+self.sid).json()["properties"]
        self.assertEqual(p["weather"], {"status":"expired"})
        self.assertEqual(p["terrain"]["status"], "available")
        self.assertEqual(p["status"], "UNKNOWN")

    def test_unknown_segment(self):
        self.assertEqual(self.get("/segments/missing").status_code, 404)

    def test_missing_file(self):
        self.file.unlink()
        self.assertEqual(self.get().status_code, 503)

    def test_mismatch(self):
        self.snapshot(sid="wrong")
        self.assertEqual(self.get().json()["context"]["status"], "invalid")

    def test_invalid_newest(self):
        self.snapshot()
        (self.root/"nh107_context_20260102T000000000000Z.json").write_text("{")
        self.assertEqual(self.get().json()["weather_available"], 0)

    def test_reject_open(self):
        self.p["status"] = "OPEN"
        self.file.write_text(json.dumps(self.doc))
        self.assertEqual(self.get().status_code, 503)
