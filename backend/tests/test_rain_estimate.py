import asyncio
import unittest
from datetime import datetime
from unittest.mock import patch, Mock

from raksh_path.core import rain_estimate as r


class RainTests(unittest.TestCase):
    def setUp(self):
        self.model = Mock()
        self.model.feature_names_in_ = [str(i) for i in range(14)]
        self.model.predict.return_value = [1.25]
        self.data = dict(features={str(i):i for i in reversed(range(14))},
                         date_ist=datetime.now(r.IST).date().isoformat(), source="test")

    def run_estimate(self):
        return r.estimate(self.model, self.data, 27, 78)

    def test_order(self):
        self.assertEqual(self.run_estimate()["daily_rain_estimate_mm"], 1.25)
        self.assertEqual(list(self.model.predict.call_args.args[0].columns), self.model.feature_names_in_)

    def test_missing(self):
        del self.data["features"]["0"]
        self.assertRaises(ValueError, self.run_estimate)

    def test_nan(self):
        self.data["features"]["2"] = float("nan")
        self.assertRaises(ValueError, self.run_estimate)

    def test_negative(self):
        self.model.predict.return_value = [-1]
        result = self.run_estimate()
        self.assertTrue(result["clipped_to_zero"])
        self.assertEqual(result["daily_rain_estimate_mm"], 0)

    def test_invalid_gps(self):
        with self.assertRaises(ValueError):
            asyncio.run(r.predict_point(95, 80))

    def test_stale(self):
        self.data["date_ist"] = "2000-01-01"
        with patch.object(r, "load_local", return_value=self.model), patch.object(
                r, "fetch_features", return_value=self.data), self.assertRaises(ValueError):
            asyncio.run(r.predict_point(27, 78))

    def test_coords(self):
        with patch.object(r, "load_local", return_value=self.model), patch.object(
                r, "fetch_features", return_value=self.data) as lookup:
            result = asyncio.run(r.predict_point(19, 73))
            lookup.assert_awaited_once_with(19, 73)
            self.assertEqual(result["status"], "available")
