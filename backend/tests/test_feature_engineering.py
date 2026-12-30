import unittest
from datetime import date,timedelta
from raksh_path.core.feature_engineering import DAILY, UNITS, grid, parse_payload


class FeatureTests(unittest.TestCase):
    def setUp(self):
        self.day=date(2024,3,1)
        self.d={k:list(range(1,15))+[999] for k in DAILY}
        self.d['time']=[(self.day-timedelta(days=i)).isoformat() for i in range(14,-1,-1)]
        self.w=dict(utc_offset_seconds=19800,daily_units=UNITS.copy(),daily=self.d)
        self.t=dict(elevation=[0,100,200]*3)

    def run_case(self):
        return parse_payload(self.day,self.w,self.t)

    def test_no_today(self):
        x=self.run_case()
        self.assertEqual(len(x),14)
        self.assertEqual(x['rain_sum_lag1'],14)
        self.assertEqual(x['rain_prev_3d_mm'],39)
        self.assertEqual(x['rain_prev_14d_mm'],105)
        self.assertEqual(x['slope_deg'],45)

    def test_missing(self):
        self.d['rain_sum'][0]=None
        self.assertRaises(ValueError,self.run_case)

    def test_zero(self):
        self.d['rain_sum']=[0]*15
        self.assertEqual(self.run_case()['rain_prev_7d_mm'],0)

    def test_dates(self):
        self.d['time'][0]=self.d['time'][1]
        self.assertRaises(ValueError,self.run_case)

    def test_units(self):
        self.w['daily_units']['rain_sum']='inch'
        self.assertRaises(ValueError,self.run_case)

    def test_time_zone(self):
        self.w['utc_offset_seconds']=0
        self.assertRaises(ValueError,self.run_case)

    def test_bad_grid(self):
        self.t['elevation'][0]=float('nan')
        self.assertRaises(ValueError,self.run_case)

    def test_gps(self):
        self.assertRaises(ValueError,grid,99,78)
        self.assertEqual(len(grid(27,78)['latitude'].split(',')),9)
