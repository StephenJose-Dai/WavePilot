'use strict';
// Load only the country group needed by this QTH. Do not load arbitrary paths.
// How the state field of the public DMR user list names the regions of the
// gazetteer. Derived by counting where the towns of each spelling lie.
const stateRegions={"AD":{"allregions":"Andorra la Vella|Escaldes-Engordany|Encamp|La Massana"},
"AR":{"caba":"Buenos Aires F.D.","ciudaddebuenosaires":"Buenos Aires F.D."},
"AT":{"tirol":"Tyrol","wien":"Vienna","kaernten":"Carinthia","oberoesterreich":"Upper Austria","niederoesterreich":"Lower Austria","steiermark":"Styria"},
"AW":{"allregions":""},
"BA":{"allregions":"Federation of B&H|Srpska"},
"BD":{"allregions":"Dhaka Division|Khulna Division|Rajshahi Division|Chittagong"},
"BE":{"westvlaanderen":"Flanders","brussels":"Brussels Capital","oostvlaanderen":"Flanders","limburg":"Flanders","luxembourg":"Wallonia","liege":"Wallonia","hainaut":"Wallonia","namur":"Wallonia","antwerpen":"Flanders","vlaamsbrabant":"Flanders","walbrabant":"Wallonia","brabantwallon":"Wallonia","brusselshoofdstedelijkgewest":"Brussels Capital","antwerp":"Flanders","luxemburg":"Wallonia"},
"BH":{"bahrain":"Southern Governorate|Manama"},
"BR":{"distritofederal":"Federal District"},
"BY":{"allregions":"Homyel’ Voblasc’|Mogilev|Grodnenskaya|Brest"},
"CA":{"newfoundland":"Newfoundland and Labrador"},
"CH":{"stgallen":"Saint Gallen","baselcountry":"Basel-Landschaft","appenzellouterrhodes":"Appenzell Ausserrhoden","grigionigrisons":"Grisons"},
"CL":{"coquimbo":"Coquimbo Region","tarapac":"Tarapacá|Arica y Parinacota Region","regmetrdesantiago":"Santiago Metropolitan","loslagos":"Los Lagos Region|Los Ríos Region","magallanes":"Region of Magallanes","maule":"Maule Region","losrios":"Los Ríos Region","laaraucania":"Araucania","ohiggins":"O'Higgins Region","aisen":"Aysén"},
"CO":{"valledelcauca":"Valle del Cauca Department","magdalena":"Magdalena Department","quindio":"Quindío Department|Antioquia|Huila Department","santander":"Santander Department","huila":"Huila Department","tolima":"Tolima Department","caldas":"Caldas Department","rosaralda":"Risaralda Department"},
"CR":{"sancarlos":"Alajuela Province|San José|Heredia Province","alajuela":"Alajuela Province","heredia":"Heredia Province|San José|Guanacaste Province","cartago":"Cartago Province","limon":"Limón Province|Puntarenas Province"},
"CY":{"allregions":"Pafos|Nicosia|Ammochostos|Limassol|Larnaka"},
"CZ":{"southmoravianregion":"South Moravian","karlovyvaryregion":"Carlsbad Region","centralbohemianregion":"Central Bohemia","vysocinaregion":"Vysocina","pilsenregion":"Plzeň Region","zlinregion":"Zlín"},
"DE":{"niedersachsenbremen":"Lower Saxony","bayern":"Bavaria","sachsenanhaltmecklenburgvorpommen":"Saxony-Anhalt|Mecklenburg-Vorpommern","nordrheinwestfalen":"North Rhine-Westphalia","niedersachsen":"Lower Saxony","sachsenanhalt":"Saxony-Anhalt","badenwuerttemberg":"Baden-Wurttemberg","rheinlandpfalzsaarland":"Rheinland-Pfalz","sachsen":"Saxony","hessen":"Hesse","berlinbrandenburg":"Brandenburg","sachsenthueringen":"Saxony|Thuringia","thuringen":"Thuringia","hamburgschleswigholstein":"Schleswig-Holstein"},
"DK":{"hovedstaden":"Capital Region","midtjylland":"Central Jutland","syddanmark":"South Denmark","sjaelland":"Zealand|Capital Region","nordjylland":"North Denmark"},
"DO":{"santodomingo":"Santo Domingo Province|Nacional","distritonacional":"Nacional|Santo Domingo Province","santiago":"Santiago Province","valverde":"Valverde Province"},
"EE":{"allregions":"Harjumaa|Ida-Virumaa|Pärnumaa|Raplamaa"},
"ES":{"gipuzkoa":"Basque Country","castellon":"Valencia","badajoz":"Extremadura","laspalmas":"Canary Islands","cordoba":"Andalusia","alicante":"Valencia","caceres":"Extremadura","sevilla":"Andalusia","salamanca":"Castille and León","ourense":"Galicia","leon":"Castille and León","burgos":"Castille and León","navarra":"Navarre","lerida":"Catalonia","girona":"Catalonia","malaga":"Andalusia","acoruna":"Galicia","baleares":"Balearic Islands","cadiz":"Andalusia","barcelona":"Catalonia","jaen":"Andalusia","almeria":"Andalusia","santacruzdetenerife":"Canary Islands","huesca":"Aragon","vizcaya":"Basque Country","pontevedra":"Galicia","ciudadreal":"Castille-La Mancha","tarragona":"Catalonia","huelva":"Andalusia","zaragoza":"Aragon","granada":"Andalusia","alava":"Basque Country","lugo":"Galicia","soria":"Castille and León","palencia":"Castille and León","teruel":"Aragon","valladolid":"Castille and León","guadalajara":"Castille-La Mancha","segovia":"Castille and León","zamora":"Castille and León","avila":"Castille and León","toledo":"Castille-La Mancha","albacete":"Castille-La Mancha","cuenca":"Castille-La Mancha"},
"FO":{"allregions":"Streymoy|Sandoy"},
"FR":{"nouvelleaquitaine":"New Aquitaine","normandie":"Normandy","bretagne":"Brittany","alsace":"Grand Est"},
"GB":{"isleofman":"Scotland|England"},
"GE":{"allregions":"Tbilisi|Shida Kartli|Adjara"},
"GF":{"allregions":"Guyane"},
"GR":{"peloponnisos":"Peloponnese|West Greece","kriti":"Crete","attikistereaelladadytikiellada":"Attica","anatolikimakedoniakaithraki":"East Macedonia and Thrace|Central Macedonia","dodecanese":"South Aegean","dytikimakedoniakentrikimakedonia":"Central Macedonia|West Macedonia","ipeiros":"Epirus","naegean":"North Aegean|South Aegean","thessalia":"Thessaly"},
"GT":{"allregions":"Guatemala|Huehuetenango|Chiquimula|Escuintla|Zacapa|Quetzaltenango"},
"HN":{"cortesyyoro":"Cortés Department|Yoro Department"},
"HR":{"cityofzagreb":"Zagreb|Zagreb County","osijekbaranja":"County of Osijek-Baranja"},
"HU":{"eszakmagyarorszag":"Nógrád|Borsod-Abaúj-Zemplén|Győr-Moson-Sopron|Hajdú-Bihar|Komárom-Esztergom","delalfold":"Bekes County|Csongrád|Jász-Nagykun-Szolnok|Bács-Kiskun","pest":"Pest County","nyugatdunantul":"Győr-Moson-Sopron|Veszprém|Komárom-Esztergom|Zala County|Fejér|Vas County","deldunantul":"Tolna County|Baranya|Somogy County","eszakalfold":"Hajdú-Bihar|Pest County|Bekes County|Jász-Nagykun-Szolnok|Szabolcs-Szatmár-Bereg|Csongrád","kozepdunantul":"Fejér|Komárom-Esztergom|Veszprém|Somogy County"},
"ID":{"dkijakarta":"East Java|Jakarta|Banten","jawatengah":"Central Java","jawabarat":"West Java","diyogyakarta":"Yogyakarta","kalimantanselatan":"South Kalimantan","jawatimur":"East Java","kalimantantimur":"East Kalimantan","sumaterautara":"North Sumatra","sulawesiselatan":"South Sulawesi","nusatenggarabarat":"West Nusa Tenggara","kepulauanriau":"Riau|Riau Islands","sumateraselatan":"South Sumatra","sumaterabarat":"West Sumatra","papuabarat":"West Papua|Southwest Papua","sulawesitengah":"Central Sulawesi","sulawesiutara":"North Sulawesi","kalimantanbarat":"West Kalimantan","kalimantanutara":"North Kalimantan"},
"IE":{"allregions":"Leinster|Munster|Connacht"},
"IL":{"central":"Central District|Tel Aviv","southern":"Southern District","northern":"Northern District|Haifa"},
"IN":{"orissa":"Odisha"},
"IR":{"teheran":"Tehran|East Azerbaijan|Zanjan"},
"IS":{"allregions":"Capital Region"},
"IT":{"lazioumbriasardinia":"Lazio|Sardinia|Umbria","piedmontliguriaaosta":"Piedmont|Liguria","venetotrentinoaafriulivg":"Veneto|Friuli Venezia Giulia|Trentino-Alto Adige","apuliabasilicata":"Apulia","molisecampaniacalabria":"Campania|Calabria","marcheabruzzo":"Abruzzo|The Marches"},
"JP":{"shinetsu":"Nagano|Niigata","tohoku":"Miyagi|Iwate|Akita|Aomori|Fukushima","shikoku":"Ehime|Kagawa|Kochi","kanto":"Tokyo|Chiba|Saitama|Kanagawa","chugoku":"Okayama|Hiroshima|Yamaguchi","kyushu":"Fukuoka|Oita|Kumamoto|Miyazaki","hokuriku":"Toyama|Fukui|Ishikawa","kinki":"Hyōgo|Osaka|Shiga","tokai":"Aichi|Shizuoka|Gifu"},
"KR":{"busansi":"Busan|Gyeongsangnam-do|Jeollanam-do","kyungkido":"Gyeonggi-do","kyungsangnamdo":"Gyeongsangnam-do","chejudo":"Jeju-do","kyungsangbukdo":"Gyeongsangbuk-do","daekusi":"Daegu|Seoul|Gyeongsangbuk-do","inchonsi":"Incheon|Gyeonggi-do","chungchongnamdo":"Chungcheongnam-do","daejeonsi":"Daejeon|Sejong-si|Seoul","chungchongbukdo":"North Chungcheong|Busan|Jeollabuk-do","gyeonggiprovince":"Gyeonggi-do","jeonllanamdo":"Jeollanam-do","jeonllabukdo":"Jeollabuk-do","kwangjusi":"Gyeonggi-do|Gwangju|Busan"},
"KW":{"kuwait":"Al Asimah|Hawalli"},
"KZ":{"pavlodar":"Pavlodar Region|North Kazakhstan","akmola":"Aqmola|Astana"},
"LC":{"saintlucia":"Vieux-Fort|Castries|Soufrière|Gros-Islet"},
"LI":{"allregions":"Vaduz|Schaan|Ruggell|Schellenberg"},
"LK":{"allregions":"Western Province|Southern Province"},
"LU":{"allregions":"Esch-sur-Alzette|Luxembourg|Capellen|Mersch"},
"MA":{"allregions":"Rabat-Salé-Kénitra|Tanger-Tetouan-Al Hoceima|Fes-Meknes"},
"MD":{"allregions":"Transnistria|Chișinău Municipality|Ialoveni"},
"ME":{"allregions":"Podgorica|Berane|Herceg Novi|Opština Nikšić|Pljevlja"},
"MO":{"allregions":"|Saint Francis Xavier"},
"MQ":{"fortdefrance":"Martinique"},
"MT":{"allregions":""},
"MX":{"bajacalifornianorte":"Baja California"},
"MY":{"spratlyis":"Penang|Kuala Lumpur|Melaka|Perak"},
"NL":{"noordholland":"North Holland","zuidholland":"South Holland","noordbrabant":"North Brabant"},
"NO":{"troendelag":"Trøndelag","moereogromsdal":"Møre og Romsdal","ostfold":"Østfold"},
"NZ":{"northisland2":"Wellington Region|Manawatu-Wanganui","southisland":"Canterbury|Otago|Southland","northisland1":"Waikato Region|Wellington Region|Auckland|Bay of Plenty"},
"OM":{"allregions":"Muscat|Dhofar|Southeastern Governorate|Ad Dhahirah"},
"PH":{"ilocosregion":"Ilocos","northernluzon":"Central Luzon|Ilocos|Cordillera","autonomousregion":"Autonomous Region in Muslim Mindanao|National Capital Region"},
"PK":{"allregions":"Punjab|Islamabad|Khyber Pakhtunkhwa|Sindh"},
"PL":{"lodzkie":"Łódź Voivodeship","zachodniopomorskie":"West Pomerania","pomorskie":"Pomerania","mazowieckie":"Mazovia","malopolskie":"Lesser Poland","podlaskie":"Podlasie","opolskie":"Opole Voivodeship","lubelskie":"Lublin","dolnoslaskie":"Lower Silesia","podkarpackie":"Subcarpathia","wielkopolskie":"Greater Poland","slaskie":"Silesia","warminskomazurskie":"Warmia-Masuria","lubuskie":"Lubusz"},
"PR":{"puertorico":"Cataño|Hormigueros|Aguadilla|Arecibo|Río Grande|Cabo Rojo"},
"PT":{"regiaonorte":"Porto|Aveiro|Braga","regiaodelisboa":"Lisbon|Setúbal","regiaocentro":"Leiria|Coimbra|Aveiro","regiaodealgarve":"Faro","regiaodealentejo":"Portalegre|Santarém|Setúbal"},
"RE":{"allregions":"Reunion"},
"RO":{"bucurestiilfov":"Ilfov","brasovcovasnaharghitamuressibiu":"Mureș County|Brașov County","argesdoljgorjmehedintioltvalcea":"Arges|Mehedinți County","brailaconstantagalatitulceavrancea":"Galați County|Constanța County|Vrancea|Brăila County|Tulcea County","bacaubotosaniiasineamtsuceavavaslui":"Bacău County|Neamț County|Iași County|Botoșani County|Suceava|Vaslui County","hunedoaratimis":"Timiș County|Hunedoara County"},
"RS":{"allregions":"Central Serbia|Vojvodina"},
"SA":{"ashsharqiyyah":"Eastern Province","riyadh":"Riyadh Region|Mecca Region|Northern Borders Region|'Asir Region"},
"SG":{"singapore":""},
"SI":{"pomurska":"Municipality of Križevci|Municipality of Tišina|Municipality of Gornja Radgona|Municipality of Sveti Jurij ob Ščavnici|Ljutomer|Urban Municipality of Murska Sobota","posavska":"Municipality of Radeče|Municipality of Brežice","koroska":"Municipality of Ravne na Koroškem|Municipality of Radlje ob Dravi|Municipality of Črna na Koroškem","zasavska":"Municipality of Zagorje ob Savi|Municipality of Hrastnik|Municipality of Trbovlje|Municipality of Litija","primorskonotranjska":"Municipality of Postojna|Municipality of Ilirska Bistrica|Municipality of Cerknica","jugovzhodnaslovenija":"Urban Municipality of Novo Mesto|Municipality of Slovenska Bistrica|Municipality of Metlika|Urban Municipality of Koper","obalnokraska":"Municipality of Piran|Municipality of Divača|Urban Municipality of Koper"},
"SK":{"banskobystrickyzilinsky":"Banská Bystrica Region|Žilina Region","kosickypresovsky":"Prešov Region|Košice Region","bratislavsky":"Bratislava Region","nitrianskytrencianskytrnavsky":"Trnava Region|Nitra Region|Trenčín Region"},
"SM":{"allregions":"San Marino|Borgo Maggiore|Domagnano|Serravalle"},
"SV":{"allregions":"San Miguel Department|San Salvador Department|Santa Ana Department|Ahuachapan"},
"TH":{"ranong":"Ranong province|Chumphon","loburi":"Lopburi"},
"TW":{"southerntaiwan":"Taiwan|Takao","northerntaiwan":"Taiwan|Taipei","centraltaiwan":"Taiwan"},
"UY":{"montevideo":"Maldonado|Montevideo Department|Lavalleja|Rocha Department|Paysandú Department|Canelones","rocha":"Rocha Department","flores":"Paysandú Department|Flores Department|Montevideo Department"},
"VE":{"distritocapital":"Vargas|Táchira"},
"VN":{"vietnam":"Da Nang City|Hanoi|Quang Tri"},
"ZA":{"cape":"Western Cape"}};
const worldPlaces=(()=>{
  const loaded=new Map(),loading=new Map();
  let index=gazetteerBlocks,reader=null;
  function use(groups,read){
    for(const pending of loading.values())pending.finish(null);
    loaded.clear();index=groups;reader=read;
  }
  function install(id,block){
    if(reader)return;
    loaded.set(id,block);
    if(loaded.size>3)loaded.delete(loaded.keys().next().value);
    loading.get(id)?.finish(block);
  }
  function load(code){
    const id=index[code];
    if(!Number.isInteger(id))return null;
    if(loaded.has(id))return loaded.get(id);
    if(loading.has(id))return loading.get(id).promise;
    if(reader){
      const source=reader;
      const promise=source(id).catch(()=>null).then(block=>{
        if(reader!==source)return null;
        loading.delete(id);
        if(block){
          loaded.set(id,block);
          if(loaded.size>3)loaded.delete(loaded.keys().next().value);
        }
        return block;
      });
      loading.set(id,{promise,finish:()=>loading.delete(id)});
      return promise;
    }
    const tag=document.createElement('script');
    let done;
    const promise=new Promise(resolve=>{done=resolve;});
    const timer=setTimeout(()=>finish(null),5000);
    function finish(block){
      if(loading.get(id)?.promise!==promise)return;
      clearTimeout(timer);loading.delete(id);tag.remove();done(block);
    }
    loading.set(id,{promise,finish});
    tag.onerror=()=>finish(null);
    tag.src='gazetteer/'+id+'.js';document.head.appendChild(tag);
    return promise;
  }
  const key=s=>s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  // One substitution, extra/missing character, or adjacent transposition.
  function close(a,b){
    if(a===b)return true;
    if(Math.min(a.length,b.length)<5||Math.abs(a.length-b.length)>1)return false;
    if(a.length>b.length)return close(b,a);
    let n=0;
    while(n<a.length&&a[n]===b[n])n++;
    if(a.length!==b.length)return a.slice(n)===b.slice(n+1);
    return a.slice(n+1)===b.slice(n+1)||
      (a[n]===b[n+1]&&a[n+1]===b[n]&&a.slice(n+2)===b.slice(n+2));
  }
  const aliasRegions=(code,state)=>stateRegions[code]?.[key(state||'')]?.split('|')||null;
  // The same town as people type it: with "City", a county or the state behind it.
  async function search(world){
    const {city,state}=world,text=String(city||'').trim();
    const drop=text.split(/\s+/).filter(w=>key(w)!==key(state||'')).join(' ');
    const tries=[text,drop,text.replace(/\s+(?:city|town|village|municipality|si|shi|gun|gu)$/i,''),text.split(/\s{2,}|\s*[(,]/)[0],
      text.replace(/([aou])e/gi,'$1'),text.replace(/aa/gi,'a'),text.replace(/([ou])\1/gi,'$1'),
      text.replace(/^st\.?\s+/i,'Saint '),text.replace(/^(?:near|nr\.?|city of|town of)\s+/i,'')];
    for(const name of new Set(tries)){
      const hit=name&&await find({...world,city:name});
      if(hit)return hit;
    }
    return null;
  }
  async function find({code,city,state,country}){
    const name=key(city);
    if(name.length<2)return null;
    const regions=(await load(code))?.[code];
    if(!regions)return null;
    const requested=key(state||'');
    const all=Object.entries(regions);
    const alias=aliasRegions(code,state)?.map(key);
    const specific=all.filter(([abbr,[region]])=>requested&&([key(abbr),key(region)].includes(requested)||alias?.includes(key(region))));
    const matches=[];
    let best=0;
    for(const [, [region,rows]] of specific.length?specific:all){
      for(const row of rows.split(';')){
        const [x,y,label,aliases,borough]=row.split('|');
        const names=aliases.split(' ');
        let score=names.includes(name)?4:0;
        if(!score&&specific.length&&name.length>=6&&names.some(s=>close(s,name)))score=1;
        if(!score)continue;
        if(key(label)===name)score++;
        if(borough==='0')score++;
        if(score<best)continue;
        if(score>best){matches.length=0;best=score;}
        matches.push({lon:+x,lat:+y,label:composeAdminRegion([country,region,label])});
      }
    }
    // A licensing area is a hint only: it may reach further than the regions listed.
    if(!matches.length)return alias?.length>1&&specific.length?find({code,city,state:'',country}):null;
    if(matches.length>1)return {ambiguous:true};
    return {offline:matches[0]};
  }
  return {install,search,close,use,aliasRegions};
})();
