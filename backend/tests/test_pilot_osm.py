import unittest
from ml.pilot_osm import convert


class PilotTests(unittest.TestCase):
    def setUp(self):
        self.way = dict(type="way", id=1, tags={"highway": "primary", "access": "yes"},
                        nodes=[1, 2], geometry=[dict(lat=30.5, lon=79.0), dict(lat=30.6, lon=79.1)])
        self.data = dict(osm3s={"timestamp_osm_base": "2026-12-01T00:00:00Z"}, elements=[self.way])

    def test_unknown_even_with_access_tag(self):
        f = convert(self.data)["features"][0]
        self.assertEqual(f["geometry"]["coordinates"][0], [79.0, 30.5])
        self.assertEqual(f["properties"]["road_status"], "UNKNOWN")
        self.assertFalse(f["properties"]["access_verified"])
        self.assertFalse(f["properties"]["corridor_confirmed"])

    def test_missing_and_multiple_anchors(self):
        for i in (1, 2):
            self.data["elements"].append(dict(type="node", id=i, lat=30.55, lon=79,
                                              tags={"place": "village", "name": "Gupt Kashi"}))
        anchors = convert(self.data)["anchor_candidates"]
        self.assertEqual(len(anchors["Guptkashi"]), 2)
        self.assertEqual(anchors["Sonprayag"], [])

    def test_partial(self):
        self.data["remark"] = "timeout"
        self.assertRaises(ValueError, convert, self.data)

    def test_invalid_coordinate(self):
        self.way["geometry"][0]["lat"] = float("nan")
        self.assertRaises(ValueError, convert, self.data)

    def test_broken_geometry(self):
        self.way["nodes"].pop()
        self.assertRaises(ValueError, convert, self.data)

    def test_empty(self):
        self.data["elements"].clear()
        self.assertRaises(ValueError, convert, self.data)
