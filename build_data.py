"""Build the ParkCare Audit web snapshot from the frozen NYC Parks inspections."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import gzip
import hashlib
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent
GEOGRAPHY = ROOT / 'geography.json.gz'
WEB_DATA = ROOT / 'web' / 'data.json'
BOROUGHS = {
    'X': 'Bronx', 'B': 'Brooklyn', 'M': 'Manhattan', 'Q': 'Queens', 'R': 'Staten Island',
}
SITE_SOURCES = {'mapped': 'buk3-3qpr', 'unmapped': 'xs5m-jrpm'}
BOUNDARY_SOURCE = 'gthc-hcne'


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def load_gzip(path):
    with gzip.open(path, 'rt', encoding='utf-8') as source:
        return json.load(source)


def load_inspections():
    validation = json.loads((ROOT / 'validation.json').read_text(encoding='utf-8'))
    for name, source in validation['sources'].items():
        path = ROOT / f'{name}.json.gz'
        if hashlib.sha256(path.read_bytes()).hexdigest() != source['sha256']:
            raise ValueError(f'{path.name} differs from the frozen validation input.')

    visits = {
        row['inspection_id']: row for row in load_gzip(ROOT / 'visits.json.gz')
    }
    history = defaultdict(dict)
    for row in load_gzip(ROOT / 'rooms.json.gz'):
        inspection = row['inspectionid']
        if inspection not in visits:
            continue
        visit = visits[inspection]
        key = visit['prop_id'], row['csnumber'], row['mw']
        closed = row.get('isclosed')
        tables = int(row['changingtablesam']) if 'changingtablesam' in row else None
        status = 'unknown'
        if closed == '1':
            status = 'closed'
        elif closed == '0' and tables is not None:
            status = 'with-table' if tables > 0 else 'no-table'
        opening = {'0': 'open', '1': 'closed'}.get(closed)
        observation = [visit['date'][:10], status, tables, inspection, opening]
        if history[key].setdefault(inspection, observation) != observation:
            raise ValueError(f'Conflicting room records for {key} in inspection {inspection}.')

    rooms = []
    for (area, station, room), observations in sorted(history.items()):
        ordered = sorted(observations.values(), key=lambda row: (row[0], int(row[3])),
                         reverse=True)
        day, status, tables, inspection, opening = ordered[0]
        rooms.append({
            'id': f'{area}|{station}|{room}', 'area': area, 'station': station, 'room': room,
            'date': day, 'status': status, 'tables': tables, 'inspectionId': inspection,
            'opening': opening, 'history': [record[:4] for record in ordered],
        })
    return rooms


def refresh_geography(area_ids):
    # These dependencies are required only when explicitly updating the geometry cache.
    import requests
    from requests.adapters import HTTPAdapter
    from shapely.geometry import MultiPolygon, mapping, shape
    from urllib3.util.retry import Retry

    def query(dataset, **params):
        url = f'https://data.cityofnewyork.us/resource/{dataset}.json'
        with requests.Session() as session:
            retries = Retry(total=4, backoff_factor=0.75, status_forcelist=(429, 500, 502, 503, 504))
            session.mount('https://', HTTPAdapter(max_retries=retries))
            response = session.get(url, params=params, timeout=(10, 75))
            response.raise_for_status()
            return response.json()

    def get_sites(group, ids):
        fields = ['prop_id', 'boro', 'prop_name', 'site_name', 'prop_location', 'site_location']
        if group == 'mapped':
            fields.append('multipolygon')
        escaped = ','.join("'" + id_.replace("'", "''") + "'" for id_ in ids)
        return query(SITE_SOURCES[group], **{
            '$where': f'prop_id in ({escaped})', '$select': ','.join(fields),
            '$order': 'prop_id, :id', '$limit': 10000,
        })

    with ThreadPoolExecutor(max_workers=4) as pool:
        boundary_rows = pool.submit(query, BOUNDARY_SOURCE, **{'$order': 'borocode', '$limit': 5})
        batches = [area_ids[start:start + 90] for start in range(0, len(area_ids), 90)]
        site_requests = [pool.submit(get_sites, group, batch)
                         for group in SITE_SOURCES for batch in batches]
        original_boundaries = boundary_rows.result()
        original_sites = [site for future in site_requests for site in future.result()]

    sites = {}
    for row in original_sites:
        id_ = row['prop_id']
        if id_ in sites:  # Prefer the first mapped match over unmapped records for the same ID.
            continue
        geometry = row.get('multipolygon')
        center = None
        if geometry:
            polygon = max(shape(geometry).geoms, key=lambda part: part.area)
            point = polygon.representative_point()
            center = [round(point.x, 5), round(point.y, 5)]
        sites[id_] = {
            'name': row.get('site_name') or row.get('prop_name') or id_,
            'park': row.get('prop_name') or '',
            'location': row.get('site_location') or row.get('prop_location') or '',
            'center': center,
        }

    borough_codes = {name: code for code, name in BOROUGHS.items()}
    boundaries = []
    for row in original_boundaries:
        polygons = [part.simplify(0.00022, preserve_topology=True)
                    for part in shape(row['the_geom']).geoms if part.area > 0.000001]
        boundaries.append({
            'borough': borough_codes[row['boroname']],
            'geometry': mapping(MultiPolygon(polygons)),
        })
    if {item['borough'] for item in boundaries} != set(BOROUGHS) or not sites:
        raise ValueError('The geography refresh did not supply the expected city data.')
    GEOGRAPHY.write_bytes(gzip.compress(compact({
        'retrieved': date.today().isoformat(), 'sites': sites, 'boundaries': boundaries,
    }).encode('utf-8'), mtime=0))


def build(refresh):
    rooms = load_inspections()
    area_ids = sorted({room['area'] for room in rooms})
    if refresh:
        refresh_geography(area_ids)
    geography = load_gzip(GEOGRAPHY)
    areas = []
    for id_ in area_ids:
        site = geography['sites'].get(id_, {'name': id_, 'park': '', 'location': '', 'center': None})
        areas.append({'id': id_, 'borough': id_[0], **site})

    days = [record[0] for room in rooms for record in room['history']]
    snapshot = {
        'asOf': max(days), 'from': min(days), 'inspectionCount': len(days),
        'boroughs': BOROUGHS, 'areas': areas, 'rooms': rooms, 'boundaries': geography['boundaries'],
    }
    WEB_DATA.parent.mkdir(exist_ok=True)
    WEB_DATA.write_text(compact(snapshot) + '\n', encoding='utf-8')
    mapped = sum(area['center'] is not None for area in areas)
    print(f'{len(days):,} room inspections • {len(rooms):,} rooms • '
          f'{len(areas):,} areas ({mapped:,} mapped) • {min(days)} to {max(days)}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh-geography', action='store_true',
                        help='Retrieve updated public area data and borough boundaries.')
    build(parser.parse_args().refresh_geography)
