"""Optional, offline rebuild after build-localities.py. Requires Babel and pypinyin.
python scripts/build-world-places.py /path/to/geonames
Inputs from https://download.geonames.org/export/dump/:
cities500.zip, countryInfo.txt and admin1CodesASCII.txt.
"""
import json, re, sys, unicodedata
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile
from babel import Locale, UnknownLocaleError
from pypinyin import lazy_pinyin

source=Path(sys.argv[1])
ui=Path(__file__).resolve().parents[1]/'ui'
out=ui/'gazetteer'
out.mkdir(exist_ok=True)
header="""// GeoNames cities500, countryInfo, admin1CodesASCII • https://www.geonames.org/
// CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ • filtered, grouped, rounded, names normalized
// Regenerate using scripts/build-world-places.py
"""
def table(name):
    for line in (source/name).read_text(encoding='utf-8').splitlines():
        if line and not line.startswith('#'):
            yield line.split('\t')

def key(name):
    return ''.join(c for c in unicodedata.normalize('NFKD',name).lower() if c.isalnum())

def dump(data):
    return json.dumps(data,ensure_ascii=False,separators=(',',':'))

def readjs(file):
    text=(ui/file).read_text(encoding='utf-8')
    return json.loads(text[text.index('=[')+1:text.index('];')+1])

def py(name):
    return key(''.join(lazy_pinyin(re.sub(r'(?:自治[县州旗]|[市区县旗])$','',name))))

countries={}
for row in table('countryInfo.txt'):
    code=row[0]
    aliases=[code,row[1],row[4]]
    for lang in ['zh-Hans','zh-Hant']+row[15].split(',')[:4]:
        try: s=Locale.parse(lang,sep='-').territories.get(code)
        except (UnknownLocaleError,ValueError): continue
        if s and s not in aliases: aliases.append(s)
    countries[code]=aliases
admin={r[0]:r[1] for r in table('admin1CodesASCII.txt')}
regions=defaultdict(dict)
count=0
with ZipFile(source/'cities500.zip') as z,z.open('cities500.txt') as data:
    for line in data:
        r=line.decode('utf-8').rstrip('\n').split('\t')
        name,ascii_name,aliases,lat,lon,_,kind,code,_,province=r[1:11]
        if not code or kind in ('PPLH','PPLQ','PPLW'):continue
        if any(c in name for c in '|;'):continue
        names=set(filter(lambda x:2<=len(x)<=90,map(key,[name,ascii_name]+aliases.split(','))))
        if not names:continue
        entries=regions[code].setdefault(province,[admin.get(code+'.'+province,''),[]])[1]
        entries.append('|'.join([str(round(float(lon),4)),str(round(float(lat),4)),name,
                                 ' '.join(sorted(names)),'1' if kind=='PPLX' else '0']))
        count+=1
for records in regions.values():
    for row in records.values():row[1]=';'.join(row[1])

blocks={}
def write(group):
    index=len(set(blocks.values()))
    for code in group: blocks[code]=index
    (out/f'{index}.js').write_text(header+f'worldPlaces.install({index},'+dump(group)+');\n',encoding='utf-8')
group={}
total=0
for code in sorted(regions):
    size=len(dump(regions[code]).encode('utf-8'))
    if total+size>1200000 and group:
        write(group)
        group={}
        total=0
    group[code]=regions[code]
    total+=size
if group:write(group)
for f in out.glob('*.js'):
    if f.stem.isdecimal() and int(f.stem) not in blocks.values():f.unlink()

cities=[sorted({py(s) for s in row[4].split('|') if s}) for row in readjs('registered-places.js')]
districts=[[py(row[1]),py(row[2])] for row in readjs('admin-areas.js')]
with (ui/'place-names.js').open('w',encoding='utf-8') as f:
    f.write(header)
    for k,v in [('gazetteerBlocks',blocks),('countryAliases',countries),('cityAliases',cities),('districtPinyin',districts)]:
        f.write(f'const {k}='+dump(v)+';\n')
print(count,'entries',len(blocks),'countries/territories',len(set(blocks.values())),'chunks')
