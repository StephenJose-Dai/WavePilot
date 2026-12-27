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
    ['香港','HK'],['台湾','TW'],['臺灣','TW'],
    // Spellings of the public DMR user list.
    ['netherlands','NL'],['holland','NL'],['czechrepublic','CZ'],['korearepublicof','KR'],['argentinarepublic','AR'],
    ['bosniaandhercegovina','BA'],['macedonia','MK'],['bruneidarussalam','BN'],['capeverde','CV'],['swasiland','SZ'],['swaziland','SZ'],
    ['mauretania','MR'],['bonaire','BQ'],['aalandislands','AX'],['corsica','FR'],['ascensionisland','SH']]);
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
  // ---- Chinese registrations. People write one place in dozens of ways: split or
  // joined pinyin, with or without shi, qu, sheng, any order, wrong state field.
  // All names found in the text are collected, then every province, city and
  // county they could mean is weighed against the state field and the province
  // that issued the callsign. Without enough evidence only the province is kept.
  const modern={百色地区:'百色市',南阳地区:'南阳市',南通县:'南通市',吐鲁番地区:'吐鲁番市',哈密地区:'哈密市',山南地区:'山南市',日喀则地区:'日喀则市',
    昌都地区:'昌都市',林芝地区:'林芝市',那曲地区:'那曲市',毕节地区:'毕节市',铜仁地区:'铜仁市',海东地区:'海东市'};
  const cityName=s=>modern[s]||(/(?:市|自治州|地区|盟|林区|县)$/.test(s)?s:s+'市');
  const oldNames={canton:'guangzhou',kwangchow:'guangzhou',peking:'beijing',peiking:'beijing',tsingtao:'qingdao',nanking:'nanjing',chungking:'chongqing',
    tientsin:'tianjin',amoy:'xiamen',swatow:'shantou',foochow:'fuzhou',hangchow:'hangzhou',soochow:'suzhou',urumqi:'wulumuqi',urumchi:'wulumuqi',
    wlmq:'wulumuqi',huhhot:'huhehaote',hohhot:'huhehaote',huhehot:'huhehaote',harbin:'haerbin',haebin:'haerbin',lhasa:'lasa',shigatse:'rikaze',
    xigaze:'rikaze',kashgar:'kashi',ordos:'eerduosi',erdos:'eerduosi',hulunbuir:'hulunbeier',bayannur:'bayannaoer',karamay:'kelamayi',
    tsitsihar:'qiqihaer',qiqihar:'qiqihaer',mukden:'shenyang',sian:'xian',dongwan:'dongguan',shengzhen:'shenzhen',shenzheng:'shenzhen',
    ulanqab:'wulanchabu',turpan:'tulufan',hami:'hami',aksu:'akesu',ili:'yili',korla:'kuerle',altay:'aletai',liuan:'luan',beijin:'beijing',
    hrb:'haerbin',hlj:'heilongjiang',nmg:'neimenggu',sjz:'shijiazhuang',zjk:'zhangjiakou'};
  // Cities without counties or directly under a province are not in the area table.
  const more=[['Guangdong','东莞市','dongguan',113.75179,23.02067],['Guangdong','中山市','zhongshan',113.38521,22.51595],['Hainan','儋州市','danzhou',109.57672,19.51749],
    ['Hainan','三沙市','sansha',112.33871,16.83227],['Gansu','嘉峪关市','jiayuguan',98.28943,39.77326],['Hubei','仙桃市','xiantao',113.45397,30.36495],
    ['Hubei','潜江市','qianjiang',112.89921,30.40147],['Hubei','天门市','tianmen',113.16614,30.66339],['Hubei','神农架林区','shennongjia',110.67598,31.7449],
    ['Henan','济源市','jiyuan',112.60273,35.06707],['Xinjiang','石河子市','shihezi',86.08053,44.30624],['Xinjiang','阿拉尔市','alaer',81.28053,40.54797],
    ['Xinjiang','图木舒克市','tumushuke',79.07361,39.86897],['Xinjiang','五家渠市','wujiaqu',87.54324,44.16675],['Xinjiang','北屯市','beitun',87.83483,47.33266],
    ['Xinjiang','铁门关市','tiemenguan',85.66954,41.86301],['Xinjiang','双河市','shuanghe',82.35365,44.84052],['Xinjiang','可克达拉市','kekedala',81.0446,43.94799],
    ['Xinjiang','昆玉市','kunyu',79.29133,37.20937],['Hainan','琼海市','qionghai',110.47455,19.25838],['Hainan','文昌市','wenchang',110.79772,19.54329],
    ['Hainan','万宁市','wanning',110.38975,18.79527],['Hainan','东方市','dongfang',108.65178,19.09536],['Hainan','五指山市','wuzhishan',109.51689,18.77515]];
  const initials=new Map();
  const letters=t=>t.normalize('NFKD').toLowerCase().replace(/ü|ü/g,'v').replace(/[^a-z]/g,'');
  const lexicon=new Map(),byCity=new Map(),provinceOf=new Map(Object.entries(provinces).map(([en,cn])=>[cn,en]));
  function learn(key,entity){
    if(key&&/[一-鿿]/.test(key))key=compact(key);
    if(!key||key.length<2)return;
    const list=lexicon.get(key)||[];
    if(!list.includes(entity))list.push(entity);
    lexicon.set(key,list);
  }
  for(const [en,cn] of Object.entries(provinces)){
    const entity={level:'province',province:en};
    for(const k of [letters(en),cn,cn.replace(/(?:维吾尔|壮族|回族)?自治区$|[市省]$/,'')])learn(k,entity);
    if(en==='Shaanxi')learn('shanxi',entity);
    if(en==='Inner Mongolia')for(const k of ['neimenggu','neimeng','innermongolia','innermongol'])learn(k,entity);
    if(en==='Tibet')learn('xizang',entity);
  }
  for(const [i,original] of adminAreas.entries()){
    const [cn,city,county,enCity,enCounty,lon,lat]=original,province=provinceOf.get(cn);
    if(!province)continue;
    const key=province+'|'+city;
    let c=byCity.get(key);
    if(!c){
      c={level:'city',province,city:cityName(city),rows:[]};byCity.set(key,c);
      const short=city.replace(/(?:市|地区|盟)$/,'');
      for(const k of [districtPinyin[i][0],letters(enCity.replace(/ (?:Shi|Diqu|Municipality|City|Prefecture)\b.*$/i,'')),city,c.city,short,
        ...(/自治州$/.test(city)?[letters(enCity.split(' ')[0])]:[])])learn(k,c);
    }
    const d={level:'county',province,city:c.city,parent:c,county,lon,lat};
    c.rows.push(d);
    if(!county||county===city)continue;
    // One syllable alone is too little to tell a county from anything else.
    if(/^.县$/.test(county)){learn(districtPinyin[i][1]+'xian',d);learn(districtPinyin[i][1],d);learn(county,d);d.bare=districtPinyin[i][1];continue;}
    for(const k of [districtPinyin[i][1],letters(enCounty.replace(/ (?:Xian|Xinqu|Qu|Shi|Qi|District|County)$/i,'')),county,
      ...(/自治[县旗]$/.test(county)?[letters(enCounty.split(' ')[0]),county.replace(/(?:[一-鿿]{1,3}族)+自治[县旗]$/,'')]:[]),
      ...(county.length>2?[county.replace(/(?:新区|[区县市旗])$/,'')]:[])])learn(k,d);
  }
  for(const [province,city,key,lon,lat] of more){
    if([...byCity.values()].some(c=>c.province===province&&c.city===city))continue;
    const c={level:'city',province,city,rows:[],lon,lat};
    byCity.set(province+'|'+city,c);
    for(const k of [key,city,city.replace(/(?:市|林区)$/,'')])learn(k,c);
  }
  for(const row of registeredPlaces){
    const name=compact(row[4].split('|').find(n=>/^.{2,}市$/.test(n))||'');
    if(!name||!provinces[row[1]]||[...lexicon.get(name)||[],...lexicon.get(letters(row[0]))||[]].some(e=>e.province===row[1]))continue;
    const c={level:'city',province:row[1],city:name,rows:[],lon:row[2],lat:row[3]};
    byCity.set(row[1]+'|'+name,c);
    for(const k of [letters(row[0]),name,name.slice(0,-1)])learn(k,c);
  }
  // gz, dg, cd: only taken for a city when it is the only one of its province.
  for(const [key,list] of lexicon){
    const syllables=/^[a-z]+$/.test(key)&&key.match(/(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?[aeiouv]+(?:ng|n(?![aeiouv]))?/g);
    if(!syllables)continue;
    for(const e of list)if(e.level==='city'&&syllables.join('')===key&&syllables.length===e.city.replace(/市$/,'').length){
      const k=syllables.map(v=>v[0]).join('')+'|'+e.province;
      initials.set(k,initials.has(k)&&initials.get(k)!==e?null:e);
    }
  }
  for(const [old,now] of Object.entries(oldNames))for(const e of lexicon.get(now)||[])if(e.level!=='county'||old==='korla')learn(old,e);
  for(const row of registeredPlaces){
    // Cities below a prefecture that the area table lacks, and better points.
    const c=(lexicon.get(letters(row[0]))||[]).find(e=>e.level==='city'&&e.province===row[1]);
    if(c&&row[4].split('|').some(n=>c.city.startsWith(n.replace(/市$/,'')))){c.lon=row[2];c.lat=row[3];}
  }
  for(const c of byCity.values()){
    if(c.lon!==undefined||!c.rows.length)continue;
    // The urban district nearest to the middle of all urban districts.
    const urban=c.rows.filter(d=>/区$/.test(d.county)),use=urban.length?urban:c.rows;
    const middle=k=>use.map(d=>d[k]).sort((a,b)=>a-b)[use.length>>1],x=middle('lon'),y=middle('lat');
    const near=use.reduce((a,b)=>(a.lon-x)**2+(a.lat-y)**2<=(b.lon-x)**2+(b.lat-y)**2?a:b);
    c.lon=near.lon;c.lat=near.lat;
  }
  const fuzzyKeys=[...lexicon.keys()].filter(k=>/^[a-z]{5,}$/.test(k));
  const longest=Math.max(...[...lexicon.keys()].map(k=>k.length));
  // Names in the text, from left to right, covering as many letters as possible.
  function mentions(text){
    const han=/[一-鿿]/.test(text);
    const words=han?[compact(text)]:text.split(/[^\p{L}'’]+/u).map(letters).filter(Boolean);
    const line=words.join(''),edges=new Set([0]);let n=0;for(const w of words)edges.add(n+=w.length);
    const best=Array(line.length+1).fill(null);best[line.length]={got:0,parts:0,list:[]};
    const better=(a,b)=>!b||a.got>b.got||a.got===b.got&&a.parts<b.parts;
    for(let i=line.length-1;i>=0;i--){
      if(edges.has(i)&&!han){let j=i+1;while(!edges.has(j))j++;const rest=best[j];if(rest)best[i]={...rest,missed:(rest.missed||0)+j-i};}
      for(let len=Math.min(longest,line.length-i);len>=2;len--){
        const key=line.slice(i,i+len),hit=lexicon.get(key);
        if(!hit)continue;
        const ends=[i+len];
        if(!han)for(const tail of ['sheng','province','prov','shi','city','municipality','diqu','prefecture','zizhizhou','zizhiqu','zizhixian','meng','xinqu','qu','district','dist','xian','county','qi'])
          if(line.startsWith(tail,i+len)&&(!/^(?:meng|xinqu|qu|district|dist|xian|county|qi)$/.test(tail)||hit.some(e=>e.level!=='province')))ends.push(i+len+tail.length);
        for(const end of ends){
          const rest=best[end];
          if(!rest)continue;
          const now={...rest,got:rest.got+end-i,parts:rest.parts+1,list:[{key,hit,tail:line.slice(i+len,end)},...rest.list]};
          if(better(now,best[i]))best[i]=now;
        }
      }
    }
    const found=best[0]||{list:[],got:0};
    return {list:found.list,missed:line.length-found.got,line};
  }
  const chineseLabel=e=>composeAdminRegion([provinces[e.province],e.city,e.level==='county'?e.county:'']);
  function resolveChina(text,states,callsign){
    const issued=areaOf(callsign),named=new Set(),group=new Set();
    let extra='';
    for(const field of states){
      const words=field.replace(/inner\s+mongolia/ig,'InnerMongolia').split(/[\s/]+/).map(w=>provinceKeys.get(compact(w)));
      const whole=provinceKeys.get(compact(field));
      if(whole)named.add(whole);
      else if(words.length>1&&words.every(Boolean))words.forEach(w=>group.add(w));
      else extra+=' '+field;
    }
    const evidence=p=>(p===issued?3:0)+(named.has(p)?2:0)+(group.has(p)?1:0);
    let {list,missed,line}=mentions(text+extra);
    if(!line)return null;
    if(/[一-鿿]/.test(line)&&missed)return null; // a street address goes to the map service as it is
    let guess=false;
    if(line.length<4&&!list.length){
      const e=initials.get(line+'|'+issued);
      return e?{offline:{lon:e.lon,lat:e.lat,label:chineseLabel(e)}}:null;
    }
    // The licensing group itself, without any place.
    const only=list.map(m=>m.hit.find(e=>e.level==='province')?.province);
    if(only.length>1&&only.every(Boolean)&&new Set(only).size>1&&!missed)return only.includes(issued)?{broad:issued}:{ambiguous:true};
    const bare=m=>m.hit.every(e=>e.level==='county'&&e.bare===m.key);
    if(!list.length||list.every(bare)||missed&&list.every(m=>bare(m)||m.hit.every(e=>e.level==='county'&&!evidence(e.province)))){
      // One wrong, missing or swapped letter, in a province that fits.
      const word=line.replace(/^(?:china|zhongguo)|(?:china|zhongguo|city|shi)$/g,'');
      const near=word.length>=5?fuzzyKeys.filter(k=>worldPlaces.close(k,word)).flatMap(k=>lexicon.get(k)).filter(e=>evidence(e.province)):[];
      if(!near.length)return null;
      list=[{key:word,hit:near,tail:''}];missed=0;guess=true;
    }
    const scored=[];
    for(const m of list)for(const e of m.hit){
      const others=list.filter(o=>o!==m);
      const inText=others.some(o=>o.hit.some(h=>h.level==='province'&&h.province===e.province));
      const clash=!inText&&others.some(o=>o.hit.every(h=>h.level==='province'));
      let score=evidence(e.province)+(inText?3:0)-(clash?2:0)+Math.min(1,m.key.length/20);
      const single=/^(?:Beijing|Shanghai|Tianjin|Chongqing)$/.test(e.province);
      if(e.level==='city')score+=2+(/^(?:shi|city)$/.test(m.tail)?.5:/^(?:qu|xian|district|dist|county|qi)$/.test(m.tail)?-2:0);
      else if(e.level==='province')score+=(others.length?-1:2)+(/^(?:sheng|prov|province|zizhiqu)$/.test(m.tail)?3:0);
      else{
        const withCity=others.some(o=>o.hit.includes(e.parent));
        if(m.key===compact(e.county))score+=.5;
        if(withCity)score+=4;
        else if(e.bare===m.key&&!m.tail)continue;
        else if(!inText&&evidence(e.province)<(missed||guess?2:1)&&(missed||guess||m.hit.length>1||named.size||group.size||issued))continue;
        if(/^(?:qu|xian|district|dist|county|qi|xinqu)$/.test(m.tail))score+=1.5;
        if(single&&!withCity&&!inText&&evidence(e.province)>=3)score+=.5;
      }
      scored.push({e,score,m});
    }
    if(!scored.length)return null;
    const top=Math.max(...scored.map(v=>v.score));
    // Of several places in one text the first counts.
    const lead=scored.filter(v=>v.score>top-.3);
    let first=[...new Set(lead.filter(v=>v.m===lead[0].m).map(v=>v.e))];
    // A municipality is a province and a city at once.
    if(first.length>1&&first.some(e=>e.level==='city'))first=first.filter(e=>e.level!=='province'||!first.some(o=>o.level==='city'&&o.province===e.province));
    let e=first[0];
    // Two records of one county. The map service knows which point is right.
    if(first.length>1&&new Set(first.map(chineseLabel)).size===1)return {offline:{lon:e.lon,lat:e.lat,label:chineseLabel(e)},address:chineseLabel(e).replace(/ · /g,'')};
    if(first.length>1){
      const provincesLeft=new Set(first.map(v=>v.province)),citiesLeft=new Set(first.map(v=>v.city));
      if(provincesLeft.size>1)return {ambiguous:true};
      e=citiesLeft.size===1&&first[0].city?[...byCity.values()].find(c=>c.province===e.province&&c.city===e.city)||e:{level:'province',province:e.province};
    }
    if(e.level==='province'){
      const own=[...byCity.values()].find(c=>c.province===e.province&&c.city===provinces[e.province]);
      if(!own)return {broad:e.province};
      e=own;
    }
    const wrong=named.size===1&&!named.has(e.province);
    return {offline:{lon:e.lon,lat:e.lat,label:chineseLabel(e)},...(wrong&&{corrected:true})};
  }
  // Only search one country or a named province. A licensing group with
  // multiple provinces doesn't identify a unique city or village on its own.
  function localityMatch(code,name,region,allowed){
    const indexes=code==='CN'?[...allowed]:[code],matches=[],specific=[];
    const alias=region&&worldPlaces.aliasRegions(code,region)?.map(compact);let known=alias?.length===1;
    if(!name||indexes.length>1)return;
    for(const index of indexes){
      for(const key of localityBlocks[index]||[])for(const r of rows(key)){
        if(r.code!==code)continue;
        const [state,city]=r.region.split('/'),fits=region&&(compact(region)===compact(state)||alias?.includes(compact(state)));
        if(fits&&!(alias?.length>1))known=true;
        if(code==='CN'&&index!==state)continue;
        const aliases=[r.name,r.ascii].filter(Boolean).map(s=>code==='CN'?norm(s):compact(s));
        if(code==='TW')aliases.push(norm(r.name));
        if(code==='CN'&&city)aliases.push(...aliases.map(k=>norm(city)+k));
        if(!aliases.includes(name))continue;
        matches.push(r);
        if(fits)specific.push(r);
      }
    }
    // Petersburg, Nebraska is not the one in Virginia.
    if(known&&!specific.length)return;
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
        return {address:composeAdminRegion([r[0],cityName(r[1]),r[2]]).replace(/ · /g,'')};
      return {ambiguous:true};
    }
    if(!r)return;
    if(r.length===7)return {offline:{lon:r[5],lat:r[6],label:composeAdminRegion([r[0],cityName(r[1]),r[2]])}};
    const cn=r[4].split('|');
    return {offline:{lon:r[2],lat:r[3],label:composeAdminRegion([provinces[r[1]],cn.find(s=>s.endsWith('市'))||cn[0]||r[0]])}};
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
    if(r)return {offline:{lon:r[5],lat:r[6],label:composeAdminRegion([r[0],cityName(r[1]),r[2]])}};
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
        const china=areaOf(callsign)&&resolveChina(fields[0],[],callsign);
        const moved=china?.offline?{...china,address:china.offline.label.replace(/ · /g,''),corrected:true}:wrongState(fields[0],'',callsign);
        if(moved)return moved;
      }
      return {...(result||{address:address?address+' '+fields.join(' '):full+' '+(countryNames[code]?.[1]||code)}),world};
    }
    const parts=[],allowed=new Set(),groupProvinces=new Set();
    // Resolve full city/district names before splitting off province-like
    // substrings such as An Hui or a district that shares a province name.
    const direct=matchAdmin(norm(full),allowed,full,true);
    if(direct&&!(direct.ambiguous&&(callsign||code==='CN')))return direct;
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
    if(pair&&!pair.ambiguous)return pair;
    if(code==='CN'||areaOf(callsign)){
      const found=resolveChina(fields[0],fields.slice(1),callsign);
      if(found)return found;
    }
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
    // Only a province was entered, perhaps twice. It is not a town of a similar name.
    if(!parts.length&&allowed.size===1)return {broad:[...allowed][0]};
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
    const world=code==='CN'&&!offline?{code,city:address,state:allowed.size===1?[...allowed][0]:'',country:'中国',
      fit:[areaOf(callsign),...allowed].filter(Boolean)}:null;
    return {address:queryText,offline,world};
  }
  // The province is certain, the city is missing or ambiguous.
  const capitals={Anhui:'合肥市',Fujian:'福州市',Gansu:'兰州市',Guangdong:'广州市',Guangxi:'南宁市',Guizhou:'贵阳市',
    Hainan:'海口市',Hebei:'石家庄市',Heilongjiang:'哈尔滨市',Henan:'郑州市',Hubei:'武汉市',Hunan:'长沙市',
    'Inner Mongolia':'呼和浩特市',Jiangsu:'南京市',Jiangxi:'南昌市',Jilin:'长春市',Liaoning:'沈阳市',Ningxia:'银川市',
    Qinghai:'西宁市',Shaanxi:'西安市',Shandong:'济南市',Shanxi:'太原市',Sichuan:'成都市',Tibet:'拉萨市',
    Xinjiang:'乌鲁木齐市',Yunnan:'昆明市',Zhejiang:'杭州市',Beijing:'北京市',Shanghai:'上海市',Tianjin:'天津市',Chongqing:'重庆市'};
  function province(qth,callsign=''){
    const {broad}=query(qth,callsign);
    if(broad)return capital(broad,'（仅省级）');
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
    const main=worldPlaces.aliasRegions(world.code,world.state);
    const state=world.state&&list.filter(r=>compact(r.region)===compact(world.state)||main?.length===1&&compact(r.region)===compact(main[0]));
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
          if(d<best){best=d;label=composeAdminRegion([r[0],cityName(r[1]),...(d<3000?[r[2]]:[])]);}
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
  // Some radios send the right degrees with the wrong hemisphere. That is only
  // certain for a Chinese station whose mirrored point lies in China while the
  // point as sent is in the open sea, or whose mirrored point lies in the very
  // province that issued the callsign.
  function hemisphere(p,callsign,id){
    const chinese=/^46[01]\d{4}(?:\d\d)?$/.test(String(id||''))||/^B[A-IKLR]\d[A-Z]{2,3}(?![A-Z0-9])/i.test(String(callsign||''));
    if(!chinese||!p||p.lat>0&&p.lon>0)return null;
    const fix={...p,lat:Math.abs(p.lat),lon:Math.abs(p.lon)};
    if(fix.lat<18||fix.lat>54||fix.lon<73||fix.lon>136)return null;
    const home=nearby(fix,true);
    if(!home)return null;
    const issued=provinces[areaOf(callsign)];
    if(nearby(p)&&!(issued&&home.includes(issued)))return null;
    return {...fix,corrected:p.lat<0&&p.lon<0?'南北纬和东西经':p.lat<0?'南北纬':'东西经'};
  }
  // A point from the world gazetteer, named like every other Chinese place.
  function domestic(hit,fit){
    const near=[...byCity.values()].flatMap(c=>c.rows).reduce((a,b)=>(a.lon-hit.lon)**2+(a.lat-hit.lat)**2<(b.lon-hit.lon)**2+(b.lat-hit.lat)**2?a:b);
    if(fit?.length&&!fit.includes(near.province))return null;
    return {...hit,label:composeAdminRegion([provinces[near.province],hit.label.split(' · ').at(-1)])};
  }
  // Provinces with a county within 80 km. Near a border these are several.
  function provincesAt(p){
    const found=new Set();
    for(const c of byCity.values())for(const d of c.rows)
      if(!found.has(c.province)&&Math.abs(d.lat-p.lat)<.8&&haversineMeters(p.lat,p.lon,d.lat,d.lon)<80000)found.add(c.province);
    return found;
  }
  return {query,nearby,province,byCallsign,region,hemisphere,domestic,provincesAt};
}
let stationPlaces=buildStationPlaces({registeredPlaces,cityAliases,adminAreas,districtPinyin,
  placeVariants,countryAliases,countryNames,localityCells,localityBlocks,names:bundledGeo.names});
const registeredQuery=(qth,callsign)=>stationPlaces.query(qth,callsign);
const nearbyAdmin=p=>stationPlaces.nearby(p,true);
const nearbyPlace=p=>stationPlaces.nearby(p);
