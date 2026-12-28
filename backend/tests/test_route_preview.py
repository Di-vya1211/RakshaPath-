import unittest
from unittest.mock import Mock, patch
from raksh_path.core import route_alerts as alerts


class PreviewTests(unittest.TestCase):
    def evaluate(self, mode, measurements):
        manager = Mock(mode=mode)
        manager.allows_synthetic.return_value = mode in ("simulation", "hybrid")
        router = Mock(region_id="agra")
        router.G.edges.return_value = [("a", "b", 0, {"name": "Test Road"})]
        model = Mock()
        model.predict_edge_flood.return_value = (0.31, 0.9)
        with patch.multiple(alerts, mode_manager=manager, router=router,
                            get_sensor_observations=Mock(return_value=measurements),
                            get_field_reports=Mock(return_value=[]), flood_model=model,
                            get_scenario_conditions_at_time=Mock(return_value=(78, 197, 1.4))):
            result = alerts.evaluate_predictive_route_alerts("agra")
        return result, model

    def test_mixed_and_demo(self):
        rain = [{"rainfall_mm_h": 0.0, "is_synthetic": False}]
        for mode, inputs in [("hybrid", rain), ("hybrid", []), ("simulation", [])]:
            with self.subTest(mode=mode, inputs=inputs):
                result, _ = self.evaluate(mode, inputs)
                row = result["alerts"][0]
                self.assertTrue(row["is_synthetic"])
                self.assertEqual(row["evidence_tier"], "scenario_preview")
                self.assertIsNone(row["recommended_alternative_route"])
                self.assertEqual(result["data_sufficiency"], "demo_only")

    def test_live_or_unknown(self):
        for mode in ("live", "unknown"):
            with self.subTest(mode=mode):
                result, model = self.evaluate(mode, [{"rainfall_mm_h": 3}])
                model.predict_edge_flood.assert_not_called()
                self.assertEqual(result["alerts"], [])
                self.assertEqual(result["data_sufficiency"], "insufficient")
