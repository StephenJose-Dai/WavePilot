"""Regenerate the offline locality index. Not part of a normal build.

Supply a directory containing CN.zip, cities15000.zip, countryInfo.txt and
admin1CodesASCII.txt from https://download.geonames.org/export/dump/.
Requires opencc-python-reimplemented for the traditional spelling aliases.
"""
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile
from opencc import OpenCC

source=Path(sys.argv[1])
ui=Path(__file__).resolve().parents[1]/'ui'
simplify=OpenCC('t2s').convert
traditional=OpenCC('s2t').convert

def places(stem):
    with ZipFile(source/(stem+'.zip')) as archive, archive.open(stem+'.txt') as stream:
        for line in stream:
            yield line.decode('utf8').rstrip('\n').split('\t')

def table(filename):
    for line in (source/filename).read_text().splitlines():
        if line and not line.startswith('#'):
            yield line.split('\t')

def chinese(row):
    names=[word for word in row[3].split(',') if re.fullmatch('[一-鿿]{2,22}',word)]
    return simplify(max(names,key=len,default=''))

def encode(data):
    return json.dumps(data,ensure_ascii=False,separators=(',',':'))

countries={r[0]:[r[1],r[4]] for r in table('countryInfo.txt')}
regions={r[0]:r[1] for r in table('admin1CodesASCII.txt')}
parents={}
towns=[]
for r in places('CN'):
    if r[7]=='ADM2':
        parents[tuple(r[10:12])]=chinese(r)
    if r[7] in ('PPLA3','PPLA4') and chinese(r):
        towns.append(r)
points={}
def add(r,display,area):
    name=r[2] if r[2] and r[2].lower()!=display.lower() else ''
    x,y=round(float(r[5]),4),round(float(r[4]),4)
    if any(c in display+area+name for c in '|;'): raise ValueError(display)
    points.setdefault(r[8],[]).append((y,x,area,display,name))

for r in towns:
    prefecture=parents.get(tuple(r[10:12]))
    if not prefecture: continue
    add(r,chinese(r),regions['CN.'+r[10]]+'/'+prefecture)
for r in places('cities15000'):
    if r[8]=='CN' or r[8] not in countries: continue
    # A borough must not be silently used as the city centre.
    if r[7] in ('PPLX','PPLH'): continue
    name=r[1]
    if r[8] in ('TW','HK','MO'): name=chinese(r) or name
    add(r,name,regions.get(r[8]+'.'+r[10],''))
chars=set(re.findall('[一-鿿]',(ui/'admin-areas.js').read_text()))
chars.update(c for row in points['CN'] for c in row[2]+row[3] if '一'<=c<='鿿')
aliases={traditional(c):c for c in sorted(chars) if traditional(c)!=c and simplify(traditional(c))==c}
with (ui/'localities.js').open('w') as dest:
    dest.write("""'use strict';
// Adapted from GeoNames cities15000, CN, countryInfo and admin1CodesASCII.
// https://www.geonames.org/ • CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
// Rounded representative points, selected names and administrative seats.
// Regenerate with scripts/build-localities.py. Names are not boundary data.
""")
    dest.write('const placeVariants='+encode(aliases)+';\n')
    dest.write('const countryNames='+encode({k:countries[k] for k in sorted(points)})+';\n')
    dest.write('const localityCells={\n')
    # Pack by 1-degree cell. Most sessions only decode a handful of cells.
    cells={}
    blocks={}
    for code,rows in sorted(points.items()):
        for lat,lon,area,name,ascii_name in sorted(rows):
            key=int(lon//1)+180+360*(90+int(lat//1))
            index=area.split('/')[0] if code=='CN' else code
            blocks.setdefault(index,set()).add(key)
            cells.setdefault(key,[]).append('|'.join((code,str(lon),str(lat),area,name,ascii_name)))
    for key in sorted(cells):
        dest.write(str(key)+':'+encode(';'.join(cells[key]))+',\n')
    dest.write('};\n')
    dest.write('const localityBlocks='+encode({k:sorted(v) for k,v in blocks.items()})+';\n')
print(len(points),'regions,',len(points['CN']),'domestic localities,',sum(map(len,points.values())),'points')
