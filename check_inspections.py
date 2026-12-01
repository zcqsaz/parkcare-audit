"""Backtest a changing-table availability estimate against independent NYC Parks visits."""
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import pandas as pd
import requests
from sklearn.metrics import average_precision_score, brier_score_loss


ROOT = Path(__file__).resolve().parent
API = 'https://data.cityofnewyork.us/resource/'
SOURCES = {
    'rooms': ('yp6n-7jdy', 'inspectionid,csnumber,mw,isclosed,changingtablesam',
              "mw in ('W1','W2','W3')", 'inspectionid,csnumber,mw'),
    'visits': ('yg3y-7juh', 'inspection_id,prop_id,date,inspaddeddate',
               "date >= '2018-01-01T00:00:00' AND date < '2026-09-01T00:00:00'", 'inspection_id'),
}


def download(name):
    dataset, fields, where, order = SOURCES[name]
    dest = ROOT / (name+'.json.gz')
    if not dest.exists():
        rows = []
        session = requests.Session()
        while True:
            args = {'$select':fields,'$where':where,'$order':order,'$limit':20000,'$offset':len(rows)}
            res = session.get(API+dataset+'.json', params=args, timeout=70)
            res.raise_for_status()
            chunk = res.json()
            rows.extend(chunk)
            if len(chunk) < 20000:
                break
        dest.write_bytes(gzip.compress(json.dumps(rows,separators=(',',':')).encode(),mtime=0))
    with gzip.open(dest, 'rt', encoding='utf8') as f:
        return pd.DataFrame(json.load(f))


def prepare():
    with ThreadPoolExecutor(max_workers=2) as pool:
        rooms, visits = pool.map(download, ['rooms', 'visits'])
    rooms = rooms.rename(columns={'inspectionid':'inspection_id'})
    assert visits.inspection_id.is_unique
    merged = rooms.merge(visits, on='inspection_id', validate='many_to_one')
    key = ['inspection_id','csnumber','mw']
    merged = merged.drop_duplicates()
    assert not merged.duplicated(key).any()
    merged['date'] = pd.to_datetime(merged.date)
    merged['entered'] = pd.to_datetime(merged.inspaddeddate).fillna(merged.date)
    merged['quarter'] = merged.date.dt.quarter
    merged['site'] = merged.prop_id+'|'+merged.csnumber+'|'+merged.mw
    merged['open'] = merged.isclosed.map({'0':1., '1':0.})
    number = pd.to_numeric(merged.changingtablesam)
    merged['has_table'] = (number > 0).where(number.notna()).astype(float)
    # A closed room is unusable even when the inspector could not count its fixtures.
    merged['usable'] = merged.has_table.where(merged.open==1.,0.).where(merged.open.notna())
    return merged.sort_values(['date','inspection_id','site']).reset_index(drop=True)


