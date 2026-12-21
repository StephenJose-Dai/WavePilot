"""Build the public, data-only offline index from the reviewed UI tables.

python scripts/publish-places.py --revision YYYYMMDDHHMM
Pass --bundle only when also synchronizing the built-in client snapshot.
Publish docs/geo-data alongside the manual, with manifest.json last.
"""
import argparse, hashlib, json, re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
ui = root / 'ui'
dest = root / 'docs' / 'geo-data'


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def extract():
    data = {}
    for name in ['admin-areas', 'registered-places', 'localities', 'place-names']:
        text = (ui / (name + '.js')).read_text(encoding='utf8')
        for m in re.finditer(r'^const (\w+)=', text, re.M):
            body = text[m.end():]
            if m[1] == 'localityCells':
                body = re.sub(r'^(\d+):', r'"\1":', body, flags=re.M)
                body = re.sub(r',\s*}', '}', body)
            data[m[1]] = json.JSONDecoder().raw_decode(body)[0]
    if len(data['adminAreas']) != len(data['districtPinyin']) or len(data['registeredPlaces']) != len(data['cityAliases']):
        raise ValueError('Regenerate place-names.js first')
    data['names'] = json.loads((root / 'scripts' / 'area-labels.json').read_text(encoding='utf8'))
    return data


def build(revision, bundle):
    if not re.fullmatch(r'20\d{10}', revision):
        raise ValueError('Use YYYYMMDDHHMM')
    dest.mkdir(parents=True, exist_ok=True)
    current = dest / 'manifest.json'
    if current.exists() and json.loads(current.read_bytes())['revision'] >= revision:
        raise ValueError('The revision must increase')
    base = extract()
    files = {}
    def write(name, value):
        payload = encode(value)
        if len(payload) > 7 * 1024 * 1024:
            raise ValueError('Split oversized block ' + name)
        (dest / name).write_bytes(payload)
        files[name] = {'bytes': len(payload), 'sha256': hashlib.sha256(payload).hexdigest()}
    write('base.json', base)
    for i in sorted(set(base['gazetteerBlocks'].values())):
        text = (ui / 'gazetteer' / (str(i) + '.js')).read_text(encoding='utf8')
        group = json.loads(text.split(f'worldPlaces.install({i},', 1)[1].strip()[:-2])
        if set(group) != {code for code, group_id in base['gazetteerBlocks'].items() if group_id == i}:
            raise ValueError('Country group mismatch')
        write(str(i) + '.json', group)
    manifest = {'format': 1, 'revision': revision, 'files': files,
                'credits': 'GeoNames, https://www.geonames.org/ CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ (filtered, rounded and normalized)'}
    current.write_bytes(encode(manifest))
    if bundle:
        (ui / 'geo-version.js').write_bytes(b'const bundledGeo=' + encode({'revision': revision, 'names': base['names']}) + b';\n')
    print(revision, len(files), 'files', sum(f['bytes'] for f in files.values()), 'bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--revision', required=True)
    parser.add_argument('--bundle', action='store_true')
    args = parser.parse_args()
    build(args.revision, args.bundle)
