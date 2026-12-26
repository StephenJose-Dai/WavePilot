'use strict';
// All indexes here are independent of a station's identity. The caller keeps
// the original QTH for display and uses the result only to position the pin.
function buildStationPlaces({registeredPlaces,cityAliases,adminAreas,districtPinyin,placeVariants,
    countryAliases,countryNames,localityCells,localityBlocks,names}){
  const builtInProvinces={
    Anhui:'安徽省',Beijing:'北京市',Chongqing:'重庆市',Fujian:'福建省',Gansu:'甘肃省',
    Guangdong:'广东省',Guangxi:'广西壮族自治区',Guizhou:'贵州省',Hainan:'海南省',Hebei:'河北省',
    Heilongjiang:'黑龙江省',Henan:'河南省',Hubei:'湖北省',Hunan:'湖南省','Inner Mongolia':'内蒙古自治区',
    Jiangsu:'江苏省',Jiangxi:'江西省',Jilin:'吉林省',Liaoning:'辽宁省',Ningxia:'宁夏回族自治区',
    Qinghai:'青海省',Shaanxi:'陕西省',Shandong:'山东省',Shanghai:'上海市',Shanxi:'山西省',
    Sichuan:'四川省',Tianjin:'天津市',Tibet:'西藏自治区',Xinjiang:'新疆维吾尔自治区',Yunnan:'云南省',Zhejiang:'浙江省'
  };
  const provinces={...builtInProvinces,...names.provinces};
  const compact=s=>s.replace(/臺/g,'台').normalize('NFKD').toLowerCase()
    .replace(/[一-鿿]/g,c=>placeVariants[c]||c).replace(/[\u0300-\u036f\s'’.,()·_-]/g,'');
  const norm=s=>compact(s.replace(/(?:维吾尔|維吾爾|壮族|壯族|回族)?自治[区區]/g,'').replace(/\b(?:municipality|prefecture|province|city|district|county|new area|qu|shi|sheng)\b/gi,'')
    .replace(/(区|區|县|縣|市|省)(?=[一-鿿]|$|[\s,])/g,''));
  const english=s=>compact(s.replace(/\b(?:municipality|city|district|county|province)\b/gi,''));
  const provinceKeys=new Map([['neimenggu','Inner Mongolia'],['xizang','Tibet']]);
  for(const [name,cn] of [...Object.entries(builtInProvinces),...Object.entries(names.provinces)]){
    for(const key of [name,cn,cn.replace(/(?:维吾尔|壮族|回族)?自治区$|[市省]$/,'')])provinceKeys.set(compact(key),name);
  }
  const cities=new Map(),exact=new Map(),districts=new Map(),countyNames=new Map(),grid=new Map();
  function add(index,key,row){
    if(!key)return;
    if(!index.has(key))index.set(key,new Set());
    index.get(key).add(row);
  }
  for(const [i,row] of registeredPlaces.entries()){
    for(const key of [row[0],...row[4].split('|'),...cityAliases[i]])add(cities,norm(key),row);
  }
  const cell=(x,y)=>x+180+(y+90)*360;
  const districtPairs=[];
  for(const [i,original] of adminAreas.entries()){
    const replacement=names.provinces[provinceKeys.get(compact(original[0]))];
    const row=replacement?[replacement,...original.slice(1)]:original;
    const [,city,county,enCity,enCounty,x,y]=row;
    // Preserve suffixes first. Some names are identical after stripping 市/区/县.
    for(const key of [original[0]+city+county,row[0]+city+county,city+county,county+city])add(exact,compact(key),row);
    for(const key of [enCity+' '+enCounty,enCounty+' '+enCity])add(exact,english(key),row);
    add(grid,cell(Math.floor(x),Math.floor(y)),row);
    const cityKeys=new Set([norm(city),norm(enCity),norm(enCity.replace(/ Shi$/i,''))]);
    const districtKeys=new Set([norm(county),norm(enCounty),norm(enCounty.replace(/ (?:Xian|Xinqu)$/i,''))]);
    const [pinyinCity,pinyinDistrict]=districtPinyin[i];
    cityKeys.add(pinyinCity);districtKeys.add(pinyinDistrict);
    if(/自治[州县旗]/.test(city)||/zizhizhou/i.test(enCity))cityKeys.add(norm(enCity.split(' ')[0]));
    if(/自治[县旗]/.test(county)||/zizhixian/i.test(enCounty))districtKeys.add(norm(enCounty.split(' ')[0]));
    districtPairs.push({row,cityKeys,districtKeys});
    for(const d of districtKeys){
      add(countyNames,d,row);
      for(const c of cityKeys)if(c&&d){
        add(districts,c+d,row);add(districts,d+c,row);
      }
    }
  }
  const countries=new Map([['china','CN'],['cn','CN'],['chn','CN'],['中国','CN'],['中华人民共和国','CN'],
    ['prchina','CN'],['uk','GB'],['unitedstatesofamerica','US'],['macao','MO'],['macau','MO'],['澳门','MO'],
    ['香港','HK'],['台湾','TW'],['臺灣','TW']]);
  for(const [code,names] of Object.entries(countryAliases)){
    for(const name of names)if(!countries.has(compact(name)))countries.set(compact(name),code);
  }
  const regionNames=typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(['zh-Hans'],{type:'region'}):null;
  const regionName=code=>names.countries[code]||regionNames?.of(code)||countryNames[code]?.[1]||code;
  for(const [code,[iso,name]] of Object.entries(countryNames)){
    for(const s of [code,iso,name,regionNames?.of(code)||name,regionName(code)])countries.set(compact(s),code);
  }
  const cells=new Map();
  function rows(key){
    if(!localityCells[key])return [];
    if(!cells.has(key)){
      if(cells.size>=64)cells.delete(cells.keys().next().value);
      cells.set(key,localityCells[key].split(';').map(line=>{
        const [code,x,y,region,name,ascii]=line.split('|');
        return {code,lon:+x,lat:+y,region,name,ascii};
      }));
    }
    return cells.get(key);
  }
  function localityLabel(r){
    if(r.code==='CN'){
      const [province,city]=r.region.split('/');
      return composeAdminRegion([provinces[province],city,r.name]);
    }
    const state=r.region===countryNames[r.code][1]?'':r.region;
    return composeAdminRegion([regionName(r.code),state,r.name]);
  }
  // Only search one country or a named province. A licensing group with
  // multiple provinces doesn't identify a unique city or village on its own.
  function localityMatch(code,name,region,allowed){
    const indexes=code==='CN'?[...allowed]:[code],matches=[],specific=[];
    if(!name||indexes.length>1)return;
    for(const index of indexes){
      for(const key of localityBlocks[index]||[])for(const r of rows(key)){
        if(r.code!==code)continue;
        const [state,city]=r.region.split('/');
        if(code==='CN'&&index!==state)continue;
        const aliases=[r.name,r.ascii].filter(Boolean).map(s=>code==='CN'?norm(s):compact(s));
        if(code==='TW')aliases.push(norm(r.name));
        if(code==='CN'&&city)aliases.push(...aliases.map(k=>norm(city)+k));
        if(!aliases.includes(name))continue;
        matches.push(r);
        if(region&&compact(region)===compact(state))specific.push(r);
      }
    }
    const list=specific.length?specific:matches;
    if(list.length>1)return {ambiguous:true};
    if(list.length)return {offline:{lon:list[0].lon,lat:list[0].lat,label:localityLabel(list[0])}};
  }
  function matchAdmin(name,allowed,raw='',pairOnly=false){
    const fits=r=>!allowed.size||allowed.has(provinceKeys.get(compact(r[0])));
    const direct=[...(exact.get(compact(raw))||exact.get(english(raw))||[])].filter(fits);
    const pair=direct.length?direct:[...(districts.get(name)||[])].filter(fits);
    if(pairOnly&&!pair.length)return;
    const city=[...(cities.get(name)||[])].filter(r=>!allowed.size||allowed.has(r[1]));
    const county=[...(countyNames.get(name)||[])].filter(fits);
    // A complete name takes precedence over a homonymous county elsewhere.
    const municipality=allowed.size===1&&provinces[[...allowed][0]]?.endsWith('市');
    const preferCounty=county.length&&(municipality||/[区县區縣]$|\b(?:county|xian|district)\b/i.test(raw));
    const narrowed=pair.length?pair:((preferCounty||!city.length)?county:city);
    const r=narrowed[0];
    if(narrowed.length>1){
      // Duplicate records for the same administrative unit are not separate
      // districts. Resolve the full Chinese name rather than guessing a point.
      if(r.length===7&&narrowed.every(other=>other.slice(0,3).join()===r.slice(0,3).join()))
        return {address:composeAdminRegion(r.slice(0,3)).replace(/ · /g,'')};
      return {ambiguous:true};
    }
    if(!r)return;
    if(r.length===7)return {offline:{lon:r[5],lat:r[6],label:composeAdminRegion(r.slice(0,3))}};
    const cn=r[4].split('|');
    return {offline:{lon:r[2],lat:r[3],label:cn.find(s=>s.endsWith('市'))||cn[0]||r[0]}};
  }
  function nearDistrict(text,allowed){
    // Require independent agreement on the district and its parent.
    const words=text.replace(/county|district|prefecture|municipality|city|[市区區县縣]/gi,' ')
      .split(/[\s._-]+/).map(compact).filter(Boolean);
    if(words.length!==2||words.some(word=>word.length<3||word.length>40))return;
    const matches=[];
    const fits=(keys,value)=>keys.has(value)||[...keys].some(v=>worldPlaces.close(v,value));
    for(const {row,cityKeys,districtKeys} of districtPairs){
      if(allowed.size&&!allowed.has(provinceKeys.get(compact(row[0]))))continue;
      if((fits(cityKeys,words[0])&&fits(districtKeys,words[1]))||
          (fits(cityKeys,words[1])&&fits(districtKeys,words[0])))matches.push(row);
    }
    if(matches.length>1)return {ambiguous:true};
    const r=matches[0];
    if(r)return {offline:{lon:r[5],lat:r[6],label:composeAdminRegion(r.slice(0,3))}};
  }
  // RadioID keeps city and state apart, and people pick the wrong state. Trust the
  // city if the province issued with the callsign, or all of China, has just one.
  function wrongState(city,claimed,callsign){
    const issued=areaOf(callsign);
    for(const scope of [issued&&issued!==claimed&&new Set([issued]),!claimed&&new Set()]){
      if(!scope)continue;
      const hit=matchAdmin(norm(city),scope,city);
      if(hit?.offline)return {offline:hit.offline,address:hit.offline.label.replace(/ · /g,''),corrected:true};
    }
  }
  const missing=/^(?:none|null|n\/a|unknown|未收录|未提供|未知|-)$/i;
  function query(qth,callsign=''){
    const text=String(qth||'').normalize('NFKC').trim().replace(/\bn\/a\b/ig,'unknown')
      .replace(/\s+(china|中国|中國)$/i,',$1');
    const fields=text.split(/[·,;、|/]+/).map(s=>s.trim()).filter(Boolean);
    if(!fields.length||missing.test(fields[0]))return {};
    let code='';
    if(fields.length>1){
      code=countries.get(compact(fields.at(-1)));
      if(code)fields.pop();
      else if(compact(fields[0])==='中国'||/^china$/i.test(fields[0])){code='CN';fields.shift();}
    }
    const full=fields.filter(s=>!missing.test(s)).join(' ');
    const territory=countries.get(compact(fields.at(-1)));
    if(code==='CN'&&['HK','MO','TW'].includes(territory)){code=territory;if(fields.length>1)fields.pop();}
    if(code&&code!=='CN'){
      const address=({HK:'香港',MO:'澳门',TW:'台湾'})[code];
      const place=address?norm(fields[0]):compact(fields[0]);
      const world={code,city:fields[0],state:fields[1],country:regionName(code)};
      const result=localityMatch(code,code==='MO'&&place==='macao'?'macau':place,fields[1],new Set());
      if(address&&!result&&countries.get(compact(fields[0]))!==code){
        const moved=wrongState(fields[0],'',callsign);
        if(moved)return moved;
      }
      return {...(result||{address:address?address+' '+fields.join(' '):full+' '+(countryNames[code]?.[1]||code)}),world};
    }
    const parts=[],allowed=new Set(),groupProvinces=new Set();
    // Resolve full city/district names before splitting off province-like
    // substrings such as An Hui or a district that shares a province name.
    const direct=matchAdmin(norm(full),allowed,full,true);
    if(direct)return direct;
    for(const field of fields){
      if(missing.test(field))continue;
      // RadioID may use a whole district's province list as its state field.
      const group=field.replace(/inner\s+mongolia/ig,'InnerMongolia').split(/[\s/]+/).map(s=>provinceKeys.get(compact(s)));
      if(group.length>1&&group.every(Boolean)&&fields.length>1&&field!==fields[0]){
        for(const name of group)groupProvinces.add(name);
      }else if(fields.length>1&&provinceKeys.has(compact(field))){
        allowed.add(provinceKeys.get(compact(field)));
      }else parts.push(field);
    }
    if(!allowed.size)for(const name of groupProvinces)allowed.add(name);
    const address=parts.join(' ')||fields[0];
    let name=norm(address);
    const pair=matchAdmin(name,allowed,address,true);
    if(pair)return pair;
    // Remove one explicit province, regardless of the direction of the address.
    for(const [key,province] of provinceKeys){
      if(name.length<=key.length)continue;
      const rest=name.startsWith(key)?name.slice(key.length):name.endsWith(key)?name.slice(0,-key.length):'';
      if(rest&&(allowed.size===0||allowed.has(province))){
        allowed.clear();allowed.add(province);name=rest;break;
      }
    }
    const variants=new Set([name,name.replace(/(?:district|county|xian|qu|shi)$/,'')]);
    for(const v of variants){
      if(!v)continue;
      const result=matchAdmin(v,allowed,address);
      if(result?.offline&&!code&&fields.length===1&&/[一-鿿]/.test(address))return {...result,address};
      if(result)return result;
    }
    const approx=nearDistrict(address,allowed);
    if(approx)return approx;
    if(allowed.size===1){
      const result=localityMatch('CN',name,'',allowed)||parts.length&&wrongState(address,[...allowed][0],callsign);
      if(result)return result;
    }
    // Try the entire street address online. A unique city/district is a
    // useful fallback if a provider cannot understand the extra detail.
    let offline;
    const chunks=address.split(/[\s-]+/);
    for(let end=Math.min(chunks.length-1,5);end>0;end--){
      const hit=matchAdmin(norm(chunks.slice(0,end).join(' ')),allowed);
      if(hit?.offline){offline=hit.offline;break;}
    }
    const prefix=/^(.{2,24}?市(?:.{1,12}?[区县區縣])?)(?=.)/.exec(address);
    if(prefix)offline=matchAdmin(norm(prefix[1]),allowed,prefix[1])?.offline||offline;
    const geo=offline?.label?.replace(/ · /g,'');
    const cnAddress=/[一-鿿]/.test(address);
    const queryText=geo&&!cnAddress?geo+' '+address:address;
    const world=code==='CN'&&!offline?{code,city:address,state:allowed.size===1?[...allowed][0]:'',country:'中国'}:null;
    return {address:queryText,offline,world};
  }
  // The province is certain, the city is missing or ambiguous.
  const capitals={Anhui:'合肥市',Fujian:'福州市',Gansu:'兰州市',Guangdong:'广州市',Guangxi:'南宁市',Guizhou:'贵阳市',
    Hainan:'海口市',Hebei:'石家庄市',Heilongjiang:'哈尔滨市',Henan:'郑州市',Hubei:'武汉市',Hunan:'长沙市',
    'Inner Mongolia':'呼和浩特市',Jiangsu:'南京市',Jiangxi:'南昌市',Jilin:'长春市',Liaoning:'沈阳市',Ningxia:'银川市',
    Qinghai:'西宁市',Shaanxi:'西安市',Shandong:'济南市',Shanxi:'太原市',Sichuan:'成都市',Tibet:'拉萨市',
    Xinjiang:'乌鲁木齐市',Yunnan:'昆明市',Zhejiang:'杭州市',Beijing:'北京市',Shanghai:'上海市',Tianjin:'天津市',Chongqing:'重庆市'};
  function province(qth){
    const fields=String(qth||'').normalize('NFKC').split(/[·,;、|/]+/).map(s=>s.trim()).filter(Boolean);
    const country=fields.length>1?countries.get(compact(fields.at(-1))):'';
    if(country&&country!=='CN')return;
    const found=new Set(fields.map(s=>provinceKeys.get(compact(s))).filter(Boolean));
    if(found.size!==1)return;
    return capital([...found][0],'（仅省级）');
  }
  function capital(name,note){
    const row=registeredPlaces.find(r=>r[1]===name&&r[4].split('|').some(v=>v===capitals[name]||v+'市'===capitals[name]));
    if(row)return {lon:row[2],lat:row[3],label:provinces[name]+note};
  }
  // 业余无线电台呼号编制和核发要求: area number, then the first suffix letter.
  // Relays (R) follow the same table. Taiwan prefixes are not part of it.
  const callAreas={1:'A-X Beijing',2:'A-H Heilongjiang|I-P Jilin|Q-X Liaoning',3:'A-F Tianjin|G-L Inner Mongolia|M-R Hebei|S-X Shanxi',
    4:'A-H Shanghai|I-P Shandong|Q-X Jiangsu',5:'A-H Zhejiang|I-P Jiangxi|Q-X Fujian',6:'A-H Anhui|I-P Henan|Q-X Hubei',
    7:'A-H Hunan|I-P Guangdong|Q-X Guangxi|Y-Z Hainan',8:'A-F Sichuan|G-L Chongqing|M-R Guizhou|S-X Yunnan',
    9:'A-F Shaanxi|G-L Gansu|M-R Ningxia|S-X Qinghai',0:'A-F Xinjiang|G-L Tibet'};
  function areaOf(value){
    const m=/^B[A-IKLR]([0-9])([A-Z])[A-Z]{1,2}(?=$|[^A-Z0-9])/.exec(String(value||'').trim().toUpperCase());
    const area=m&&callAreas[m[1]].split('|').find(s=>m[2]>=s[0]&&m[2]<=s[2]);
    return area?area.slice(4):'';
  }
  function byCallsign(value){
    const area=areaOf(value);
    return area?capital(area,'（按呼号归属）'):undefined;
  }
  // The last resort for a registration: a town of the named state or country.
  function region(qth){
    const {world}=query(qth);
    if(!world||world.code==='CN')return;
    const list=(localityBlocks[world.code]||[]).flatMap(key=>rows(key)).filter(r=>r.code===world.code);
    const state=world.state&&list.filter(r=>compact(r.region)===compact(world.state));
    const use=state?.length?state:list;
    if(!use.length)return;
    const lat=use.reduce((a,r)=>a+r.lat,0)/use.length,lon=use.reduce((a,r)=>a+r.lon,0)/use.length;
    const r=use.reduce((a,b)=>(a.lat-lat)**2+(a.lon-lon)**2<(b.lat-lat)**2+(b.lon-lon)**2?a:b);
    return {lat:r.lat,lon:r.lon,label:regionName(world.code)+(state?.length?' · '+use[0].region+'（仅州省级）':'（仅国家或地区级）')};
  }
  // Representative points are a temporary label only, never a replacement for
  // the coordinates reported by the station or an authoritative reverse result.
  function nearby(p,domesticOnly=false){
    if(!p||!Number.isFinite(p.lat)||!Number.isFinite(p.lon)||Math.abs(p.lat)>90||Math.abs(p.lon)>180||(!p.lat&&!p.lon))return '';
    let best=80000,label='';
    const width=Math.min(180,Math.ceil(.75/Math.max(.001,Math.cos(p.lat*Math.PI/180))));
    for(let x=Math.floor(p.lon)-width;x<=Math.floor(p.lon)+width;x++){
      for(let y=Math.max(-90,Math.floor(p.lat)-1);y<=Math.min(89,Math.floor(p.lat)+1);y++){
        const key=cell((x+540)%360-180,y);
        for(const r of grid.get(key)||[]){
          const d=haversineMeters(p.lat,p.lon,r[6],r[5]);
          if(d<best){best=d;label=composeAdminRegion(r.slice(0,d<3000?3:2));}
        }
        if(domesticOnly)continue;
        for(const r of rows(key)){
          const d=haversineMeters(p.lat,p.lon,r.lat,r.lon);
          if(d<best){best=d;label=localityLabel(r);}
        }
      }
    }
    if(!label)return '';
    return best<30000?label+'附近':'距'+label+'约'+Math.round(best/1000)+'公里';
  }
  return {query,nearby,province,byCallsign,region};
}
let stationPlaces=buildStationPlaces({registeredPlaces,cityAliases,adminAreas,districtPinyin,
  placeVariants,countryAliases,countryNames,localityCells,localityBlocks,names:bundledGeo.names});
const registeredQuery=(qth,callsign)=>stationPlaces.query(qth,callsign);
const nearbyAdmin=p=>stationPlaces.nearby(p,true);
const nearbyPlace=p=>stationPlaces.nearby(p);
