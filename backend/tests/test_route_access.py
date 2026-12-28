import unittest
from raksh_path.core.route_preview import route_preview


class RouteAccess(unittest.TestCase):
    def setUp(self):
        self.a = dict(total_distance_km=6.07, total_duration_minutes=7.3,
                      coordinates=[[78.005, 27.182], [78.032, 27.195]],
                      segments=[dict(is_passable=True, pass_probability=.999, water_depth_m=.033)])
        self.data = dict(primary_route=self.a, graph_source="city_road_network",
                         has_distinct_backup=True, backup_route=dict(self.a, total_distance_km=8.43))

    def preview(self):
        return route_preview(self.data, (27.1767, 78.0081), (27.1941, 78.0348))

    def test_unverified(self):
        result = self.preview()
        self.assertFalse(result["is_road_verified"])
        for key in ("safe_corridor", "shortest_naive"):
            self.assertIsNone(result[key]["is_fully_passable"])
            self.assertIsNone(result[key]["segments"][0]["is_passable"])
            self.assertIsNone(result[key]["segments"][0]["water_depth_m"])
        self.assertTrue(self.a["segments"][0]["is_passable"])

    def test_distance(self):
        self.assertEqual(self.preview()["comparison"]["distance_diff_km"], 2.36)
        self.data["backup_route"]["total_distance_km"] = 5
        self.assertEqual(self.preview()["comparison"]["distance_diff_km"], 1.07)

    def test_gaps(self):
        route = self.preview()["safe_corridor"]
        self.assertAlmostEqual(route["origin_gap_m"], 664, delta=4)
        self.assertAlmostEqual(route["destination_gap_m"], 295, delta=4)

    def test_no_backup(self):
        self.data["has_distinct_backup"] = False
        self.assertIsNone(self.preview()["comparison"]["distance_diff_km"])
        self.assertIsNone(self.preview()["shortest_naive"])

    def test_keep_flag(self):
        self.a["segments"][0]["is_passable"] = False
        self.assertFalse(self.preview()["safe_corridor"]["is_fully_passable"])
