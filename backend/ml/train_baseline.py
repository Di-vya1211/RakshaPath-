"""Run from RakshaPath root. Research only. Uses existing human-reviewed labels.
Never imports leads. Keep 2025 outside training. No deployment or test-set scoring.
"""
from pathlib import Path
import argparse
import numpy as np
import pandas as pd

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--fit', action='store_true', help='Fit research logistic regression only after independent sampling review')
    opt = parser.parse_args()
    base = Path('backend/ml/datasets')
    keys = ['location_id', 'date_ist']
    def read(p):
        df = pd.read_csv(base/p, dtype=str, keep_default_na=False)
        for c in df:
            df[c] = df[c].str.strip()
        if df.duplicated(keys).any() or df.location_id.eq('').any():
            raise ValueError(f'Check duplicate or empty keys in {p}')
        df.date_ist = pd.to_datetime(df.date_ist, format='%Y-%m-%d', errors='raise')
        if not df.date_ist.dt.year.isin([2023,2024,2025]).all():
            raise ValueError('Invalid date or outside study period')
        return df
    x = read('processed/features_v1/complete_features.csv')
    cols = ['rain_sum_lag1','precipitation_sum_lag1','temperature_2m_min_lag1',
            'temperature_2m_max_lag1','wind_speed_10m_max_lag1','rain_prev_3d_mm',
            'rain_prev_7d_mm','rain_prev_14d_mm','rain_peak_prev_7d_mm','elevation_m',
            'slope_deg','local_relief_m','season_sin','season_cos']
    x = x[keys+cols].copy()
    x[cols] = x[cols].astype(float)
    if not np.isfinite(x[cols].values).all():
        raise ValueError('Nonfinite features')
    labels = read('raw/verified_city_days.csv')
    if (labels[['source_ref','reviewer']].eq('').any().any()
            or not labels.flood.isin(['0','1']).all()):
        raise ValueError('Use only independently verified outcomes with sources and reviewers')
    joined = labels[keys+['flood']].merge(x,on=keys,validate='one_to_one')
    if len(joined)!=len(labels):
        raise ValueError('Resolve labels outside feature coverage')
    train = joined[joined.date_ist.dt.year < 2025]
    test = joined[joined.date_ist.dt.year == 2025]
    for part, frame in [('2023-24',train),('2025 holdout',test)]:
        print(part,'flood',sum(frame.flood=='1'),'monitored clear',sum(frame.flood=='0'))
    if min(train.flood.nunique(), test.flood.nunique()) < 2:
        print('PAUSED: need both verified outcomes in each period.')
        return
    if not opt.fit:
        print('Both classes present. Review representativeness, event independence and sample size before fitting.')
        return
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    from sklearn.linear_model import LogisticRegression
    model = make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000))
    model.fit(train[cols],train.flood.astype(int))
    print('Research baseline fitted in memory only. Holdout not scored. No deployment.')
    return model

if __name__ == '__main__':
    main()
