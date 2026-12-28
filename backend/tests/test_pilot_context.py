import unittest
from datetime import datetime, timezone
from ml.pilot_context import midpoint, snapshot, window, WEATHER_FIELDS, WEATHER


class Context(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 1, 1, 23, 10, tzinfo=timezone.utc)
        self.layer = dict(review_only=True, osm_base_time="test", attribution="test", features=[
            dict(id="NH107-"+str(i), properties=dict(segment_id="NH107-"+str(i),
                 leg="example", status="UNKNOWN", preview_only=True, dispatch_allowed=False),
                 geometry=dict(type="LineString", coordinates=[[79,30.5],[79,30.502]]))
            for i in range(2)])
        times = [h.strftime("%Y-%m-%dT%H:%M") for h in window(self.now)[1]]
        self.rows = [dict(location_id=i, latitude=30.501, longitude=79, utc_offset_seconds=0,
                          hourly_units=WEATHER_FIELDS.copy(),
                          hourly=dict(time=times.copy(), **{k:[i]*6 for k in WEATHER_FIELDS}))
                     for i in range(2)]
        self.z = [100]*18

    def collect(self):
        def fake(url, params):
            return self.rows if url == WEATHER else {"elevation":self.z}
        return snapshot(self.layer, self.now, fake)["segments"]

    def test_midpoint(self):
        self.assertEqual(midpoint([[79,30.5],[79,30.501],[79,30.506]]), [79,30.503])

    def test_unknown_even_with_data(self):
        a,b = self.collect()
        self.assertEqual(a["weather"]["precipitation_mm"], 0)
        self.assertEqual(b["weather"]["precipitation_mm"], 6)
        self.assertEqual(b["status"], "UNKNOWN")
        self.assertFalse(b["dispatch_allowed"])

    def test_reordered(self):
        self.rows.reverse()
        self.assertTrue(all(r["weather"]["status"] == "unavailable" for r in self.collect()))

    def test_missing_hour(self):
        self.rows[0]["hourly"]["time"][0] = "old"
        a,b = self.collect()
        self.assertEqual(a["weather"]["status"], "unavailable")
        self.assertEqual(b["weather"]["status"], "available")

    def test_invalid_height(self):
        self.z[4] = None
        a,b = self.collect()
        self.assertEqual(a["terrain"]["status"], "unavailable")
        self.assertEqual(b["terrain"]["elevation_m"], 100)

    def test_network_loss(self):
        def fail(*args):
            raise TimeoutError
        r = snapshot(self.layer,self.now,fail)["segments"][0]
        self.assertEqual(r["terrain"]["status"], "unavailable")
        self.assertEqual(r["weather"]["status"], "unavailable")

    def test_duplicate(self):
        self.layer["features"] *= 2
        self.assertRaises(ValueError, self.collect)