def predict(data, start, end):
    cutoff = pd.Timestamp(start)
    past = data[(data.date < cutoff) & (data.entered < cutoff)].copy()
    future = data[(data.date >= cutoff) & (data.date < end) & data.usable.notna()].copy()
    valid_past = past[past.usable.notna()]
    city = valid_past.usable.mean()
    last = valid_past.groupby('site').usable.last()
    future['last_visit'] = future.site.map(.1+.8*last).fillna(city)
    per_site = valid_past.groupby('site').usable.agg(['sum','count'])
    future['pooled_visits'] = future.site.map((per_site['sum']+5*city)/(per_site['count']+5)).fillna(city)
    # A table is physical equipment. Opening depends on past seasonal closures.
    # Fit the two probabilities separately; freeze this snapshot for the entire test period.
    age = (cutoff-past.date).dt.days
    def stats(frame, weights, column, keys):
        tmp = frame.assign(w=weights, wy=weights*frame[column]).dropna(subset=[column])
        return tmp.groupby(keys)[['w','wy']].sum()

    weights = 2.**(-age/365.)
    opens = stats(past, weights, 'open', 'site')
    city_open = opens.wy.sum()/opens.w.sum()
    site_open = (opens.wy+5*city_open)/(opens.w+5)
    city_quarter = stats(past, weights, 'open','quarter')
    city_season = city_quarter.wy/city_quarter.w
    seasonal = stats(past,weights,'open',['site','quarter'])
    # Use the site's opening history and the citywide seasonal rate when a site has few visits.
    seasonal_prior = .5*future.site.map(site_open).fillna(city_open) + .5*future.quarter.map(city_season)
    quarter_keys = pd.MultiIndex.from_frame(future[['site','quarter']])
    quarterly = seasonal.reindex(quarter_keys, fill_value=0)
    future['open_estimate'] = (quarterly.wy.to_numpy()+4*seasonal_prior)/(quarterly.w.to_numpy()+4)
    tables = stats(past[past.open==1],(2.**(-age/540.))[past.open==1], 'has_table','site')
    city_table = tables.wy.sum()/tables.w.sum()
    table = (tables.wy+2*city_table)/(tables.w+2)
    future['opening_and_table'] = future.open_estimate * future.site.map(table).fillna(city_table)
    future['known_site'] = future.site.isin(per_site.index)
    methods = ('last_visit','pooled_visits','opening_and_table')
    scores = {}
    for method in methods:
        risk = 1.-future[method].to_numpy()
        failed = 1.-future.usable.to_numpy()
        # Average tied cut-off probabilities, instead of letting API row order decide.
        k = int(np.ceil(.2*len(risk)))
        threshold = np.sort(risk)[-k]
        above, ties = risk>threshold, risk==threshold
        selected_failures = failed[above].sum() + failed[ties].mean()*(k-above.sum())
        scores[method] = {'brier':float(brier_score_loss(failed,risk)),
                          'failure_average_precision':float(average_precision_score(failed,risk)),
                          'failure_precision_at_20pct':float(selected_failures/k),
                          'failure_recall_at_20pct':float(selected_failures/failed.sum())}
    # Pair bootstrap at park property level so repeated visits to the same park stay together.
    park_table = pd.DataFrame({'park':future.prop_id,'n':1})
    for method in methods:
        park_table[method] = (future[method]-future.usable)**2
    sums = park_table.groupby('park').sum()
    rng = np.random.default_rng(282611)
    draws = rng.multinomial(len(sums),np.full(len(sums),1/len(sums)),size=3000)
    ci = {}
    for control in methods[:2]:
        delta = draws @ (sums['opening_and_table']-sums[control]).to_numpy() / (draws @ sums.n.to_numpy())
        ci[control] = np.quantile(delta,[.025,.975]).tolist()
    result = {'start':start, 'end_exclusive':end,'fit_visits':len(valid_past),'holdout_visits':len(future),
              'distinct_room_ids':future.site.nunique(),'distinct_parks':future.prop_id.nunique(),
              'previously_seen_room_visits':int(future.known_site.sum()),'closed':int((future.open==0).sum()),
              'open_but_no_table':int(((future.open==1)&(future.has_table==0)).sum()),
              'usable':int(future.usable.sum()),'scores':scores,'paired_95_brier_change':ci}
    return result


if __name__ == '__main__':
    visits = prepare()
    periods = [('2024-01-01','2025-01-01'),('2025-01-01','2026-09-01')]
    summary = {'definition':'A specific NYC Parks women\'s restroom room was open at the field inspection and '
               'the inspector recorded one or more changing tables. Inspection-date outcome; condition or '
               'availability between inspections is unknown. The data cover sampled Parks facilities.',
               'rows_excluded_unobserved':int(visits.usable.isna().sum()),
               'sources':{k:{'dataset':v[0],'sha256':hashlib.sha256((ROOT/(k+'.json.gz')).read_bytes()).hexdigest()}
                          for k,v in SOURCES.items()},'holdouts':[predict(visits,a,b) for a,b in periods]}
    (ROOT/'validation.json').write_text(json.dumps(summary,indent=2,allow_nan=False),encoding='utf8')
    print(json.dumps(summary['holdouts'],indent=2),flush=True)
