'use strict';
const $ = id => document.getElementById(id);
const MODES = ['DMR','M17','YSF','FCS','P25','NXDN','REF','XRF','DCS','IAX'];
const PAGE_TITLES_BY_LANG = {
  'zh-CN':{radio:'电台控制台',servers:'服务器列表',qso:'通联记录',status:'设备状态',permissions:'权限查看',accounts:'账户与身份',audio:'音频与设备',plugins:'声码器与插件',location:'位置与地图',logs:'系统日志',about:'关于软件',more:'更多功能'},
  'zh-TW':{radio:'電台控制台',servers:'伺服器列表',qso:'通聯記錄',status:'設備狀態',permissions:'權限查看',accounts:'帳戶與身份',audio:'音訊與設備',plugins:'聲碼器與外掛',location:'位置與地圖',logs:'系統日誌',about:'關於軟體',more:'更多功能'},
  en:{radio:'Radio Console',servers:'Server List',qso:'QSO Records',status:'Device Status',permissions:'Permissions',accounts:'Accounts & Identity',audio:'Audio & Devices',plugins:'Vocoders & Plugins',location:'Location & Map',logs:'System Logs',about:'About',more:'More'}
};
const PAGE_TITLES = PAGE_TITLES_BY_LANG['zh-CN'];

const defaultState = {
  fontScale:100,
  mode:'DMR',host:'',module:'A',slot:'2',cc:'0',tgid:'91',privateCall:false,can:'0',m17Rate:'Voice Full',ysfMode:'VW',ysfRate:'Voice Full',p25Target:'31153',nxdnTarget:'10',nxdnRan:'0',iaxNode:'',
  callsign:'',dmrid:'',essid:'02',mycall:'',urcall:'CQCQCQ',rptr1:'',rptr2:'',userText:'',profileLat:'0',profileLon:'0',profileLocation:'',profileDescription:'WavePilot',profileUrl:'https://www.qrz.com',softwareId:'20261213',packageId:'MMDVM_WavePilot',dmrOptions:'',
  micGain:50,outputVolume:105,voiceEffect:'off',voiceAi:null,voicePitch:0,voiceTone:0,voiceTweaks:{},voiceCodec:true,voiceUsual:0,voiceColour:null,agc:true,swtx:true,swrx:true,noiseSuppression:true,echoCancellation:true,recording:false,recordUplink:true,recordDownlink:true,recordFormat:'wav',recordPath:'Recordings/',captureDevice:'系统默认麦克风',playbackDevice:'系统默认扬声器',ipv6:true,language:'zh-CN',theme:'dark',
  serverSource:'official',customServer:'',syncPolicy:'启动时检查 + 手动同步',pluginSource:'pizzanbeer',pluginUrl:'',pluginArch:'Windows x64',logRetentionYears:2,logRetentionDays:0,logRetentionHours:0,logRetentionMinutes:0,logRetentionSeconds:0,
  shareCoarse:false,aliasEnabled:true,accessLookup:true,aliasText:'',aliasStyle:'',aliasNote:'',proxyMode:'direct',proxyHost:'',proxyPort:'',proxyUser:'',dbAuto:false,dbEvery:1,dbUnit:'day',dbSource:'',
  autoConnect:true,credentialScope:'auto',savedNodes:{},selectedHosts:{},manualHosts:{},gpsMode:'',gpsLat:null,gpsLon:null
};
let state={...defaultState},initialSelection='',manualHosts={};
function applyFontScale(value){
  const n=Number(value);
  const size=Number.isFinite(n)&&n>=85&&n<=150?Math.round(n/5)*5:defaultState.fontScale;
  state.fontScale=size;
  document.documentElement.style.fontSize=size+'%';
  document.documentElement.classList.toggle('large-text',size>110);
  $('fontScale').value=String(size);
  $('fontValue').textContent=size+'%';
  $('fontScale').setAttribute('aria-valuetext',size+'%');
  if(amapPort)renderStationMap();
}
function restoreSettings(){
state={...defaultState,...JSON.parse(storage.getItem('wavepilot-app-full')||'{}')};
const oldDescription=state.profileDescription;
state.profileDescription='WavePilot';
state.softwareId='20261213';state.packageId='MMDVM_WavePilot';
if(oldDescription&&oldDescription!=='WavePilot'){
  const old=JSON.parse(storage.getItem('wavepilot-app-full')||'{}');
  delete old.profileDescription;
  storage.setItem('wavepilot-app-full',JSON.stringify(old)).catch(()=>{});
}
applyFontScale(state.fontScale);
if(!['wav','flac','aiff','mulaw'].includes(state.recordFormat))state.recordFormat='wav';
$('locationBroadcastToggle').checked=true;
if(state.callsign==='N0CALL'){state.callsign='';if(state.mycall==='N0CALL')state.mycall='';}
if(!state.pluginSource||state.pluginSource==='builtin')state.pluginSource='pizzanbeer';
// TX is permanently click-to-toggle; discard any former time-limit and press/hold preferences.
delete state.txTimeout;
// Location permission and coordinates are session-only: discard any legacy persisted values.
delete state.gpsMode; delete state.gpsLat; delete state.gpsLon; delete state.profileLat; delete state.profileLon; delete state.profileLocation; delete state.txTimeout; state.gpsMode=''; state.gpsLat=null; state.gpsLon=null; state.profileLat=''; state.profileLon=''; state.profileLocation='';
state.savedNodes=state.savedNodes||{};
initialSelection=state.selectedHosts?.[state.mode]||state.host;
manualHosts=state.manualHosts||{};state.selectedHosts=state.selectedHosts||{};
}
let connected=false,connecting=false,transmitting=false,sessionStart=null,sessionTimer=null;
let txMeter=0,rxMeter=0,rxTime=0;
let animationFrame=0,frame=0,gpsAccuracy=null,gpsUpdatedAt=null,ipRefreshTimer=null,logs={system:[],server:[],plugin:[],error:[]},activeLog='system',qsoFilter='all';


let restoring=true;
let qsoRecords=[],qsoSegments=[];
let activeQsoSession=null,activeQsoSegment=null,qsoParticipantMap=new Map(),qsoSegmentSequence=0;

let mapOwnPosition=null,mapRemotePosition=null,mapAutoFit=true,stationMapState={centerLat:35.5,centerLon:104.2,zoom:8,dragging:false,pointerX:0,pointerY:0,centerWorldX:0,centerWorldY:0};
let networkInfo={publicIpv4:null,publicIpv6:null,serverIps:[],remotePeerIp:null};
const $all = (sel,root=document)=>Array.from(root.querySelectorAll(sel));

const I18N = {
  'zh-CN': {
    brandTitle:'频航 <b>WavePilot</b>', brandSubtitle:'DIGITAL RADIO', sideLabelConsole:'运行台', sideLabelConfig:'配置管理', sideLabelMaintenance:'维护',
    navRadio:'电台控制台', participantRosterLabel:'本次参与台站', remoteSpeakerState:'监听中', navServers:'服务器列表', serverPageHeading:'服务器列表', serverListSourceTitle:'服务器列表来源配置', serverListSourceLabel:'服务器列表来源', navQso:'通联记录', navStatus:'设备状态', navAccounts:'账户与身份', navAudio:'音频与设备', navPlugins:'声码器与插件', navLocation:'位置与地图', navLogs:'系统日志', navAbout:'关于软件', navMore:'更多',
    radioControlTitle:'通信控制', liveQsoTitle:'实时通联', pttTitle:'发射控制', pttInstructionStart:'当前支持节点监听', pttInstructionStop:'语音发射尚未开放', quickSettingsTitle:'快速设置', quickSettingsMore:'全部设置 ↗',
    recordToggleTitle:'自动录音', recordToggleHelp:'默认关闭；开启后上下行分轨', ipv6ToggleTitle:'IPv6 优先', ipv6ToggleHelp:'服务器支持时优先使用 IPv6', weatherTitle:'双方天气', weatherLocalLabel:'本机天气', weatherRemoteLabel:'对方天气', prefTitle:'界面偏好', prefTag:'语言 · 主题', languageLabel:'显示语言', themeLabel:'界面主题', prefHelp:'默认采用中文简体与暗黑主题。自动模式会在 07:00-18:59 使用白天主题，其余时段切换为暗黑主题。', footerText:'戴戴的Linux版权所有 · ', connect:'连接', disconnect:'断开', standby:'待机', weatherWaiting:'等待定位', weatherPending:'待刷新', localWaiting:'等待定位', remoteWaiting:'等待对方位置',
    identitySyncTitle:'官方登记资料自动同步',identitySyncIntro:'首次输入呼号或 DMR ID 作为查询索引，WavePilot 会从 RadioID.net 获取登记资料；以后启动时自动重新核对。登记姓名、呼号、DMR ID 和登记 QTH 不通过手工输入伪造。',identityQueryLabel:'查询索引（呼号 / DMR ID）',lookupRadioIdentityLabel:'⌕ 查询并自动填写',radioIdTitle:'RadioID.net',identityNameLabel:'登记姓名',identityQthLabel:'登记 QTH',identityUpdatedLabel:'最后核对',radioIdTokenLabel:'RadioID API Token（可选）',radioIdPolicyNote:'保存或查询时加密保存令牌。此处只进行单条精确查询，整库在「服务器列表 → 数据库更新」中按需下载，仅供本机使用。商业产品、公开分发或批量用途须遵守 RadioID 数据使用政策并取得所需批准。',brandMeisterTitle:'BrandMeister',bmAccountLabel:'网络账户',bmHotspotLabel:'热点配置',bmTgLabel:'静态 / 动态 TG',bmDeviceLabel:'登记热点 / 中继',bmApiKeyLabel:'BrandMeister API Key（可选）',bmApiPolicyNote:'不要填写 BrandMeister 登录密码。API Key 权限敏感；WavePilot 只执行只读 GET 请求，保存或查询时将密钥写入本机加密配置库，不修改远端配置。建议单独创建并可随时撤销。',identityQueryPlaceholder:'输入本人的呼号或数字 ID',
    langOptions:{'zh-CN':'中文简体','zh-TW':'中文繁體','en':'English'}, themeOptions:{dark:'暗黑',light:'白天',auto:'自动'}
  },
  'zh-TW': {
    brandTitle:'頻航 <b>WavePilot</b>', brandSubtitle:'DIGITAL RADIO', sideLabelConsole:'運行台', sideLabelConfig:'配置管理', sideLabelMaintenance:'維護',
    navRadio:'電台控制台', participantRosterLabel:'本次參與台站', remoteSpeakerState:'監聽中', navServers:'伺服器列表', serverPageHeading:'伺服器列表', serverListSourceTitle:'伺服器列表來源設定', serverListSourceLabel:'伺服器列表來源', navQso:'通聯記錄', navStatus:'設備狀態', navAccounts:'帳戶與身份', navAudio:'音訊與設備', navPlugins:'聲碼器與外掛', navLocation:'位置與地圖', navLogs:'系統日誌', navAbout:'關於軟體', navMore:'更多',
    radioControlTitle:'通信控制', liveQsoTitle:'即時通聯', pttTitle:'發射控制', pttInstructionStart:'目前支援節點監聽', pttInstructionStop:'語音發射尚未開放', quickSettingsTitle:'快速設定', quickSettingsMore:'全部設定 ↗',
    recordToggleTitle:'自動錄音', recordToggleHelp:'預設關閉；開啟後上下行分軌', ipv6ToggleTitle:'IPv6 優先', ipv6ToggleHelp:'伺服器支援時優先使用 IPv6', weatherTitle:'雙方天氣', weatherLocalLabel:'本機天氣', weatherRemoteLabel:'對方天氣', prefTitle:'介面偏好', prefTag:'語言 · 主題', languageLabel:'顯示語言', themeLabel:'介面主題', prefHelp:'預設採用中文繁體與暗黑主題。自動模式會在 07:00-18:59 使用白天主題，其餘時段切換為暗黑主題。', footerText:'戴戴的Linux版權所有 · ', connect:'連線', disconnect:'中斷', standby:'待機', weatherWaiting:'等待定位', weatherPending:'待重新整理', localWaiting:'等待定位', remoteWaiting:'等待對方位置',
    identitySyncTitle:'官方登記資料自動同步',identitySyncIntro:'首次輸入呼號或 DMR ID 作為查詢索引，WavePilot 會從 RadioID.net 取得登記資料；之後啟動時自動重新核對。登記姓名、呼號、DMR ID 與登記 QTH 不透過手動輸入偽造。',identityQueryLabel:'查詢索引（呼號 / DMR ID）',lookupRadioIdentityLabel:'⌕ 查詢並自動填入',radioIdTitle:'RadioID.net',identityNameLabel:'登記姓名',identityQthLabel:'登記 QTH',identityUpdatedLabel:'最後核對',radioIdTokenLabel:'RadioID API Token（選填）',radioIdPolicyNote:'儲存或查詢時加密儲存權杖。此處僅進行單筆精確查詢，整庫在「伺服器列表 → 資料庫更新」中按需下載，僅供本機使用。商業產品、公開散布或大量用途須遵守 RadioID 資料使用政策並取得所需核准。',brandMeisterTitle:'BrandMeister',bmAccountLabel:'網路帳戶',bmHotspotLabel:'熱點設定',bmTgLabel:'靜態 / 動態 TG',bmDeviceLabel:'登記熱點 / 中繼',bmApiKeyLabel:'BrandMeister API Key（選填）',bmApiPolicyNote:'請勿填寫 BrandMeister 登入密碼。API Key 權限敏感；WavePilot 僅執行唯讀 GET 請求，儲存或查詢時將金鑰寫入本機加密設定庫，不修改遠端設定。建議單獨建立並可隨時撤銷。',identityQueryPlaceholder:'输入本人的呼号或数字 ID',
    langOptions:{'zh-CN':'中文简体','zh-TW':'中文繁體','en':'English'}, themeOptions:{dark:'暗黑',light:'白天',auto:'自動'}
  },
  en: {
    brandTitle:'WavePilot', brandSubtitle:'DIGITAL RADIO', sideLabelConsole:'Operations', sideLabelConfig:'Configuration', sideLabelMaintenance:'Maintenance',
    navRadio:'Radio Console', participantRosterLabel:'Stations in this session', remoteSpeakerState:'Monitoring', navServers:'Server List', serverPageHeading:'Server List', serverListSourceTitle:'Server List Source Settings', serverListSourceLabel:'Server List Source', navQso:'QSO Records', navStatus:'Device Status', navAccounts:'Accounts & Identity', navAudio:'Audio & Devices', navPlugins:'Vocoders & Plugins', navLocation:'Location & Map', navLogs:'System Logs', navAbout:'About', navMore:'More',
    radioControlTitle:'Session Control', liveQsoTitle:'Live QSO', pttTitle:'Transmit Control', pttInstructionStart:'Monitoring only', pttInstructionStop:'Voice TX unavailable', quickSettingsTitle:'Quick Settings', quickSettingsMore:'Open full settings ↗',
    recordToggleTitle:'Auto Recording', recordToggleHelp:'Off by default; when enabled, uplink and downlink are split.', ipv6ToggleTitle:'Prefer IPv6', ipv6ToggleHelp:'Use IPv6 first when the server supports it.', weatherTitle:'Weather', weatherLocalLabel:'Local station', weatherRemoteLabel:'Remote station', prefTitle:'Appearance', prefTag:'Language · Theme', languageLabel:'Language', themeLabel:'Theme', prefHelp:'Default: Simplified Chinese + dark theme. Auto mode switches to light theme from 07:00 to 18:59 and dark theme at other times.', footerText:'Copyright © DaiDai\'s Linux · ', connect:'Connect', disconnect:'Disconnect', standby:'Standby', weatherWaiting:'Waiting for location', weatherPending:'Pending', localWaiting:'Waiting for local position', remoteWaiting:'Waiting for remote position',
    identitySyncTitle:'Automatic Radio Identity Sync',identitySyncIntro:'Enter a callsign or DMR ID once as the lookup key. WavePilot retrieves the registered record from RadioID.net and checks it again on later launches. Registered identity fields are not fabricated through manual entry.',identityQueryLabel:'Lookup key (callsign / DMR ID)',lookupRadioIdentityLabel:'⌕ Look up and fill',radioIdTitle:'RadioID.net',identityNameLabel:'Registered name',identityQthLabel:'Registered QTH',identityUpdatedLabel:'Last checked',radioIdTokenLabel:'RadioID API Token (optional)',radioIdPolicyNote:'Saving or querying stores the token in the encrypted database. Lookups here are single exact records. The full book is downloaded only on request under Server List → Database Update, for use on this device. Commercial products, public redistribution and bulk use must follow RadioID data policy and obtain required approval.',brandMeisterTitle:'BrandMeister',bmAccountLabel:'Network account',bmHotspotLabel:'Hotspot profile',bmTgLabel:'Static / dynamic TG',bmDeviceLabel:'Registered hotspots / repeaters',bmApiKeyLabel:'BrandMeister API Key (optional)',bmApiPolicyNote:'Use a dedicated API key. Saving or querying stores it in the encrypted settings database. Only read-only requests are sent.',identityQueryPlaceholder:'Enter your callsign or numeric ID',
    langOptions:{'zh-CN':'Simplified Chinese','zh-TW':'Traditional Chinese','en':'English'}, themeOptions:{dark:'Dark',light:'Light',auto:'Auto'}
  }
};
const weatherCodeText = {
  'zh-CN':{0:'晴',1:'晴间多云',2:'多云',3:'阴',45:'雾',48:'冻雾',51:'轻微细雨',53:'中等细雨',55:'较强细雨',56:'轻微冻细雨',57:'较强冻细雨',61:'小雨',63:'中雨',65:'大雨',66:'轻微冻雨',67:'强冻雨',71:'小雪',73:'中雪',75:'大雪',77:'米雪',80:'小阵雨',81:'中等阵雨',82:'强阵雨',85:'小阵雪',86:'强阵雪',95:'雷暴',96:'雷暴伴冰雹',99:'雷暴伴强冰雹'},
  'zh-TW':{0:'晴',1:'晴時多雲',2:'多雲',3:'陰',45:'霧',48:'凍霧',51:'輕微細雨',53:'中等細雨',55:'較強細雨',56:'輕微凍細雨',57:'較強凍細雨',61:'小雨',63:'中雨',65:'大雨',66:'輕微凍雨',67:'強凍雨',71:'小雪',73:'中雪',75:'大雪',77:'米雪',80:'小陣雨',81:'中等陣雨',82:'強陣雨',85:'小陣雪',86:'強陣雪',95:'雷暴',96:'雷暴伴冰雹',99:'雷暴伴強冰雹'},
  en:{0:'Clear',1:'Mainly clear',2:'Partly cloudy',3:'Overcast',45:'Fog',48:'Rime fog',51:'Light drizzle',53:'Moderate drizzle',55:'Dense drizzle',56:'Light freezing drizzle',57:'Dense freezing drizzle',61:'Light rain',63:'Moderate rain',65:'Heavy rain',66:'Light freezing rain',67:'Heavy freezing rain',71:'Light snow',73:'Moderate snow',75:'Heavy snow',77:'Snow grains',80:'Light rain showers',81:'Moderate rain showers',82:'Violent rain showers',85:'Light snow showers',86:'Heavy snow showers',95:'Thunderstorm',96:'Thunderstorm with hail',99:'Thunderstorm with heavy hail'}
};
let currentPage='radio';
let weatherCache={},weatherSequence=0;
function getLang(){return state.language||'zh-CN';}
function tr(key){return (I18N[getLang()]||I18N['zh-CN'])[key] ?? key;}
function updatePageHeading(page=currentPage){const dict=PAGE_TITLES_BY_LANG[getLang()]||PAGE_TITLES_BY_LANG['zh-CN'];if($('pageTitle'))$('pageTitle').textContent=dict[page]||dict.radio;if($('pageCrumb'))$('pageCrumb').textContent=dict[page]||dict.radio;}
function applyLanguage(){
  const lang=getLang(); const dict=I18N[lang]||I18N['zh-CN'];
  document.documentElement.lang=lang;
  geoData.paint();
  $('navPermissions').textContent=$('morePermissions').textContent=PAGE_TITLES_BY_LANG[lang]?.permissions||'权限查看';
  $('fontLabel').textContent=lang==='en'?'Font size':lang==='zh-TW'?'字體大小':'字体大小';
  $('fontReset').textContent=lang==='en'?'Reset':lang==='zh-TW'?'恢復預設':'恢复默认';
  paintStorageActions();
  if(typeof paintPin==='function')paintPin();
  if(!$('bmApiKey').value.trim()&&$('bmHotspotStatus').dataset.profile!=='loaded'){
    $('bmHotspotStatus').textContent=storage.credentials.brandmeister?
      (lang==='en'?'Credential saved':lang==='zh-TW'?'憑證已儲存':'凭据已保存'):bmPublicLabel();
  }
  if($('brandTitle'))$('brandTitle').innerHTML=dict.brandTitle;
  const textIds=['brandSubtitle','sideLabelConsole','sideLabelConfig','sideLabelMaintenance','navRadio','participantRosterLabel','remoteSpeakerState','navServers','serverPageHeading','serverListSourceTitle','serverListSourceLabel','navQso','navStatus','navAccounts','navAudio','navPlugins','navLocation','navLogs','navAbout','navMore','radioControlTitle','liveQsoTitle','pttTitle','pttInstructionStart','pttInstructionStop','quickSettingsTitle','quickSettingsMore','recordToggleTitle','recordToggleHelp','ipv6ToggleTitle','ipv6ToggleHelp','weatherTitle','weatherLocalLabel','weatherRemoteLabel','prefTitle','prefTag','languageLabel','themeLabel','prefHelp','identitySyncTitle','identitySyncIntro','identityQueryLabel','radioIdTitle','identityNameLabel','identityQthLabel','identityUpdatedLabel','radioIdTokenLabel','radioIdPolicyNote','brandMeisterTitle','bmAccountLabel','bmHotspotLabel','bmTgLabel','bmDeviceLabel','bmApiKeyLabel','bmApiPolicyNote'];
  for(const id of textIds){if($(id) && dict[id])$(id).textContent=dict[id];}
  if($('lookupRadioIdentity'))$('lookupRadioIdentity').textContent=dict.lookupRadioIdentityLabel||'⌕ 查询并自动填写';

  if($('identityLookupQuery'))$('identityLookupQuery').placeholder=dict.identityQueryPlaceholder||'呼号或 DMR ID';
  if($('footerLabel'))$('footerLabel').childNodes[0].nodeValue=dict.footerText;
  if($('connectLabel'))$('connectLabel').textContent=connected?dict.disconnect:dict.connect;
  if($('sessionStateLabel'))$('sessionStateLabel').textContent=connected?($('sessionStateLabel').textContent||dict.standby):dict.standby;
  if($('languageSelect')){for(const opt of $('languageSelect').options)opt.textContent=dict.langOptions[opt.value]||opt.textContent;}
  if($('themeSelect')){for(const opt of $('themeSelect').options)opt.textContent=dict.themeOptions[opt.value]||opt.textContent;}
  updatePageHeading();
  renderWeatherSummary();
}
function activeTheme(){
  const pref=state.theme||'dark';
  if(pref!=='auto')return pref;
  const h=new Date().getHours();
  return (h>=7&&h<19)?'light':'dark';
}
function applyTheme(){
  document.documentElement.dataset.theme=activeTheme();
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute('content',activeTheme()==='light'?'#eef3f8':'#0b1220');
}
async function fetchWeatherSnapshot(pos,label){
  if(!pos||!Number.isFinite(Number(pos.lat))||!Number.isFinite(Number(pos.lon)))return null;
  const key=[getLang(),Number(pos.lat).toFixed(2),Number(pos.lon).toFixed(2)].join(",");
  const cached=weatherCache[key];
  if(cached && Date.now()-cached.at<10*60*1000)return {...cached.data,place:pos.region||pos.callsign};

  try{
    const url=`https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(pos.lat)}&longitude=${encodeURIComponent(pos.lon)}&current=temperature_2m,weather_code&timezone=auto`;
    let data;
    if(shell.os==='harmony')data=await invoke('weather',{lat:pos.lat,lon:pos.lon});
    else{
      const res=await fetch(url,{headers:{accept:'application/json'}});
      if(!res.ok)throw Error('天气服务 HTTP '+res.status);
      data=await res.json();
    }
    const code=Number(data.current?.weather_code); const temp=Math.round(Number(data.current?.temperature_2m));
    const txt=(weatherCodeText[getLang()]||weatherCodeText['zh-CN'])[code]||tr('weatherPending');
    if(!Number.isFinite(temp)||!Number.isFinite(code))throw Error('没有天气数据');
    const snap={temp,text:txt,place:pos.region||pos.callsign||'',updated:now()};
    weatherCache[key]={at:Date.now(),data:snap}; return snap;
  }catch(e){ addSystem(`天气获取失败：${String(e.message||e)}`,'WARN'); return {temp:'--',text:tr('weatherPending'),place:pos.region||pos.callsign||'',updated:null}; }
}
function paintWeather(idPrefix,snap,fallbackPlace){
  if(!$(`${idPrefix}WeatherPlace`))return;
  $(`${idPrefix}WeatherPlace`).textContent=snap?.place||fallbackPlace;
  $(`${idPrefix}WeatherTemp`).textContent=(snap&&snap.temp!=='--')?`${snap.temp}°C`:'--°C';
  $(`${idPrefix}WeatherText`).textContent=snap?.text||tr('weatherPending');
  $(`${idPrefix}WeatherSource`).textContent=snap?.updated?((getLang()==='en'?'Updated ':getLang()==='zh-TW'?'更新於 ':'更新于 ')+snap.updated):'';
}
async function refreshWeatherSummary(){
  const ticket=++weatherSequence;
  if(!$('weatherStatus'))return;
  $('weatherStatus').textContent=tr('weatherWaiting');
  const localPos=state.gpsLat!=null&&state.gpsLon!=null?
    {lat:Number(state.gpsLat),lon:Number(state.gpsLon),region:liveRegion(mapOwnPosition),callsign:$('accountCallsign').value}:null;
  const remotePos=mapRemotePosition?{lat:Number(mapRemotePosition.lat),lon:Number(mapRemotePosition.lon),region:mapRemotePosition.region||tr('remoteWaiting'),callsign:mapRemotePosition.callsign||'Remote'}:null;
  const [local,remote]=await Promise.all([fetchWeatherSnapshot(localPos,'local'),fetchWeatherSnapshot(remotePos,'remote')]);
  if(ticket!==weatherSequence)return;
  if(local)local.place=weatherPlace(mapOwnPosition,true);
  paintWeather('local',local,weatherPlace(mapOwnPosition,true));
  // The address can finish resolving while the weather request is in flight.
  if(remote&&mapRemotePosition)remote.place=weatherPlace(mapRemotePosition,false);
  paintWeather('remote',remote,weatherPlace(mapRemotePosition,false));
  const ready=[local,remote].filter(entry=>entry?.updated).length;
  $('weatherStatus').textContent=ready===2?(getLang()==='en'?'Updated':getLang()==='zh-TW'?'已更新':'已刷新'):ready===1?(getLang()==='en'?'Partial':getLang()==='zh-TW'?'部分就緒':'部分就绪'):tr('weatherWaiting');
}
// A Wi-Fi fix can move a few metres on every sample. Anchor the address
// independently of the moving marker and reject responses for older anchors.
let addressAnchor=null,addressSerial=0,addressRetry=null;
function clearAddress(){
  clearTimeout(addressRetry);addressAnchor=null;
}
function addressId(p){
  if(!addressAnchor||haversineMeters(addressAnchor.lat,addressAnchor.lon,p.lat,p.lon)>75){
    clearAddress();
    addressAnchor={lat:p.lat,lon:p.lon,id:'host-'+(++addressSerial),retries:0,refreshAt:Date.now()+placeLifetime};
  }
  return addressAnchor.id;
}
// Revalidate an unmoving host without blanking a usable label during lookup.
function refreshHostRegion(){
  if(!mapOwnPosition||state.gpsMode!=='system')return;
  clearAddress();
  addressId(mapOwnPosition);
  addressAnchor.refresh=true;
  resolvePhoneAddress();
}
function usableAddress(area){
  return !!area&&!/待解析|解析中|^未记录$|^经度 |^正在解析|^地址暂不可用/.test(area)&&!area.startsWith('已定位 · ')&&area!=='当前位置';
}
function placeForFix(p){
  if(usableAddress(p?.region))return p.region;
  if(p===mapOwnPosition&&p&&geography.last(p))return geography.last(p);
  if(p&&p===mapOwnPosition&&lastHistoryArea&&haversineMeters(p.lat,p.lon,lastHistoryArea.lat,lastHistoryArea.lon)<=75)return lastHistoryArea.region;
  return nearbyPlace(p);
}
function weatherPlace(p,local){
  return p?placeForFix(p)||p.callsign||'位置已获取':(!local&&remoteLabel)||tr(local?'localWaiting':'remoteWaiting');
}
let lastHistoryArea=null;
function reconcileLocalAddress(reload=false){
  const p=mapOwnPosition;
  if(!p||!usableAddress(p.region))return;
  const near=(lat,lon)=>haversineMeters(p.lat,p.lon,lat,lon)<=75;
  if(!reload&&lastHistoryArea?.region===p.region&&near(lastHistoryArea.lat,lastHistoryArea.lon))return;
  lastHistoryArea={lat:p.lat,lon:p.lon,region:p.region};
  function matches(row){
    const pos=/经度\s*(-?[\d.]+)°\s*·\s*纬度\s*(-?[\d.]+)°/.exec(row.localFix||'');
    return pos&&near(+pos[2],+pos[1]);
  }
  let changed=false;
  function repair(row,field,kind){
    if(row[field]===p.region)return;
    if(!matches(row)){
      if(row!==activeQsoSession||row.localFix)return;
      row.localFix=localCoordinates();
    }
    row[field]=p.region;
    if(row===activeQsoSegment&&row.direction==='TX')$('remoteAddressDisplay').textContent=p.region;
    persistHistoryRecord(kind,row).catch(console.warn);
    changed=true;
  }
  if(activeQsoSession)repair(activeQsoSession,'localQth','qso');
  if(activeQsoSegment?.direction==='TX')repair(activeQsoSegment,'registeredQth','qso-segment');
  if(changed)refreshQsoViews();
}
function scheduleAddressRetry(id){
  if(addressAnchor?.id!==id||addressAnchor.retries>=3||usableAddress(mapOwnPosition?.region))return;
  const delay=[8000,20000,60000][addressAnchor.retries++];
  addressRetry=setTimeout(()=>{
    if(!mapOwnPosition||addressAnchor?.id!==id||usableAddress(mapOwnPosition.region)||state.gpsMode!=='system')return;
    addressAnchor.id='host-'+(++addressSerial);addressAnchor.resolving=false;
    resolvePhoneAddress();
    renderStationMap();
  },delay);
}
function liveRegion(p){
  if(!p)return tr('localWaiting');
  if(p===mapOwnPosition&&state.gpsMode==='ip')return p.region||fixQuality();
  if(p===mapOwnPosition&&coarseFix())return fixQuality()+' · '+(placeForFix(p)||'区域估算');
  const area=p.region||'';
  if(!usableAddress(area)&&Number.isFinite(p.lat)&&Number.isFinite(p.lon))
    return placeForFix(p)||'经度 '+p.lon.toFixed(5)+'° · 纬度 '+p.lat.toFixed(5)+'°';
  if(!usableAddress(area))return area.startsWith('已定位 · ')?'地址暂不可用 · '+p.lat.toFixed(4)+', '+p.lon.toFixed(4):'正在解析地址…';
  return area;
}
function renderWeatherSummary(){
  if(!$('weatherStatus'))return;
  paintWeather('local',null,weatherPlace(mapOwnPosition,true));
  paintWeather('remote',null,weatherPlace(mapRemotePosition,false));
  $('weatherStatus').textContent=tr('weatherWaiting');
}
function persist(){
  if(restoring)return;
  state.autoConnect=$('autoConnect').checked;state.credentialScope=$('credentialNetworkSelect').value||'auto';
  const selected=selectedHost();
  if(selected){
    const mode=$('modeSelect').value;state.selectedHosts[mode]=selected.name;
    if(selected.address&&Number(selected.port)>0)state.savedNodes[mode]={name:selected.name,address:selected.address,port:Number(selected.port),network:selected.network};
  }
  state.mode=$('modeSelect').value;state.host=$('radioHost').value;state.module=$('moduleSelect').value;state.slot=$('slotSelect').value;state.cc=$('ccSelect').value;state.tgid=$('tgidInput').value;state.privateCall=$('privateCall').checked;state.can=$('canSelect').value;state.m17Rate=$('m17Rate').value;state.ysfMode=$('ysfMode').value;state.ysfRate=$('ysfRate').value;state.p25Target=$('p25Target').value;state.nxdnTarget=$('nxdnTarget').value;state.nxdnRan=$('nxdnRan').value;state.iaxNode=$('iaxNode').value;state.iaxUser=$('iaxUser').value;
  state.callsign=$('accountCallsign').value.toUpperCase();state.dmrid=$('accountDmrId').value;state.essid=$('accountEssid').value;state.mycall=$('mycall').value.toUpperCase();state.urcall=$('urcall').value.toUpperCase();state.rptr1=$('rptr1').value.toUpperCase();state.rptr2=$('rptr2').value.toUpperCase();state.userText=$('userText').value;
  state.profileLat=$('profileLat').value;state.profileLon=$('profileLon').value;state.profileLocation=$('profileLocation').value;state.profileDescription=$('profileDescription').value;state.identityLookupQuery=$('identityLookupQuery')?.value.trim()||state.identityLookupQuery||'';state.profileUrl=$('profileUrl').value;state.softwareId=$('softwareId').value;state.packageId=$('packageId').value;state.dmrOptions=$('dmrOptions').value;state.swtx=$('swtxToggle').checked;state.swrx=$('swrxToggle').checked;state.logRetentionYears=Number($('logRetentionYears').value);state.logRetentionDays=Number($('logRetentionDays').value);state.logRetentionHours=Number($('logRetentionHours').value);state.logRetentionMinutes=Number($('logRetentionMinutes').value);state.logRetentionSeconds=Number($('logRetentionSeconds').value);
  state.voiceEffect=$('voiceEffect').value;window.keepTweaks?.();state.voiceCodec=$('voiceCodec').checked;
  state.micGain=Number($('micGain').value);state.outputVolume=Number($('outputVolume').value);state.agc=$('agcToggle').checked;state.noiseSuppression=$('noiseSuppression').checked;state.echoCancellation=$('echoCancellation').checked;state.recording=$('recordToggle').checked;state.recordUplink=$('recordUplink').checked;state.recordDownlink=$('recordDownlink').checked;state.recordFormat=$('recordFormat').value;state.recordPath=requestedRecordingFolder();
  if($('captureDevice').selectedIndex>=0)state.captureDevice=$('captureDevice').value;if($('playbackDevice').selectedIndex>=0)state.playbackDevice=$('playbackDevice').value;state.ipv6=$('ipv6Toggle').checked;state.language=$('languageSelect')?.value||state.language||'zh-CN';state.theme=$('themeSelect')?.value||state.theme||'dark';
  state.shareCoarse=$('shareCoarseToggle').checked;state.aliasEnabled=$('aliasToggle').checked;state.accessLookup=$('accessToggle').checked;state.aliasText=$('aliasText').value.trim();state.aliasStyle=$('aliasStyle').value;state.aliasNote=$('aliasNote').value.trim();
  state.dbAuto=$('dbAuto').checked;state.dbEvery=Number($('dbEvery').value)||1;state.dbUnit=$('dbUnit').value;state.dbSource=$('dbSource').value.trim();state.dbSourceKind=$('dbSourceSelect').value;
  state.serverSource=$('serverSource').value;state.customServer=$('customServer').value;state.syncPolicy=$('syncPolicy').value;state.pluginSource=$('pluginSource').value;state.pluginUrl=$('pluginUrl').value;state.pluginArch=$('pluginArch').value;state.manualHosts=Object.fromEntries(Object.entries(manualHosts).map(([mode,hosts])=>[mode,hosts.map(({user,...host})=>host)]));
  const safeState={...state};delete safeState.profileDescription;delete safeState.gpsMode;delete safeState.gpsLat;delete safeState.gpsLon;delete safeState.profileLat;delete safeState.profileLon;delete safeState.profileLocation;return storage.setItem('wavepilot-app-full',JSON.stringify(safeState));
}
function restoreForm(){
  // Earlier versions had only the free text.
  if(!['name','note','custom'].includes(state.aliasStyle))state.aliasStyle=state.aliasText?'custom':'name';
  state.voiceEffect=voiceDsp.known(state.voiceEffect);voiceDsp.forget(state.voiceUsual,state.voiceColour);
  const ids={autoConnect:'autoConnect',shareCoarseToggle:'shareCoarse',voiceCodec:'voiceCodec',aliasToggle:'aliasEnabled',accessToggle:'accessLookup',aliasText:'aliasText',aliasStyle:'aliasStyle',aliasNote:'aliasNote',dbAuto:'dbAuto',dbEvery:'dbEvery',dbUnit:'dbUnit',dbSource:'dbSource',credentialNetworkSelect:'credentialScope',modeSelect:'mode',moduleSelect:'module',slotSelect:'slot',tgidInput:'tgid',privateCall:'privateCall',canSelect:'can',m17Rate:'m17Rate',ysfMode:'ysfMode',ysfRate:'ysfRate',p25Target:'p25Target',nxdnTarget:'nxdnTarget',nxdnRan:'nxdnRan',iaxNode:'iaxNode',iaxUser:'iaxUser',accountCallsign:'callsign',accountDmrId:'dmrid',accountEssid:'essid',accountTgid:'tgid',mycall:'mycall',urcall:'urcall',rptr1:'rptr1',rptr2:'rptr2',userText:'userText',profileLat:'profileLat',profileLon:'profileLon',profileLocation:'profileLocation',profileDescription:'profileDescription',profileUrl:'profileUrl',softwareId:'softwareId',packageId:'packageId',dmrOptions:'dmrOptions',swtxToggle:'swtx',swrxToggle:'swrx',voiceEffect:'voiceEffect',micGain:'micGain',audioMicGain:'micGain',outputVolume:'outputVolume',audioOutputVolume:'outputVolume',agcToggle:'agc',audioAgc:'agc',noiseSuppression:'noiseSuppression',echoCancellation:'echoCancellation',recordToggle:'recording',recordingEnabled:'recording',recordUplink:'recordUplink',recordDownlink:'recordDownlink',recordFormat:'recordFormat',recordPath:'recordPath',captureDevice:'captureDevice',playbackDevice:'playbackDevice',ipv6Toggle:'ipv6',ipv6Audio:'ipv6',serverSource:'serverSource',customServer:'customServer',syncPolicy:'syncPolicy',pluginSource:'pluginSource',pluginUrl:'pluginUrl',pluginArch:'pluginArch',logRetentionYears:'logRetentionYears',logRetentionDays:'logRetentionDays',logRetentionHours:'logRetentionHours',logRetentionMinutes:'logRetentionMinutes',logRetentionSeconds:'logRetentionSeconds',languageSelect:'language',themeSelect:'theme',identityLookupQuery:'identityLookupQuery'};
  for(const [id,key] of Object.entries(ids)){const el=$(id);if(!el)continue;if(el.type==='checkbox')el.checked=!!state[key];else if(state[key]!==undefined)el.value=state[key];}
  for(const id of ['bmPassword','tgifPassword','adnPassword','aslPassword'])$(id).value='';
  $('ccSelect').innerHTML=Array.from({length:16},(_,i)=>`<option value="${i}">CC${i}</option>`).join('');$('ccSelect').value=state.cc||'0';
  $('canSelect').innerHTML=Array.from({length:16},(_,i)=>`<option value="${i}">CAN ${i}</option>`).join('');$('canSelect').value=state.can||'0';$('nxdnRan').innerHTML=Array.from({length:64},(_,i)=>`<option value="${i}">RAN ${i}</option>`).join('');$('nxdnRan').value=state.nxdnRan||'0';
  syncGainLabels();window.restoreVoice?.();syncRecordingUI();syncPluginSource();syncDirectorySource();syncModeUI();
}
function now(){return new Date().toLocaleTimeString('zh-CN',{hour12:false});}
function dateTime(){return new Date().toLocaleString('zh-CN',{hour12:false});}
function toast(message,type=''){const region=$('toastRegion');region.replaceChildren();const t=document.createElement('div');t.className='toast '+type;t.textContent=message;region.append(t);setTimeout(()=>t.remove(),1800);}

const HISTORY_KINDS=['system','server','plugin','error','qso','qso-segment'];
const hiddenLogs=new Map();
function makeHistoryId(kind){
  const uuid=globalThis.crypto?.randomUUID?.();
  return uuid||`${kind}-${Date.now()}-${Math.random().toString(36).slice(2,11)}`;
}

function normalizeQsoSession(row){
  const session={...row};
  session.id=session.id||makeHistoryId('qso');
  session.kind='qso';
  session.startAtMs=Number(session.startAtMs||session.timestampMs)||Date.now();
  session.timestampMs=Number(session.timestampMs)||session.startAtMs;
  session.participants=Array.isArray(session.participants)?session.participants:[];
  if(!session.participants.length&&session.callsign){session.participants=[{key:String(session.sourceId||session.dmrId||session.callsign),callsign:session.callsign,sourceId:session.sourceId||'',dmrId:session.dmrId||'',registeredQth:session.remoteQth||'未记录',liveQth:'未收到实时位置',talkspurtCount:0,totalRxMs:0}];}
  session.participantCount=Number(session.participantCount)||session.participants.length;
  session.segmentCount=Number(session.segmentCount)||0;
  session.status=session.status||'completed';
  if(!session.endTime&&session.endAtMs)session.endTime=new Date(session.endAtMs).toLocaleString('zh-CN',{hour12:false});
  return session;
}
function qsoTargetLabel(){const mode=$('modeSelect')?.value||'DMR';return mode==='DMR'?`TG ${$('tgidInput').value} / TS${$('slotSelect').value} / CC${$('ccSelect').value}`:mode==='M17'?`CAN ${$('canSelect').value}`:mode==='P25'?`P25 ${$('p25Target').value}`:mode==='NXDN'?`NXDN ${$('nxdnTarget').value} / RAN ${$('nxdnRan').value}`:mode==='IAX'?`Node ${$('iaxNode').value||'—'}`:$('urcall')?.value||mode;}
function qsoModeLabel(){const mode=$('modeSelect')?.value||'DMR';return ['REF','XRF','DCS'].includes(mode)?'D-STAR':mode;}
const radioKeys=['sourceId','destinationId','gatewayId','info'];
function normalizeStationMeta(input={}){
  const m={...input};
  const read=(...keys)=>{
    for(const key of keys){
      const val=m[key];
      if(['string','number'].includes(typeof val)&&String(val).trim())return String(val).trim();
    }
    return '';
  };
  m.sourceId=read('sourceId','srcId','srcID','SrcID','SrcId','srcid','source_id','src_id','dmrId','dmr_id','DMRID');
  m.dmrId=read('dmrId','dmr_id','DMRID')||(activeQsoSession?.mode==='DMR'?m.sourceId:'');
  m.destinationId=read('destinationId','destination_id','DestID','destId','destID','dest_id','dstId','dst_id','destid','dstID','DstID','tgid','tgId');
  m.gatewayId=read('gatewayId','gateway_id','GWID','gwid','gwId','gwID','gw_id','repeaterId','repeater_id');
  m.streamId=read('streamId','stream_id','StreamID');
  m.info=read('info','Info','INFO');
  const slot=read('slot','timeslot','timeSlot','time_slot');
  const type=read('callType','call_type')||(typeof m.privateCall==='boolean'?(m.privateCall?'Private':'Group'):'');
  const seq=read('frameNumber','frame_number','frameNo');
  const frame=/^\d{1,3}$/.test(seq)&&Number(seq)<256?Number(seq).toString(16).padStart(2,'0'):'';
  if(!m.info&&(slot||type))m.info=[slot?'Slot'+slot:'',type,frame].filter(Boolean).join(' ');
  m.callsign=read('callsign','Callsign','call','sourceCall','source_call','stationCallsign');
  if(state.identityName&&state.callsign&&((m.sourceId&&m.sourceId===String(state.dmrid))||
      (!m.sourceId&&m.callsign.toUpperCase()===String(state.callsign).toUpperCase()))){
    m.callsign=m.callsign||state.callsign;m.displayName=m.displayName||state.identityName;
  }
  m.registeredQth=read('registeredQth','registered_qth','qth','registeredLocation');
  let fix=reportedCoords(m);
  m.liveQth=reportAddress(m);
  if(fix&&(fix.lat<0||fix.lon<0)){
    const call=m.callsign||m.sourceId&&[...recentStations.values()].find(r=>r.person.sourceId===m.sourceId)?.person.callsign;
    fix=stationPlaces.hemisphere(fix,call,m.sourceId)||fix;
    if(fix.corrected)m.corrected=fix.corrected;
  }
  m.lat=fix?.lat;m.lon=fix?.lon;
  if(fix)m.accuracy=fix.accuracy;
  return m;
}
function qsoParticipantKey(meta={}){
  const m=normalizeStationMeta(meta);
  return String(m.sourceId||m.callsign||m.streamId||makeHistoryId('anonymous')).toUpperCase();
}
function radioValues(seg,withRoute=true){
  if(withRoute&&routeText(seg))seg={...seg,info:[seg.info,routeText(seg)].filter(Boolean).join(' / ')};
  return radioKeys.map(key=>String(key==='sourceId'&&seg?.sourceId==='本机'?seg.dmrId||'':seg?.[key]??''));
}
function radioFields(seg){
  const list=document.createElement('div');list.className='radio-fields';
  if(seg?.id&&seg.id===activeQsoSegment?.id)list.dataset.live=seg.id;
  const values=radioValues(seg);
  ['SrcID','DestID','GWID','Info'].forEach((label,i)=>{
    const row=document.createElement('div'),caption=document.createElement('span'),value=document.createElement('b');
    caption.textContent=label;value.textContent=values[i]||'—';row.append(caption,value);list.append(row);
  });
  return list;
}
function showRadioFields(seg){
  displayRoute(seg);
  const values=radioValues(seg,false);
  ['remoteIdDisplay','remoteDestId','remoteGwId','remoteInfo'].forEach((id,i)=>$(id).textContent=values[i]||'—');
  $('liveFields').dataset.segment=seg?.id||'';
  $('streamInfo').textContent='Stream ID：'+(seg?.streamId||'—');
  peerAccess.show(seg);
}
function refreshQsoViews(){
  if(currentPage==='qso')renderQso();
  if($('modalBackdrop').classList.contains('visible')&&$('qsoDetailTitle')&&activeQsoSession?.id===$('qsoDetailTitle').dataset.session){
    const scroll=$('qsoTalkTimeline').scrollTop,top=$('qsoOverview').scrollTop;
    const overview=$('qsoOverview').open;
    const expandAll=$('qsoTalkTimeline').dataset.expandAll==='1'&&!$('qsoTalkTimeline').querySelector('details:not([open])');
    const expanded=new Set([...$('qsoTalkTimeline').querySelectorAll('details[open]')].map(x=>x.dataset.seq));
    showQsoDetail(activeQsoSession);
    $('qsoOverview').open=overview;$('qsoOverview').scrollTop=top;
    $('qsoTalkTimeline').dataset.expandAll=expandAll?'1':'0';
    for(const row of $('qsoTalkTimeline').querySelectorAll('details'))row.open=expandAll||expanded.has(row.dataset.seq);
    updateFoldButtons();
    $('qsoTalkTimeline').scrollTop=scroll;
    updateTimelineRange();
  }
}
function groupSegments(){
  const grouped=new Map();
  for(const seg of qsoSegments){
    if(!grouped.has(seg.sessionId))grouped.set(seg.sessionId,[]);
    grouped.get(seg.sessionId).push(seg);
  }
  return grouped;
}
function ensureQsoParticipant(meta={}){
  meta=normalizeStationMeta(meta);if(!activeQsoSession)return null;
  let key=qsoParticipantKey(meta);const call=String(meta.callsign??meta.call??meta.sourceCall??'').trim().toUpperCase();
  let participant=qsoParticipantMap.get(key);
  if(!participant&&call)participant=activeQsoSession.participants.find(p=>(!p.sourceId||!meta.sourceId)&&String(p.callsign||'').toUpperCase()===call);
  if(participant?.sourceId&&!meta.sourceId)key=participant.key;
  if(!participant){
    // Known from an earlier contact: show it at once, the directory confirms it.
    const seen=!call&&activeQsoSession.mode==='DMR'&&/^\d{7}$/.test(meta.sourceId||'')&&qsoSegments.find(s=>s.direction==='RX'&&
      s.sourceId===meta.sourceId&&s.sessionId!==activeQsoSession.id&&s.callsign&&s.callsign!=='未知台'&&knownPlace(s));
    if(seen){meta.callsign=seen.callsign;meta.displayName=meta.displayName||seen.displayName;meta.registeredQth=meta.registeredQth||seen.registeredQth;}
    participant={key,callsign:call||seen?.callsign||'未知台',sourceId:String(meta.sourceId??meta.srcId??meta.dmrId??''),dmrId:String(meta.dmrId??meta.sourceId??meta.srcId??''),registeredQth:meta.registeredQth||'未收录',liveQth:meta.liveQth||'未收到实时位置',qthSource:meta.liveQth?'实时位置':'登记资料',firstHeardAt:dateTime(),lastHeardAt:dateTime(),firstHeardAtMs:Date.now(),lastHeardAtMs:Date.now(),talkspurtCount:0,totalRxMs:0};
    if(seen?.displayName)participant.displayName=seen.displayName;
    activeQsoSession.participants.push(participant);
  }else{
    if(meta.sourceId)participant.sourceId=meta.sourceId;
    const prev=participant.key;
    if(prev&&prev!==key)qsoParticipantMap.delete(String(prev).toUpperCase());
    participant.key=key;renameStation(prev,participant);
    if(meta.callsign||meta.call||meta.sourceCall)participant.callsign=String(meta.callsign??meta.call??meta.sourceCall).trim().toUpperCase();
    if(meta.dmrId||meta.sourceId||meta.srcId)participant.dmrId=String(meta.dmrId??meta.sourceId??meta.srcId);
    if(meta.registeredQth||meta.registered_qth||meta.qth)participant.registeredQth=String(meta.registeredQth??meta.registered_qth??meta.qth);
    if(meta.liveQth){participant.liveQth=meta.liveQth;participant.qthSource='实时位置';}
    participant.lastHeardAt=dateTime();participant.lastHeardAtMs=Date.now();
  }
  qsoParticipantMap.set(key,participant);
  activeQsoSession.participantCount=activeQsoSession.participants.length;
  activeQsoSession.callsign=activeQsoSession.participants[0]?.callsign||'';
  return participant;
}
function persistActiveQsoSession(){
  const row=activeQsoSession;
  if(!row)return;
  row.lastSeenMs=row.endAtMs||Date.now();
  if(row.status==='active')row.duration=formatDuration(liveSeconds(row,row.lastSeenMs));
  row.remoteQth=participantQthSummary({participants:row.participants});
  row.participantCount=row.participants.length;
  row.segmentCount=qsoSegments.filter(x=>x.sessionId===row.id).length;
  persistHistoryRecord('qso',row).catch(err=>console.warn('会话记录更新失败',err));
}
function createQsoSession(){
  clearStations();
  const start=Date.now(),localCall=$('accountCallsign').value.trim().toUpperCase()||'未配置';
  activeQsoSession=normalizeQsoSession({id:makeHistoryId('qso'),kind:'qso',time:dateTime(),timestampMs:start,startAtMs:start,endAtMs:null,localCall,localDmrId:$('accountDmrId').value.trim(),localQth:placeForFix(mapOwnPosition)||'未记录',callsign:'',participants:[],participantCount:0,segmentCount:0,mode:qsoModeLabel(),frequency:'未提供（网络中继）',host:$('radioHost').value,target:qsoTargetLabel(),duration:'00:00:00',localIp:localIpText(),remoteIp:remoteIpText(),serverIp:serverIpText(),localFix:localCoordinates(),recording:false,result:'进行中',status:'active'});
  qsoParticipantMap=new Map();activeQsoSegment=null;qsoSegmentSequence=0;qsoRecords.unshift(activeQsoSession);persistActiveQsoSession();renderQso();renderSessionParticipants();addSystem(`通联会话已建立：${activeQsoSession.mode} · ${activeQsoSession.target}；后续按每次 TX/RX 发言建立独立明细`);
}
function updateSpeakerCard(participant,meta={}){
  if(!participant)return;
  $('remoteIpDisplay').textContent=remoteIpText();
  $('remoteCallsignDisplay').textContent=[participant.callsign||'未知台',participant.displayName].filter(Boolean).join(' ');$('remoteIdDisplay').textContent=participant.sourceId||participant.dmrId||'未提供';
  participant.device=meta.deviceModel||meta.radioModel||meta.terminalModel||participant.device;
  $('peerModel').textContent=participant.device||'协议未提供';
  $('remoteSpeakerState').textContent=meta.active===false?(getLang()==='en'?'Last heard':getLang()==='zh-TW'?'最近發言':'最近发言'):(getLang()==='en'?'Receiving':getLang()==='zh-TW'?'正在接收':'正在接收');
  trackStation(participant,meta,true);
}
function renderSessionParticipants(){
  const list=$('participantMiniList');if(!list)return;
  const participants=activeQsoSession?.participants||[];
  $('participantCount').textContent=`${participants.length} 位`;
  list.replaceChildren();
  if(!participants.length){const empty=document.createElement('span');empty.className='participant-empty';empty.textContent=connected?(getLang()==='en'?'Waiting for remote speech':getLang()==='zh-TW'?'等待接收遠端發言':'等待收到远端发言'):(getLang()==='en'?'Remote stations appear after connection':getLang()==='zh-TW'?'連線後顯示實際發言台站':'连接后显示实际发言过的台站');list.append(empty);return;}
  for(const participant of participants.slice().sort((a,b)=>(Number(b.lastHeardAtMs)||0)-(Number(a.lastHeardAtMs)||0))){
    const chip=document.createElement('button');chip.type='button';chip.className='participant-chip';chip.title=`${participant.callsign} · ID ${participant.sourceId||participant.dmrId||'—'} · ${stationQth(participant)} · ${participant.talkspurtCount||0} 次发言`;
    const call=document.createElement('b');call.textContent=participant.callsign||'未知台';const count=document.createElement('small');count.textContent=`${participant.talkspurtCount||0} 段`;
    chip.append(call,count);chip.addEventListener('click',()=>{
      if(activeQsoSegment)return showQsoDetail(activeQsoSession);
      const seg=qsoSegments.find(x=>x.sessionId===activeQsoSession.id&&x.direction==='RX'&&(x.participantKey===participant.key||x.sourceId&&x.sourceId===participant.sourceId));
      updateSpeakerCard(participant,{active:false});showRadioFields(seg);
    });list.append(chip);
  }
}
function startQsoSegment(direction,meta={}){
  meta=normalizeStationMeta(meta);if(!activeQsoSession)return null;
  if(activeQsoSegment)closeQsoSegment('speaker-change');
  if(direction==='RX')applyEarlyReport(meta);
  const participant=direction==='RX'?ensureQsoParticipant(meta):null;
  const start=Date.now(),segment={id:makeHistoryId('qso-segment'),kind:'qso-segment',sessionId:activeQsoSession.id,sequence:++qsoSegmentSequence,direction,callsign:direction==='TX'?(String(meta.callsign||activeQsoSession.localCall).toUpperCase()):participant?.callsign||'未知台',participantKey:participant?.key||'',streamId:meta.streamId,
    sourceId:meta.sourceId||(direction==='TX'?activeQsoSession.localDmrId:participant?.sourceId||''),
    destinationId:meta.destinationId,gatewayId:meta.gatewayId,info:meta.info,
    dmrId:direction==='TX'?String(meta.sourceId||activeQsoSession.localDmrId):String(meta.dmrId??meta.sourceId??meta.srcId??''),registeredQth:direction==='TX'?(placeForFix(mapOwnPosition)||'未记录'):participant?.registeredQth||'未收录',liveQth:direction==='TX'?'本机位置':participant?.liveQth||'未收到实时位置',qthSource:direction==='TX'?'本机登记 / 行政区':participant?.qthSource||'未知',startAtMs:start,timestampMs:start,endAtMs:null,time:dateTime(),endTime:'进行中',durationMs:0,duration:'00:00:00',target:activeQsoSession.target,localFix:localCoordinates(),recording:false,recordingStatus:'',status:'active'};
  if(direction==='TX'&&String(state.callsign||state.mycall||'').toUpperCase()===segment.callsign)segment.displayName=state.identityName||'';
  if(meta.displayName){segment.displayName=meta.displayName;if(participant)participant.displayName=meta.displayName;}
  routeDetails(segment,meta);
  const pos=participant&&touchStation(participant).point;
  if(pos&&!pos.preview&&meta.lat==null&&!meta.liveQth&&(!pos.qth||pos.qth===(recentStations.get(participant.key).report||knownPlace(participant)))){
    segment.remoteFix=pos.source==='对端协议 GPS'?coordinates(pos,'对方上次定位 WGS84',pos.accuracy):coordinates(pos.xy?{lat:pos.xy[1],lon:pos.xy[0]}:pos,pos.source+' '+pos.system,null);
    if(segment.remoteFix)addSystem('对方 '+participant.callsign+' · '+segment.remoteFix);
  }
  noteStation(segment,meta);if(segment.localFix)addSystem('本机 '+activeQsoSession.localCall+' · '+segment.localFix);
  activeQsoSegment=segment;qsoSegments.unshift(segment);activeQsoSession.segmentCount=(activeQsoSession.segmentCount||0)+1;
  if(participant){
    participant.talkspurtCount=(participant.talkspurtCount||0)+1;
    participant.lastHeardAt=segment.time;participant.lastHeardAtMs=start;
    updateSpeakerCard(participant,{active:true,stationUpdate:true,...meta});
    bindStationReport(segment,participant);
  }else{
    $('remoteCallsignDisplay').textContent=[segment.callsign,segment.displayName].filter(Boolean).join(' ');$('remoteSpeakerState').textContent='本机发射';
    $('remoteAddressDisplay').textContent=segment.registeredQth;$('remoteIpDisplay').textContent='—';
  }
  peerAccess.begin(segment);showRadioFields(segment);if(!participant){notePositionBlock();showOwnReport(segment);}
  refreshQsoViews();
  persistHistoryRecord('qso-segment',segment).catch(err=>console.warn('发言明细写入失败',err));persistActiveQsoSession();renderSessionParticipants();return segment;
}
// State what this transmission has put on air, not what the settings allow.
function showOwnReport(seg,ended=false){
  if(seg?.direction!=='TX'||$('liveFields').dataset.segment!==seg.id)return;
  const reason=positionBlock();
  $('remoteGpsDisplay').textContent=seg.positionSent?(seg.positionSource==='handheld'?'手台 GPS · 已随发射上报':seg.positionSource==='system'?'系统定位 · 已随手台发射上报':'本机 · 已随发射上报'):reason?'本机 · 未上报（'+reason+'）':
    ended?'本机 · 未上报（发射时间过短）':'本机 · 等待上报';
}
function closeQsoSegment(reason='normal'){
  if(!activeQsoSegment)return null;
  if(activeQsoSession?.mode==='DMR')showOwnReport(activeQsoSegment,true);
  if(!track&&$('recordToggle').checked&&$(activeQsoSegment.direction==='RX'?'recordDownlink':'recordUplink').checked&&!activeQsoSegment.recordingStatus){
    activeQsoSegment.recordingStatus='未收到可保存的音频';
    $('recordHint').textContent=activeQsoSegment.direction+' · '+activeQsoSegment.recordingStatus;
  }
  flushTrack(true);
  const segment=activeQsoSegment,end=Date.now();segment.endAtMs=end;segment.endTime=dateTime();segment.durationMs=Math.max(0,end-segment.startAtMs);segment.duration=formatDuration(Math.floor(segment.durationMs/1000));segment.status='completed';segment.endReason=reason;
  if(segment.direction==='RX'){const participant=qsoParticipantMap.get(segment.participantKey);if(participant){participant.totalRxMs=(participant.totalRxMs||0)+segment.durationMs;participant.lastHeardAt=segment.endTime;participant.lastHeardAtMs=end;touchStation(participant);}}
  activeQsoSegment=null;renderStationMap();$('remoteSpeakerState').textContent='最近发言';refreshQsoViews();persistHistoryRecord('qso-segment',segment).catch(err=>console.warn('发言明细更新失败',err));persistActiveQsoSession();renderSessionParticipants();return segment;
}
function beginRxTalkspurt(meta={}){
  if(!connected||!activeQsoSession||transmitting)return;
  const m=normalizeStationMeta(meta);
  if(m.streamId&&activeQsoSegment?.streamId===m.streamId&&(!m.sourceId||activeQsoSegment.sourceId===m.sourceId)){
    updateParticipantMetadata(m);return activeQsoSegment;
  }
  return startQsoSegment('RX',m);
}
function mergeSegmentFields(segment,m){
  for(const key of [...radioKeys,'streamId'])if(m[key])segment[key]=m[key];
}
function endRxTalkspurt(meta={}){
  const segment=activeQsoSegment,m=normalizeStationMeta(meta);
  if(segment?.direction!=='RX')return;
  if(m.streamId&&segment.streamId&&segment.streamId!==m.streamId)return;
  if(m.sourceId&&segment.sourceId&&m.sourceId!==segment.sourceId)return;
  if(!m.sourceId&&!m.streamId&&m.callsign&&m.callsign.toUpperCase()!==segment.callsign.toUpperCase())return;
  if(m.callsign||m.sourceId||m.info||m.destinationId||m.gatewayId||m.lat!=null||m.liveQth)updateParticipantMetadata(m);
  closeQsoSegment('rx-end');
}
function updateParticipantMetadata(meta={}){
  const m=normalizeStationMeta(meta);if(!activeQsoSession)return;
  const rx=qsoSegments.filter(x=>x.sessionId===activeQsoSession.id&&x.direction==='RX');
  const target=rx.find(x=>(!m.streamId||x.streamId===m.streamId)&&
    (m.sourceId?x.sourceId===m.sourceId||(!x.sourceId&&(m.streamId||m.callsign&&x.callsign===m.callsign)):
      m.streamId||(m.callsign?x.callsign.toUpperCase()===m.callsign.toUpperCase():x===activeQsoSegment)));
  if(!target){rememberStationReport(m);return;}
  const prev=target.participantKey;
  const participant=qsoParticipantMap.get(prev);
  if(!participant)return;
  if(m.sourceId&&!participant.sourceId&&qsoParticipantMap.has(m.sourceId.toUpperCase()))return;
  if(m.sourceId&&!participant.sourceId){
    qsoParticipantMap.delete(prev);
    participant.key=m.sourceId.toUpperCase();participant.sourceId=m.sourceId;
    qsoParticipantMap.set(participant.key,participant);
  }
  if(m.callsign)participant.callsign=m.callsign.toUpperCase();
  if(m.displayName)participant.displayName=m.displayName;
  for(const key of ['registeredQth','dmrId'])if(m[key])participant[key]=m[key];
  renameStation(prev,participant);
  const latest=target===rx.find(x=>x.participantKey===prev);
  const displayed=$('liveFields').dataset.segment;
  if(latest){
    if(displayed===target.id)updateSpeakerCard(participant,{active:target===activeQsoSegment,...m});
    else trackStation(participant,m,false);
    bindStationReport(target,participant);
  }
  for(const seg of rx){
    if(seg.participantKey!==prev||seg!==target&&!(m.callsign||m.displayName||m.registeredQth||prev!==participant.key))continue;
    seg.participantKey=participant.key;
    // Directory data is shared. A position only belongs to the matching transmission.
    for(const key of ['callsign','displayName','sourceId','dmrId'])if(participant[key])seg[key]=participant[key];
    // Keep the known QTH at the time of earlier transmissions. Backfill unknown ones only.
    if(seg===target||!knownPlace(seg)){
      if(seg.registeredQth!==participant.registeredQth&&seg.remoteFix?.startsWith('登记地估算 '))seg.remoteFix='';
      seg.registeredQth=participant.registeredQth;
      seg.registeredRegion=participant.registeredRegion||'';
    }
    if(seg===target){
      if(!latest&&(m.lat!=null||m.liveQth)){
        resolvePastReport(seg,m);
      }
      mergeSegmentFields(seg,m);routeDetails(seg,m);noteStation(seg,m);
    }
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
    if(displayed===seg.id)showRadioFields(seg);
  }
  activeQsoSession.callsign=activeQsoSession.participants[0]?.callsign||'';
  persistActiveQsoSession();renderSessionParticipants();refreshQsoViews();
}
function finishQsoSession(result='正常结束'){
  if(!activeQsoSession)return;
  if(activeQsoSegment)closeQsoSegment('session-end');
  const end=Date.now();activeQsoSession.endAtMs=end;activeQsoSession.endTime=dateTime();activeQsoSession.duration=formatDuration(Math.max(0,Math.floor((end-activeQsoSession.startAtMs)/1000)));activeQsoSession.result=result;activeQsoSession.status='completed';activeQsoSession.participants=Array.from(qsoParticipantMap.values());activeQsoSession.participantCount=activeQsoSession.participants.length;activeQsoSession.segmentCount=qsoSegments.filter(x=>x.sessionId===activeQsoSession.id).length;activeQsoSession.recording=!!state.recording;persistActiveQsoSession();if($('modalBackdrop').classList.contains('visible')&&$('qsoDetailTitle')?.dataset.session===activeQsoSession.id)refreshQsoViews();activeQsoSession=null;qsoParticipantMap=new Map();renderQso();renderSessionParticipants();
}
window.WavePilotRadioEvents=Object.freeze({
  onRxStart:payload=>beginRxTalkspurt(payload||{}),
  onRxEnd:payload=>endRxTalkspurt(payload||{}),
  onStationMetadata:payload=>updateParticipantMetadata(payload||{}),
  onTxStart:payload=>{
    if(!connected)return;
    if(transmitting&&activeQsoSegment?.direction==='TX'){
      mergeSegmentFields(activeQsoSegment,normalizeStationMeta(payload));showRadioFields(activeQsoSegment);
      persistHistoryRecord('qso-segment',activeQsoSegment).catch(console.warn);refreshQsoViews();return;
    }
    transmitting=true;startQsoSegment('TX',payload||{});updateConnectionUI();
  },
  onTxEnd:payload=>{if(transmitting&&activeQsoSegment?.direction==='TX'){mergeSegmentFields(activeQsoSegment,normalizeStationMeta(payload));showRadioFields(activeQsoSegment);closeQsoSegment('tx-end');transmitting=false;updateConnectionUI();}}
});

async function persistHistoryRecord(kind,entry){
  if(!HISTORY_KINDS.includes(kind))return;
  const record={...entry,id:entry.id||makeHistoryId(kind),kind,timestampMs:Number(entry.timestampMs)||Date.now()};
  await storage.write(record);
  return record;
}
function loadHistoryRecords(kind){return storage.records(kind);}
function mergeHistoryRecords(primary,secondary){
  const seen=new Set(),out=[];
  for(const row of [...primary,...secondary]){
    const key=row.id||[row.kind||'',row.time||'',row.level||'',row.message||'',row.callsign||'',row.host||''].join('|');
    if(seen.has(key))continue;
    seen.add(key);out.push(row);
  }
  return out.sort((a,b)=>{
    const ta=Number(a.timestampMs)||Date.parse(String(a.time||'').replace(' ','T'))||0;
    const tb=Number(b.timestampMs)||Date.parse(String(b.time||'').replace(' ','T'))||0;
    return tb-ta;
  });
}
function getRetentionValues(){
  return {
    years:Math.max(2,Number($('logRetentionYears')?.value??state.logRetentionYears??2)||2),
    days:Math.max(0,Number($('logRetentionDays')?.value??state.logRetentionDays??0)||0),
    hours:Math.max(0,Number($('logRetentionHours')?.value??state.logRetentionHours??0)||0),
    minutes:Math.max(0,Number($('logRetentionMinutes')?.value??state.logRetentionMinutes??0)||0),
    seconds:Math.max(0,Number($('logRetentionSeconds')?.value??state.logRetentionSeconds??0)||0)
  };
}
function getRetentionCutoffMs(){
  const v=getRetentionValues();
  const cutoff=new Date();
  cutoff.setFullYear(cutoff.getFullYear()-v.years);
  cutoff.setDate(cutoff.getDate()-v.days);
  cutoff.setHours(cutoff.getHours()-v.hours);
  cutoff.setMinutes(cutoff.getMinutes()-v.minutes);
  cutoff.setSeconds(cutoff.getSeconds()-v.seconds);
  return Math.min(cutoff.getTime(), Date.now()-730*86400000);
}
function retentionLabel(){
  const v=getRetentionValues();
  return `${v.years} 年 + ${v.days} 天 + ${v.hours} 小时 + ${v.minutes} 分钟 + ${v.seconds} 秒`;
}
function pruneHistoryBefore(cutoffMs){return storage.prune(cutoffMs);}
async function applyRetentionPolicy(showFeedback=true){
  const cutoff=getRetentionCutoffMs();
  const deleted=await pruneHistoryBefore(cutoff);
  for(const kind of ['system','server','plugin','error']){
    logs[kind]=logs[kind].filter(row=>!Number.isFinite(Number(row.timestampMs))||Number(row.timestampMs)>=cutoff);
  }
  qsoRecords=qsoRecords.filter(row=>!Number.isFinite(Number(row.timestampMs))||Number(row.timestampMs)>=cutoff);
  qsoSegments=qsoSegments.filter(row=>!Number.isFinite(Number(row.timestampMs??row.startAtMs))||Number(row.timestampMs??row.startAtMs)>=cutoff);
  if($('retentionStatus'))$('retentionStatus').textContent=`当前期限：${retentionLabel()}；适用于通联、系统运行、服务器连接、插件下载、错误与警告日志。${deleted?`本次清理 ${deleted} 条到期记录。`:'未发现到期记录。'}`;
  renderLogs();renderQso();
  if(showFeedback)toast(`日志保留策略已应用：${retentionLabel()}`);
  return deleted;
}
async function saveRetentionPolicy(){
  const yearsEl=$('logRetentionYears'),daysEl=$('logRetentionDays'),hoursEl=$('logRetentionHours'),minutesEl=$('logRetentionMinutes'),secondsEl=$('logRetentionSeconds');
  const years=Math.floor(Number(yearsEl.value)||0);
  if(years<2){
    yearsEl.value='2';
    showModal(`<span class="eyebrow">LOG RETENTION REQUIREMENT</span><h2>保存期限不能低于 2 年</h2><p>根据相关规定，业余无线电通联记录至少应保存 2 年，以备有关部门依法查阅。为满足该项保存要求，本软件的通联记录及其他日志保存期限均不得低于 2 年。</p><p>你输入的期限不足 2 年，系统已将年限恢复为 2 年。本次尚未应用设置，请确认后再次点击“保存并应用”。</p><div class="modal-actions"><button class="primary-button" id="closeComponent">我知道了</button></div>`);
    addSystem('用户尝试将日志保留期限设为低于 2 年；已按规定要求拦截并提示','WARN');
    return;
  }
  const clamp=(el,min,max)=>{const n=Math.floor(Number(el.value)||0);const v=Math.min(max,Math.max(min,n));el.value=String(v);return v;};
  clamp(daysEl,0,9999);clamp(hoursEl,0,23);clamp(minutesEl,0,59);clamp(secondsEl,0,59);
  state.logRetentionYears=Number(yearsEl.value);
  state.logRetentionDays=Number(daysEl.value);
  state.logRetentionHours=Number(hoursEl.value);
  state.logRetentionMinutes=Number(minutesEl.value);
  state.logRetentionSeconds=Number(secondsEl.value);
  try{await persist();await applyRetentionPolicy(true);}catch{toast('保留策略保存或清理失败，请重试','error');}
}
async function loadHistoryData(){
  try{
    try{await pruneHistoryBefore(getRetentionCutoffMs());}catch{toast('本次到期清理未完成，仍可读取历史','warn');}
    for(const kind of ['system','server','plugin','error']){
      const loaded=await loadHistoryRecords(kind);
      logs[kind]=mergeHistoryRecords(loaded,logs[kind]);
    }
    const qsoLoaded=await loadHistoryRecords('qso');
    qsoRecords=mergeHistoryRecords(qsoLoaded,qsoRecords).map(normalizeQsoSession);
    const segmentLoaded=await loadHistoryRecords('qso-segment');
    qsoSegments=mergeHistoryRecords(segmentLoaded,qsoSegments);
    reconcileLocalAddress(true);

    // Never count the hours between a process crash and a later restart.
    // Older clients did not checkpoint. Use the last recorded speech instead.
    const lastActivity=new Map();
    for(const seg of qsoSegments){
      lastActivity.set(seg.sessionId,Math.max(lastActivity.get(seg.sessionId)||0,seg.endAtMs||seg.startAtMs||seg.timestampMs||0));
    }
    const interrupted=new Map();
    for(const row of qsoRecords){
      if(row.status!=='active'||row.id===activeQsoSession?.id)continue;
      row.status='interrupted';row.result='应用退出时会话未正常结束';
      row.endAtMs=Math.max(row.startAtMs,row.lastSeenMs||0,lastActivity.get(row.id)||0);
      row.endTime=new Date(row.endAtMs).toLocaleString('zh-CN',{hour12:false});
      row.duration=formatDuration(liveSeconds(row,row.endAtMs));
      interrupted.set(row.id,row.endAtMs);
      persistHistoryRecord('qso',row).catch(()=>{});
    }
    for(const segment of qsoSegments){
      if(segment.status!=='active'||segment.id===activeQsoSegment?.id)continue;
      const start=segment.startAtMs||segment.timestampMs;
      segment.status='interrupted';
      segment.endAtMs=Math.max(start,interrupted.get(segment.sessionId)||0);
      segment.endTime=new Date(segment.endAtMs).toLocaleString('zh-CN',{hour12:false});
      segment.durationMs=segment.endAtMs-start;
      segment.duration=formatDuration(Math.floor(segment.durationMs/1000));
      persistHistoryRecord('qso-segment',segment).catch(()=>{});
    }
    renderLogs();renderQso();renderSessionParticipants();
    if($('retentionStatus'))$('retentionStatus').textContent=`当前期限：${retentionLabel()}；全部通联会话、发言明细及四类系统日志均在本机持久保存。`;
  }catch{ $('retentionStatus').textContent='读取加密日志库失败，请检查磁盘空间和文件状态。'; }
}

function addLog(type,level,message){
  if(!['system','server','plugin','error'].includes(type))return;
  const entry={id:makeHistoryId(type),kind:type,time:dateTime(),timestampMs:Date.now(),level,message:String(message??'')};
  logs[type].unshift(entry);
  persistHistoryRecord(type,entry).catch(err=>console.warn('日志持久化失败',err));
  if(currentPage==='logs'&&activeLog===type&&!addLog.paint){
    addLog.paint=requestAnimationFrame(()=>{addLog.paint=0;if(currentPage==='logs')renderLogs();});
  }
}
function addSystem(message,level='INFO'){addLog('system',level,message);}
function addServerLog(message,level='INFO'){addLog('server',level,message);}
function addPluginLog(message,level='INFO'){addLog('plugin',level,message);$('pluginLog').textContent=`[${level}] ${message}\n`+$('pluginLog').textContent;}
function addError(message){addLog('error','ERROR',message);}
function navigate(page){const dict=PAGE_TITLES_BY_LANG[getLang()]||PAGE_TITLES_BY_LANG['zh-CN'];if(!dict[page])return;window.setMapFull?.(false);currentPage=page;wakeWave();if(page==='radio')renderTgActivity();$all('.page').forEach(p=>p.classList.toggle('active',p.id===`page-${page}`));$all('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.page===page));updatePageHeading(page);if(page==='servers'){renderServers();checkDirectory(directoryMode());}if(page==='status')refreshPublicIp();if(page==='permissions')refreshAccess();if(page==='qso')renderQso();if(page==='logs')renderLogs();if(page==='accounts')syncCredentialVisibility();if(page==='location'||page==='radio')showStationMapPage(page);window.scrollTo({top:0,behavior:'smooth'});}
function selectedHost(){const mode=$('modeSelect').value;return allHosts(mode).find(h=>h.name===$('radioHost').value)||null;}
const builtins=Object.fromEntries(MODES.map(mode=>[mode,(window.WAVEPILOT_HOSTS?.[mode]||[]).map(
  ([name,address,port])=>({name,address,port,network:'内置目录'}))]));
const directoryCache=new Map(),directoryPending=new Map(),checkedAt=new Map();
const directoryMode=()=>$('serverProtocolTabs').querySelector('.selected')?.dataset.mode||$('modeSelect').value;
const customDirectory=()=>$('serverSource').value==='custom';
const directoryKey=mode=>'wp-dir-v1:'+mode+':'+(customDirectory()?'custom:'+hashDirectory($('customServer').value.trim()):'official');
function hashDirectory(url){
  let hash=2166136261;
  for(const c of url)hash=Math.imul(hash^c.charCodeAt(0),16777619);
  return (hash>>>0).toString(36);
}
function cleanHosts(input){
  if(!Array.isArray(input))return [];
  return input.filter(h=>h&&typeof h.name==='string'&&h.name.length>0&&h.name.length<=160&&
    typeof h.address==='string'&&h.address.length<=255&&/^[a-zA-Z0-9.:-]+$/.test(h.address)&&
    Number.isInteger(h.port)&&h.port>0&&h.port<=65535).map(({name,address,port})=>({name,address,port}));
}
function directoryRecord(mode){
  const key=directoryKey(mode);
  if(!directoryCache.has(key)){
    let record={hosts:[],at:0};
    try{
      const saved=JSON.parse(storage.getItem(key)||'null');
      if(saved)record={hosts:cleanHosts(saved.hosts),at:Number(saved.at)||0,cached:true};
    }catch{}
    directoryCache.set(key,record);
  }
  return directoryCache.get(key);
}
function allHosts(mode){
  const list=new Map();
  if(!customDirectory())for(const node of builtins[mode]||[])list.set(node.name,node);
  const record=directoryRecord(mode);
  for(const node of record.hosts)list.set(node.name,{...node,network:customDirectory()?'自定义目录':record.cached?'目录缓存':'在线目录'});
  // A refresh must never redirect a saved login to a different endpoint.
  const saved=state.savedNodes[mode];
  if(saved?.name&&saved.address&&Number(saved.port)>0){
    const current=list.get(saved.name);
    if(!current||current.address!==saved.address||current.port!==saved.port)
      list.set(saved.name,{...saved,network:'已保存节点'});
  }
  for(const node of manualHosts[mode]||[])list.set(node.name,node);
  return [...list.values()];
}
let directoryPage=0;
function renderServers(){
  const mode=directoryMode(),list=allHosts(mode),record=directoryRecord(mode),key=directoryKey(mode);
  const q=$('serverSearch').value.trim().toLowerCase();
  const filtered=list.filter(h=>(h.name+' '+h.address+' '+h.network).toLowerCase().includes(q));
  const pageSize=60,last=Math.max(0,Math.ceil(filtered.length/pageSize)-1);
  directoryPage=Math.max(0,Math.min(last,directoryPage));
  const from=directoryPage*pageSize;
  const rows=document.createDocumentFragment();
  for(const h of filtered.slice(from,from+pageSize)){
    const row=document.createElement('tr');
    row.innerHTML='<td class="host-name-cell"><b></b><small></small></td><td></td><td></td><td></td><td><span class="table-status"><i></i>已载入</span></td><td><button class="table-action">选择</button></td>';
    row.querySelector('b').textContent=h.name;row.querySelector('small').textContent=mode;
    row.children[1].textContent=h.address;row.children[2].textContent=h.port;
    row.children[3].textContent=h.network||'自定义节点';
    row.querySelector('button').onclick=()=>{
      if(connected||connecting){toast('请先断开当前连接','warn');return;}
      state.selectedHosts[mode]=h.name;$('modeSelect').value=mode;state.mode=mode;
      syncModeUI();persist();syncCredentialVisibility();toast('已选择 '+h.name);navigate('radio');
    };
    if((manualHosts[mode]||[]).includes(h)){
      const remove=document.createElement('button');
      remove.type='button';remove.className='table-action delete-node';remove.textContent='删除';
      remove.onclick=()=>deleteManualNode(mode,h);
      row.lastElementChild.append(remove);
    }
    rows.append(row);
  }
  if(!filtered.length){
    const row=document.createElement('tr'),cell=row.insertCell();cell.colSpan=6;cell.className='empty-hosts';
    cell.textContent=q?'没有匹配的服务器，请更换关键词。':mode==='IAX'?'IAX 使用运营方分配的服务器，请在下方手动添加。':'可同步目录或手动添加节点。';
    rows.append(row);
  }
  $('serverRows').replaceChildren(rows);
  $('serverProtocolCount').textContent=MODES.length;$('serverNodeCount').textContent=list.length;
  $('serverNodeHint').textContent=mode==='IAX'?'手动配置':list.length?'已载入节点':'等待同步或添加';
  $('serverSourceLabel').textContent=mode==='IAX'?'手动添加':customDirectory()?'自定义列表':record.hosts.length?(record.cached?'目录缓存':'在线目录'):'内置目录';
  $('serverTableCount').textContent=(filtered.length?(from+1)+'–'+Math.min(from+pageSize,filtered.length):'0')+' / '+filtered.length+' 个节点';
  $('serverPager').hidden=!last;$('serverPrev').disabled=!directoryPage;$('serverNext').disabled=directoryPage===last;
  const busy=directoryPending.has(key);
  $('syncServers').disabled=busy||mode==='IAX';
  $('syncServers').textContent=busy?'同步中…':mode==='IAX'?'需手动添加':'↻ 同步当前协议';
  $('serverSyncTime').textContent=busy?'同步中':record.at?new Date(record.at).toLocaleDateString():mode==='IAX'?'—':'未同步';
  $('directorySourceText').textContent=mode+' · '+(busy?'正在更新，现有节点可用':record.error?'更新失败，已保留原有节点':$('serverSourceLabel').textContent);
}
function syncDirectorySource(){$('customServerWrap').classList.toggle('hidden',!customDirectory());}
function refreshDirectoryUi(mode){
  if(mode===directoryMode())renderServers();
  if(mode===$('modeSelect').value)fillRadioHosts();
}
function syncServers(mode=directoryMode(),auto=false,quiet=false){
  if(mode==='IAX'||!nativeApp)return;
  const key=directoryKey(mode),url=customDirectory()?$('customServer').value.trim():null;
  if(directoryPending.has(key))return directoryPending.get(key);
  const record=directoryRecord(mode);
  if(auto){
    if(!navigator.onLine||$('gpsGate').classList.contains('visible'))return;
    const policy=$('syncPolicy').value;
    if(policy==='仅手动同步')return;
    const ttl=policy==='每周同步'?7*86400000:policy==='每 24 小时同步'?86400000:0;
    const last=checkedAt.get(key);
    if((last&&Date.now()-last<(ttl||Infinity))||(ttl&&Date.now()-record.at<ttl))return;
  }
  if(url!==null){
    try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error();}
    catch{if(!auto&&!quiet)toast('请填写有效的目录地址','warn');return;}
  }
  const request=Promise.resolve().then(async()=>{
    try{
      const data=await invoke('sync_hosts',{mode,customUrl:url});
      const hosts=cleanHosts(data?.hosts);
      if(!hosts.length)throw Error('目录没有有效节点');
      const next={hosts,at:data.cached?record.at:Date.now(),cached:!!data.cached};
      directoryCache.set(key,next);
      checkedAt.set(key,Date.now());
      try{storage.setItem(key,JSON.stringify(next));}catch{}
      addServerLog(mode+' 目录已载入 '+hosts.length+' 个节点'+(data.cached?'（缓存）':''));
      if(!auto&&!quiet)toast(mode+' 已载入 '+hosts.length+' 个节点');
    }catch{
      record.error=true;
      addServerLog(mode+' 目录更新失败，保留现有节点','WARN');
      if(!auto&&!quiet)toast('未取得新目录，已保留原有节点','warn');
    }finally{
      directoryPending.delete(key);
      if(directoryKey(mode)===key)refreshDirectoryUi(mode);
      databases.paint();
    }
  });
  directoryPending.set(key,request);
  if(mode===directoryMode())renderServers();
  return request;
}
function checkDirectory(mode){return syncServers(mode,true);}
function bindDirectories(){
  const select=()=>{
    directoryPage=0;renderServers();fillRadioHosts();checkDirectory(directoryMode());
  };
  $('serverProtocolTabs').addEventListener('click',e=>{
    const b=e.target.closest('button[data-mode]');if(!b)return;
    $all('#serverProtocolTabs button').forEach(x=>x.classList.toggle('selected',x===b));
    $('serverSearch').value='';directoryPage=0;renderServers();checkDirectory(directoryMode());
  });
  $('serverSearch').oninput=()=>{directoryPage=0;renderServers();};
  $('serverPrev').onclick=()=>{directoryPage--;renderServers();};
  $('serverNext').onclick=()=>{directoryPage++;renderServers();};
  $('syncServers').onclick=()=>syncServers();
  $('addServerOpen').onclick=()=>{$('newHostName').focus();$('newHostName').scrollIntoView({block:'center'});};
  $('addServer').onclick=addManualServer;
  $('serverSource').onchange=()=>{syncDirectorySource();persist();select();};
  $('sourceSettingsOpen').onclick=()=>$('directorySettings').scrollIntoView({behavior:'smooth',block:'center'});
  $('saveDirectory').onclick=async()=>{
    try{await persist();select();$('directoryStatus').textContent='目录配置已保存';toast('目录配置已保存');}
    catch{$('directoryStatus').textContent='目录配置保存失败';}
  };
  $('resetDirectory').onclick=()=>{
    $('serverSource').value='official';$('customServer').value='';$('syncPolicy').value=defaultState.syncPolicy;
    syncDirectorySource();persist();select();$('directoryStatus').textContent='已恢复内置和官方目录';toast('已恢复内置和官方目录');
  };
  window.addEventListener('online',()=>checkDirectory($('modeSelect').value));
  setInterval(()=>checkDirectory($('modeSelect').value),3600000);
}
function fillRadioHosts(){
  const mode=$('modeSelect').value,list=allHosts(mode),sel=$('radioHost');
  const saved=state.selectedHosts?.[mode]||(state.mode===mode?state.host:'');
  sel.replaceChildren();
  sel.add(new Option(list.length?'请选择服务器':'请同步目录或添加服务器',''));
  for(const h of list)sel.add(new Option(h.name,h.name));
  sel.value=list.some(h=>h.name===saved)?saved:'';
  updateRadioContext();syncCredentialVisibility();
}
function syncModeUI(){const mode=$('modeSelect').value;if(!restoring)checkDirectory(mode);if($('barMode'))$('barMode').textContent=mode+' · '+$('connectionText').textContent;const isDMR=mode==='DMR',isM17=mode==='M17',isDstar=['REF','XRF','DCS'].includes(mode);$('dmrFields').classList.toggle('hidden',!isDMR);$('m17Fields').classList.toggle('hidden',!isM17);$('ysfFields').classList.toggle('hidden',!['YSF','FCS'].includes(mode));$('p25Fields').classList.toggle('hidden',mode!=='P25');$('nxdnFields').classList.toggle('hidden',mode!=='NXDN');$('iaxFields').classList.toggle('hidden',mode!=='IAX');$('dstarFields').classList.toggle('hidden',!isDstar);$('radioContext').textContent=`${mode} · ${mode==='DMR'?'Slot / CC / TGID':mode==='M17'?'CAN / Voice Mode':isDstar?'D-STAR Callsign Routing':'Protocol Configuration'}`;fillRadioHosts();updateProtocolAdvancedSummary();syncCredentialVisibility();}
function updateProtocolAdvancedSummary(){
  const mode=$('modeSelect')?.value||'DMR';
  const usesModule=['M17','XRF','DCS'].includes(mode);
  $('moduleSelect').closest('label').hidden=!usesModule;
  const parts=usesModule?['模块 '+$('moduleSelect').value]:[];
  if(mode==='DMR')parts.push(`TS${$('slotSelect')?.value||'2'}`,`CC${$('ccSelect')?.value||'0'}`,`TG${$('tgidInput')?.value||'91'}`);
  else if(mode==='M17')parts.push(`CAN ${$('canSelect')?.value||'0'}`,String($('m17Rate')?.value||'Voice Full'));
  else if(['YSF','FCS'].includes(mode))parts.push(String($('ysfMode')?.value||'VW'),String($('ysfRate')?.value||'Voice Full'));
  else if(mode==='P25')parts.push(`目标 ${$('p25Target')?.value||'—'}`);
  else if(mode==='NXDN')parts.push(`目标 ${$('nxdnTarget')?.value||'—'}`,`RAN ${$('nxdnRan')?.value||'0'}`);
  else if(mode==='IAX')parts.push(`节点 ${$('iaxNode')?.value||'未设置'}`);
  else if(['REF','XRF','DCS'].includes(mode))parts.push(`MY ${$('mycall')?.value||'N0CALL'}`,`UR ${$('urcall')?.value||'CQCQCQ'}`);
  const summary=$('protocolAdvancedSummary');
  if(summary)summary.textContent=`高级参数 · ${parts.join(' · ')}`;
}
function updateRadioContext(){const h=selectedHost();$('hostContext').textContent=`当前节点：${h?.name||'未选择'}`;}
function networkAuth(){
  const mode=$('modeSelect').value,h=selectedHost();
  const scope=$('credentialNetworkSelect').value||'auto';
  if(mode!=='DMR')return mode==='IAX'?'iax':'none';
  if(scope!=='auto'&&scope!=='asl')return scope;
  const name=((h?.name||'')+' '+(h?.network||'')).toLowerCase();
  if(/brandmeister|^bm[_ -]?/.test(name))return 'bm';
  if(name.includes('tgif'))return 'tgif';
  if(/adn|dmr\+/.test(name))return 'adn';
  return 'dmr';
}
function credentialKey(){
  const host=selectedHost(),auth=networkAuth(),base=[String(host?.address||'').trim().toLowerCase(),Number(host?.port),auth];
  const identity=$('modeSelect').value==='IAX'?[$('iaxUser').value.trim()]:
    [$('accountCallsign').value.trim().toUpperCase(),$('accountDmrId').value.trim(),$('accountEssid').value];
  return JSON.stringify(base.concat(identity));
}
let credentialRead=0;
function syncCredentialVisibility(){
  const required=networkAuth();
  $all('[data-credential]').forEach(row=>row.classList.toggle('hidden',row.dataset.credential!==required));
  $('credentialHint').textContent=`当前服务器 · ${selectedHost()?.name||'未选择'} · ${{bm:'BrandMeister 热点密码',tgif:'TGIF',adn:'ADN / DMR+',dmr:'DMR 专用密码',asl:'ASL Web Transceiver',iax:'IAX2 节点注册',none:'无需额外密码'}[required]}`;
  $('keyringRow').hidden=!nativeApp||!['DMR','IAX'].includes($('modeSelect').value)||required==='none';
  const scope=credentialKey();
  if(credentialScope&&credentialScope!==scope){
    $all('.credential-row input').forEach(el=>el.value='');
    $('rememberSecret').checked=false;$('keyringStatus').textContent='';
  }
  const changed=credentialScope!==scope;
  credentialScope=scope;
  if(changed&&!$('keyringRow').hidden){
    let config;try{config=nodeConfig();}catch{credentialScope='';return;}
    const field=$(required+'Password');
    if(field)field.placeholder='请输入节点密码';
    const read=++credentialRead;
    invoke('has_secret',{config}).then(saved=>{
      if(read!==credentialRead||credentialKey()!==scope)return;
      if(saved===false&&!field?.value)$('keyringStatus').textContent='当前节点、身份和 ESSID 尚未保存密码';
      if(credentialScope!==scope||saved!==true||!field||field.value)return;
      field.placeholder='已加密保存，留空沿用';$('rememberSecret').checked=true;
      $('keyringStatus').textContent='已识别当前身份、ESSID 和节点的已存密码';
    }).catch(()=>{
      if(read===credentialRead&&credentialKey()===scope)$('keyringStatus').textContent='无法核验已存密码，请检查加密配置库';
    });
  }
}
function deleteManualNode(mode,node){
  if(connected||connecting)return toast('请先断开当前连接','warn');
  showModal('<h2>删除手动节点？</h2><p id="manualNodeName"></p>'+
    '<p>只删除此手动配置，保留通联记录和独立保存的节点密码。如需忘记密码，请先在账户与身份页删除。</p>'+
    '<div class="modal-actions"><button class="secondary-button" id="closeComponent">取消</button>'+
    '<button class="primary-button" id="confirmDeleteNode">确认删除</button></div>');
  $('manualNodeName').textContent=mode+' · '+node.name+' · '+node.address+':'+node.port;
  $('confirmDeleteNode').onclick=async()=>{
    if(connected||connecting)return toast('请先断开当前连接','warn');
    $('confirmDeleteNode').disabled=true;
    const previous=manualHosts[mode],selection=state.selectedHosts[mode],saved=state.savedNodes[mode],host=state.host;
    manualHosts[mode]=previous.filter(h=>h!==node);
    if(selection===node.name)delete state.selectedHosts[mode];
    if(saved?.name===node.name)delete state.savedNodes[mode];
    if(state.mode===mode&&host===node.name)state.host='';
    fillRadioHosts();
    try{
      await persist();
      addServerLog('已删除手动节点 '+mode+' · '+node.name);
      toast('已从配置库删除手动节点');
    }catch{
      manualHosts[mode]=previous;state.host=host;
      if(selection)state.selectedHosts[mode]=selection;
      if(saved)state.savedNodes[mode]=saved;
      fillRadioHosts();toast('删除未完成，请重试','error');
    }
    closeModal();renderServers();
  };
}
function addManualServer(){if(connected||connecting){toast('请先断开当前连接','warn');return;}const mode=$('serverProtocolTabs').querySelector('.selected')?.dataset.mode||$('modeSelect').value;const name=$('newHostName').value.trim(),address=$('newHostAddress').value.trim(),port=Number($('newHostPort').value),user=$('newHostUser').value.trim();if(!name||!address||/\s|\/|@/.test(address)||!Number.isInteger(port)||port<1||port>65535){toast('请填写有效的名称、主机地址和 1–65535 端口','warn');return;}manualHosts[mode]=[...(manualHosts[mode]||[]).filter(h=>h.name!==name),{name,address,port,network:'自定义节点',user}];state.selectedHosts[mode]=name;$('modeSelect').value=mode;state.mode=mode;syncModeUI();persist();$('newHostName').value='';$('newHostAddress').value='';$('newHostPort').value='';$('newHostUser').value='';renderServers();fillRadioHosts();addServerLog(`手动添加 ${mode} 节点：${name} ${address}:${port}`);toast(`已添加 ${name}`);}
function syncGainLabels(){const mg=Number($('micGain').value),vol=Number($('outputVolume').value);$('micValue').textContent=`${mg}%`;$('volumeValue').textContent=`${vol}%`;$('audioMicValue').textContent=`${mg}%`;$('audioVolumeValue').textContent=`${vol}%`;}
function syncRecordingUI(){if(!$('recordToggle').checked)flushTrack(true);const on=$('recordToggle').checked;$('recordingEnabled').checked=on;$('recordUplink').disabled=!on;$('recordDownlink').disabled=!on;$('recordState').textContent=on?'已启用（分轨）':'已关闭';}
function syncPluginSource(){
  const source=$('pluginSource')?.value||'pizzanbeer';
  $('pluginUrlWrap')?.classList.toggle('hidden',source!=='custom');
  const names={pizzanbeer:'Pizzanbeer（默认首选）',gw8szl:'GW8SZL / DudeStar',dvbr:'DVBR 社区镜像',va2dg:'VA2DG 镜像',somfueal:'Somfueal 镜像',ke0zvd:'KE0ZVD（部分平台直链）',custom:'自定义来源'};
  $('pluginSourceSummary').textContent=source==='custom'
    ?($('pluginUrl').value.trim()||'请填写自定义插件目录或完整文件地址；仅使用此地址。')
    :source==='pizzanbeer'
      ?'默认首选：Pizzanbeer；只有主源不可用、缺少当前平台文件或下载失败时，才按顺序逐个尝试备用来源。'
      :`手动指定：${names[source]}；只使用此来源，不自动切换到其他镜像。`;
  if(state){state.pluginSource=source;state.pluginUrl=$('pluginUrl')?.value.trim()||'';persist();}
}
function updateOperatorCards(){reception.present();paintAlias();$('ownCallsignDisplay').textContent=$('accountCallsign').value.trim().toUpperCase()||'未设置呼号';if($('liveOwnCallsign'))$('liveOwnCallsign').textContent=$('accountCallsign').value.trim().toUpperCase()||'未设置呼号';$('ownIdDisplay').textContent=$('accountDmrId').value.trim()||'未设置 DMR ID';$('ownEssidDisplay').textContent=$('accountEssid').value;$('mycallMain').value=$('mycall').value;$('urcallMain').value=$('urcall').value;}
function localIpText(){
  const parts=[];
  if(networkInfo.publicIpv4)parts.push('IPv4 '+networkInfo.publicIpv4);
  if(networkInfo.publicIpv6)parts.push((networkInfo.directV6?'IPv6（直连检测） ':'IPv6 ')+networkInfo.publicIpv6);
  return parts.join(' · ')||'暂不可用';
}
function remoteIpText(){return networkInfo.remotePeerIp||'协议未提供（通常经反射器/服务器转发）';}
function serverIpText(){const list=networkInfo.serverIps||[];return list.length?list.join(', '):'尚未解析 / 未连接';}
let addressQuery=null,serverLookup=0,ipRetry=null;
const nextIpCheck=[0,0];
function renderNetworkInfo(){
  $('ownIpDisplay').textContent=addressQuery&&!networkInfo.publicIpv4&&!networkInfo.publicIpv6?'正在检测…':localIpText();
  $('refreshPublicIp').disabled=!!addressQuery;
  const missing6=!networkInfo.publicIpv6;
  $('ipNote').hidden=!!addressQuery||!nextIpCheck.some(Boolean)||(!missing6&&!!networkInfo.publicIpv4);
  $('ipReason').textContent=missing6?'未取得公网 IPv6，请检查 IPv6 路由、代理和检测服务。直连会向检测服务提供真实出口地址。':'未取得公网 IPv4';
  $('directIPv6').hidden=!missing6;
  $('remoteIpDisplay').textContent=remoteIpText();$('serverIpDisplay').textContent=serverIpText();
}
function refreshPublicIp(force=false,direct=false,repeat=false){
  if(addressQuery)return addressQuery;
  const families=[false,true].filter(v6=>direct?v6:force||Date.now()>=nextIpCheck[+v6]);
  if(!nativeApp||!families.length||quitting||accessRefused||!approvedDevice()||$('gpsGate').classList.contains('visible'))return Promise.resolve();
  clearTimeout(ipRetry);
  addressQuery=Promise.all(families.map(async ipv6=>{
    const key=ipv6?'publicIpv6':'publicIpv4';
    networkInfo[key]=null;
    if(ipv6)networkInfo.directV6=direct;
    try{
      const ip=await invoke('get_public_ip',{ipv6,direct});
      if(typeof ip==='string'&&ip.length<=45&&ip.includes(':')===ipv6)networkInfo[key]=ip;
    }catch{}
    nextIpCheck[+ipv6]=Date.now()+(networkInfo[key]?300000:30000);
    renderNetworkInfo();
  })).then(()=>{
    const missing=['IPv4','IPv6'].filter((_,i)=>!networkInfo[i?'publicIpv6':'publicIpv4']);
    addSystem((direct?'本次直连检测':'公网出口地址')+' · '+localIpText()+
      (missing.length?' · 未取得 '+missing.join('、'):''),missing.length?'WARN':'INFO');
    if(missing.length&&!repeat&&!direct)ipRetry=setTimeout(()=>{
      if(!quitting&&navigator.onLine&&!$('gpsGate').classList.contains('visible'))refreshPublicIp(false,false,true);
    },30500);
    if(activeQsoSession){activeQsoSession.localIp=localIpText();persistActiveQsoSession();}
  }).finally(()=>{addressQuery=null;renderNetworkInfo();});
  renderNetworkInfo();
  return addressQuery;
}
async function refreshNetworkInfo(host=selectedHost()){
  const id=++serverLookup;
  refreshPublicIp();
  let ips=[];
  if(nativeApp&&host){
    try{const data=await invoke('get_network_info',{host:host.address,port:Number(host.port)||null});
      ips=Array.isArray(data?.serverIps)?data.serverIps:[];
    }catch{addServerLog('服务器地址解析失败','WARN');}
  }
  if(id===serverLookup){
    networkInfo.serverIps=ips;renderNetworkInfo();
    if(activeQsoSession){activeQsoSession.serverIp=serverIpText();persistActiveQsoSession();}
  }
  return networkInfo;
}
function setRemotePeerIp(ip){const value=String(ip||'').trim();networkInfo.remotePeerIp=value||null;renderNetworkInfo();}
async function bindNetworkEvents(){if(!window.__TAURI__?.event?.listen)return;try{await window.__TAURI__.event.listen('wavepilot-network-info',event=>{const p=event.payload||{};if(Array.isArray(p.server_ips))networkInfo.serverIps=p.server_ips;if(Object.prototype.hasOwnProperty.call(p,'remote_peer_ip'))networkInfo.remotePeerIp=p.remote_peer_ip;renderNetworkInfo();});await window.__TAURI__.event.listen('wavepilot-lastheard',event=>{const p=event.payload||{};applyTgActivitySnapshot(p.records||p.events||[],p.source||'网络 Last-Heard');});await window.__TAURI__.event.listen('wavepilot-rx-start',event=>beginRxTalkspurt(event.payload||{}));await window.__TAURI__.event.listen('wavepilot-rx-end',event=>endRxTalkspurt(event.payload||{}));await window.__TAURI__.event.listen('wavepilot-station-metadata',event=>updateParticipantMetadata(event.payload||{}));await window.__TAURI__.event.listen('wavepilot-tx-start',event=>window.WavePilotRadioEvents.onTxStart(event.payload||{}));await window.__TAURI__.event.listen('wavepilot-tx-end',e=>window.WavePilotRadioEvents.onTxEnd(e.payload));}catch(e){addError(`网络地址 / Last-Heard / RX 事件监听失败：${String(e)}`);}}
function clearGpsRuntime(){fixConfirmedAt=0;lastHistoryArea=null;resetPhoneLocation();fixSystems='';approximateGrant=false;clearAddress();clearStations();hostWarning('');winRead=null;verifiedHostSource='';waitingForFix=false;clearInterval(winFixTimer);winFixTimer=null;fixProvider='系统定位';watchEpoch++;fixTimestamp=0;resetMap();if(gpsWatchId!==null&&navigator.geolocation){navigator.geolocation.clearWatch(gpsWatchId);gpsWatchId=null;}if(ipRefreshTimer!==null){clearInterval(ipRefreshTimer);ipRefreshTimer=null;}window.removeEventListener('online',refreshIpFallback);lastGpsBroadcast=null;state.gpsLat=null;state.gpsLon=null;state.gpsMode='';gpsAccuracy=null;gpsUpdatedAt=null;mapOwnPosition=null;mapRemotePosition=null;mapAutoFit=true;if($('ownGpsDisplay'))$('ownGpsDisplay').textContent='本次定位数据已清除';if($('profileLat'))$('profileLat').value='等待定位';if($('profileLon'))$('profileLon').value='等待定位';if(!$('accountCallsign')?.value && $('stationProfileStatus'))$('stationProfileStatus').textContent='等待自动定位';updateStationDistance();if($('stationMap'))renderStationMap();renderLocationStatus();}
window.addEventListener('pagehide',()=>{clearGpsRuntime();if($('radioIdApiToken'))$('radioIdApiToken').value='';if($('bmApiKey'))$('bmApiKey').value='';});
function setGpsSide(mode,text){/* GPS status is shown in the location page and permission dialog, not in a persistent footer. */}
let accessSerial=0;
async function refreshAccess(){
  const serial=++accessSerial;
  async function permission(name,fallback){
    try{
      const item=await bounded(navigator.permissions.query({name}),1200);
      if(item.state==='prompt'&&state.gpsMode==='system'&&fixTimestamp)return '本次定位成功';
      return ({granted:'已授权',denied:'已拒绝',prompt:'待授权'})[item.state]||fallback;
    }catch{return fallback;}
  }
  const [geo,mic]=await Promise.all([
    androidDevice()?phoneCommand('permission').then(phoneLocationLabel).catch(()=>phoneLocationLabel(null)):
    waitingForFix?(hostStatus?'已授权 · 等待主机位置':'已授权 · 等待新坐标'):shell.os==='windows'&&state.gpsMode==='system'?'已授权 · '+fixQuality():permission('geolocation',state.gpsMode==='system'?'本次定位成功':'系统未提供状态'),
    readMicrophoneStatus()
  ]);
  if(serial!==accessSerial)return;
  const list=[
    ['系统定位',geo],[shell.os==='windows'?'麦克风（系统及应用）':'麦克风',mic],
    ['录音目录',storageProof?.recording?(androidTree()?'已授权 · 读写通过':'目录读写通过'):storageProof?'不可写':'待检测'],
    ['应用数据存储',storageProof?.data?'应用目录可读写':storageProof?'不可写':'待检测'],
    ['网络连接',navigator.onLine?'在线':'离线'],
    ['局域网访问',approvedDevice()?(shell.os==='windows'?'应用已允许 · 防火墙管理':'应用已允许 · 系统管理'):'待授权'],
    ['扬声器',approvedDevice()?(speakerFound?'应用已允许 · 检测到设备':'应用已允许 · 系统管理'):'待授权'],
    ['IP 区域估算',!shell.desktop?'仅桌面端':storage.getItem('wavepilot-ip-fallback-consent')==='1'?'已同意':'未启用']
  ];
  if(shell.os==='windows'||androidDevice())list.push(['麦克风输入',inputProblem||$('captureDevice').selectedOptions[0]?.textContent||'待检测']);
  if(hostStatus)list.push(['主机定位',hostStatus==='redirected'?'已排除远程位置':'等待主机位置']);
  $('accessIpRow').hidden=!shell.desktop;
  $('accessIp').checked=$('ipFallbackConsent').checked;
  $('accessStartup').hidden=!shell.desktop;
  $('accessStartup').textContent=shell.autostart?'关闭开机自启':'开启开机自启';
  if(shell.desktop)list.push(['开机自启',typeof shell.autostart==='boolean'?(shell.autostart?'已开启':'未开启'):'系统未提供状态']);
  $('accessResults').replaceChildren(...list.map(([name,value])=>{
    const row=document.createElement('div'),pill=document.createElement('span');
    row.textContent=name;pill.textContent=value;
    if(/未|拒绝|不可|离线|服务关闭|读取失败|待检测|待授权|不支持|管理|大致位置|等待主机位置|等待新坐标/.test(value))pill.className='warn';
    row.append(pill);return row;
  }));
}
$('accessRefresh').onclick=async()=>{await probeStorage();await refreshAccess();$('accessHelp').textContent=storageReport(storageProof);};
$('accessIp').onchange=async e=>{
  const enabled=e.target.checked;
  try{
    await storage.setItem('wavepilot-ip-fallback-consent',enabled?'1':'0');
    $('ipFallbackConsent').checked=enabled;
    if($('ipFallbackToggle'))$('ipFallbackToggle').checked=enabled;
    if(!enabled&&state.gpsMode==='ip'){clearGpsRuntime();state.gpsMode='';state.gpsLat=null;state.gpsLon=null;mapOwnPosition=null;lockGate(true);}
  }finally{refreshAccess();}
};
$('accessStartup').onclick=async()=>{
  const box=$('autoStart');
  if(box.disabled){$('accessHelp').textContent='请在系统启动应用中管理 WavePilot。';return;}
  box.checked=!box.checked;await box.onchange();refreshAccess();
};
$('accessLan').onclick=()=>{
  $('accessHelp').textContent='公网节点通常无需局域网入站权限。Windows 在“Windows 安全中心 → 防火墙和网络保护 → 允许应用通过防火墙”检查 WavePilot 的专用网络权限。macOS、iPhone 和 iPad 在“设置 → 隐私与安全性 → 本地网络”中管理。Android 在应用信息 → 权限中查看系统提供的选项。没有单独开关时请检查网络隔离和防火墙。';
};
$('accessMic').onclick=async()=>{
  const status=await authorizeMicrophone();
  $('accessHelp').textContent='麦克风 · '+status+'。只有点击开始发射时才采集声音。';
  refreshAccess();
};
$('accessGeo').onclick=refreshFix;
$('grantAudio').onclick=authorizeMicrophone;
$('restoreFolder').onclick=async()=>{
  flushTrack(true);resolvedFolder='';$('recordPath').value='Recordings/';persist();
  $('recordHint').textContent=storageReport(await probeStorage());
};
$('accessStorage').onclick=$('verifyWav').onclick=async()=>{
  const result=await probeStorage();
  $('accessHelp').textContent=$('recordHint').textContent=storageReport(result);
  if(currentPage==='permissions')refreshAccess();
};
$('useDefaultFolder').onclick=()=>{
  resolvedFolder='';$('recordPath').value='Recordings/';persist();requestGps();
};
window.addEventListener('focus',()=>{if(currentPage==='permissions')refreshAccess();});
function setPermissionRow(name,status,detail=''){const row=document.querySelector(`[data-permission="${name}"]`);if(!row)return;const em=row.querySelector('em');if(em){em.textContent=status;em.title=detail;em.className=status==='已授权'||status==='可用'?'permission-ok':status==='不可用'||status==='已拒绝'?'permission-bad':'permission-pending';}}
function renderPermissionDefaults(){if($('ipFallbackConsent'))$('ipFallbackConsent').checked=storage.getItem('wavepilot-ip-fallback-consent')==='1';setPermissionRow('location','待检查');setPermissionRow('microphone','待检查');setPermissionRow('recording','待检查','录音由麦克风授权、录音能力与文件写入能力共同决定，并非独立系统权限');setPermissionRow('network',navigator.onLine?'可用':'不可用');setPermissionRow('wifi','系统检查','仅在 Wi-Fi 扫描/局域网能力需要时检查；有线网络不要求打开 Wi-Fi');setPermissionRow('storage','待检查','检查应用私有目录写入能力；访问用户选定目录时再由系统文件选择器授权');setPermissionRow('speaker','待检测','扬声器输出通常没有独立运行时权限，检查系统音频输出设备');}
function haversineMeters(lat1,lon1,lat2,lon2){const R=6371000,toRad=v=>v*Math.PI/180;const dLat=toRad(lat2-lat1),dLon=toRad(lon2-lon1),a=Math.sin(dLat/2)**2+Math.cos(toRad(lat1))*Math.cos(toRad(lat2))*Math.sin(dLon/2)**2;return 2*R*Math.asin(Math.sqrt(a));}

function updateStationProfileCoordinates(position){
  if(!position||!Number.isFinite(Number(position.lat))||!Number.isFinite(Number(position.lon)))return;
  const lat=Number(position.lat),lon=Number(position.lon);
  if($('profileLat'))$('profileLat').value=lat.toFixed(6);
  if($('profileLon'))$('profileLon').value=lon.toFixed(6);
  if($('stationProfileStatus') && !$('accountCallsign')?.value)$('stationProfileStatus').textContent=String(position.source||'').toLowerCase()==='ip'?'实时位置：IP 区域估算':'实时位置已自动识别';
}
function composeAdminRegion(parts){return [...new Set((parts||[]).map(x=>String(x||'').trim()).filter(Boolean))].slice(0,5).join(' · ');}
function renderLocationStatus(){
  $('mapFixQuality').textContent=fixQuality();
  const lat=state.gpsLat,lon=state.gpsLon;
  const put=(id,v)=>{if($(id))$(id).textContent=v;};
  const region=mapOwnPosition?.region||(state.gpsMode==='ip'?'行政区级估算，待解析':'行政区信息待解析');
  const waiting=hostStatus?hostMessages[hostStatus]:phoneHint||'已授权 · 等待新坐标';
  const active=state.gpsMode==='system',ip=state.gpsMode==='ip';
  put('locationLongitude',lon==null?'—':lon.toFixed(6)+'°');
  put('locationLatitude',lat==null?'—':lat.toFixed(6)+'°');
  put('locationRegion',lat==null?'等待定位':placeForFix(mapOwnPosition)||region);
  put('locationAccuracy',ip?'仅区域估算':gpsAccuracy==null?'—':'约 '+Math.round(gpsAccuracy)+' 米');
  put('locationProvider',ip?'IP 区域估算':active?(coarseFix()?fixProvider+' · 大致位置':fixProvider):'未获取');
  put('locationConstellation',active?(fixSystems||'系统未报告'):'—');
  put('locationUpdated',gpsUpdatedAt||'—');
  put('locationLiveState',waitingForFix?waiting:active?(fixAge()>30000?'上次定位，正在重新获取':'系统持续更新中'):ip?'区域估算，网络变化时刷新':'尚未启动');
  put('locationSourceStatus',waitingForFix?'已授权 · 定位中':active?'系统定位已启用':ip?'IP 区域估算':'等待系统定位');
  put('ownGpsDisplay',lat==null?(waitingForFix?waiting:'等待 GPS 授权'):placeForFix(mapOwnPosition)||region);
  paintTxPosition();
  $('allowApproximate').hidden=!phoneCoarse||(!waitingForFix&&!!state.gpsMode);
  $('openOwnMap').disabled=lat==null||lon==null;
  if(lat!=null&&lon!=null){
    mapOwnPosition={...(mapOwnPosition||{}),lat,lon,region,
      callsign:$('accountCallsign')?.value||'本机',source:state.gpsMode};
    updateStationProfileCoordinates(mapOwnPosition);
    reconcileLocalAddress();
    $('localWeatherPlace').textContent=weatherPlace(mapOwnPosition,true);
    resolvePhoneAddress();
  }else{
    $('profileLat').value=$('profileLon').value='等待定位';
    if(!$('accountCallsign')?.value&&$('stationProfileStatus'))$('stationProfileStatus').textContent='等待自动定位';
  }
  updateStationDistance();
  if(currentPage==='radio'||currentPage==='location')renderStationMap();
  refreshWeatherSummary();
}

// Coordinate delivery does not depend on map tiles, the current tab or a
// network response. Reuse the active provider and its existing request cache.
function resolvePhoneAddress(){
  if(!nativeApp||state.gpsMode!=='system'||!mapOwnPosition||
      (usableAddress(mapOwnPosition.region)&&!addressAnchor?.refresh)||$('gpsGate').classList.contains('visible')||
      $('gridView').getAttribute('aria-pressed')==='true')return;
  if(isTdt()){
    if(tdtKey())void tdtResolve();
    return;
  }
  // When the desktop SDK is visible it owns this lookup and requests REST only on failure.
  if(shell.desktop&&amapKeyValue()&&!usesWebService()&&['radio','location'].includes(currentPage))return;
  const key=window.WAVEPILOT_MAP_CONFIG?.amapServiceKey||(usesWebService()?standardMapKey():'');
  const id=addressId(mapOwnPosition);
  if(key&&restRegion!==id){
    restRegion=id;
    void serviceRegion(id,key);
  }
}

async function getIpFallbackLocation(){const response=await bounded(fetch('https://ipwho.is/?lang=zh-CN&fields=success,message,ip,country,country_code,region,city,latitude,longitude',{cache:'no-store',credentials:'omit'}),10000);if(!response.ok)throw new Error(`IP 定位服务返回 HTTP ${response.status}`);const data=await response.json();if(!data.success||!Number.isFinite(Number(data.latitude))||!Number.isFinite(Number(data.longitude))||!validPlace([Number(data.longitude),Number(data.latitude)]))throw new Error(data.message||'IP 定位服务没有返回有效坐标');return data;}
function useIpArea(data){
  const lat=Number(data.latitude),lon=Number(data.longitude);
  const rawRegion=composeAdminRegion([data.country,data.region,data.city]);
  const label=geography.last({lat,lon})||nearbyPlace({lat,lon})||rawRegion;
  state.gpsMode='ip';state.gpsLat=lat;state.gpsLon=lon;gpsAccuracy=null;gpsUpdatedAt=dateTime()+'（IP估算）';
  mapOwnPosition={lat,lon,rawRegion,region:'IP 区域估算'+(label?' · '+label:''),
    callsign:$('accountCallsign')?.value||'本机',source:'IP',countryCode:data.country_code};
  renderLocationStatus();geography.ip();
}
async function activateIpFallback(){
  const data=await getIpFallbackLocation();
  if(!$('ipFallbackConsent').checked)throw Error('IP 区域估算未授权');
  useIpArea(data);
  addSystem('已通过 IPWhois 获取区域级位置，公网 IP 未写入日志','INFO');
  if(ipRefreshTimer!==null)clearInterval(ipRefreshTimer);
  ipRefreshTimer=setInterval(()=>refreshIpFallback(),30*60*1000);
  window.addEventListener('online',refreshIpFallback);
}
async function refreshIpFallback(){if(state.gpsMode!=='ip'||!$('ipFallbackConsent')?.checked)return;try{const data=await getIpFallbackLocation();if(state.gpsMode!=='ip')return;
  if(!$('ipFallbackConsent').checked)return;useIpArea(data);addSystem('IP 区域估算已刷新；此结果不代表实时 GPS 轨迹','INFO');}catch(e){addSystem(`IP 位置刷新失败：${String(e.message||e)}`,'WARN');}}
function lockGate(active){
  const shell=document.querySelector('.app-shell');
  shell.toggleAttribute('inert',active);
  if(active)shell.setAttribute('aria-hidden','true');else shell.removeAttribute('aria-hidden');
  document.documentElement.classList.toggle('access-lock',active);
  $('gpsGate').classList.toggle('visible',active);
  if(active&&shell.contains(document.activeElement))$('allowGps').focus();
}
for(const type of ['click','pointerdown','touchstart','keydown','wheel','focusin']){
  document.addEventListener(type,e=>{
    if(!document.documentElement.classList.contains('access-lock')||!e.target.closest?.('.app-shell'))return;
    e.preventDefault();e.stopImmediatePropagation();
  },{capture:true,passive:false});
}
function showPermissionGateError(message){
  lockGate(true);
  $('permissionErrorDetail').hidden=false;
  $('permissionErrorDetail').textContent=message+(/拒绝|撤销|未授权/.test(message)?'。请在系统设置中授权后重试。':'');
}
function bounded(task,ms){
  let timer;
  return Promise.race([task,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('检查超时')),ms);
  })]).finally(()=>clearTimeout(timer));
}
function webLocate(precise){
  const timeout=precise?15000:9000;
  return bounded(new Promise((ok,no)=>navigator.geolocation.getCurrentPosition(ok,no,
    {enableHighAccuracy:precise,maximumAge:shell.os==='ios'?10000:0,timeout})),timeout+1500);
}
async function requestGps(){
  const btn=$('allowGps');
  if(btn.disabled||accessRefused||askingDevice||!approvedDevice())return;
  btn.disabled=true;btn.textContent='正在核对权限…';
  $('grantAudio').disabled=true;$('permissionErrorDetail').hidden=true;
  try{
    if(!storage.ready)throw new Error('本地配置库未就绪');
    const audio=await authorizeMicrophone();
    if(accessRefused)return;
    if((shell.os==='windows'||androidDevice())&&!micAllowed(audio)){
      if(androidDevice()){showPermissionGateError('请先在系统中允许麦克风访问并重试');return;}
      showPermissionGateError(audio==='已拒绝'?'Windows 已拒绝麦克风访问':
        audio==='无法核验'?'无法核验录音权限，请更新 Microsoft Edge WebView2 后重试':'请允许 WavePilot 在发射时使用麦克风，再继续检查');
      return;
    }
    btn.textContent='正在验证本地目录…';
    const proof=await probeStorage(true);
    if(!proof.recording&&/取消|拒绝授权/.test(proof.error)){denyAccess('录音目录授权已拒绝');return;}
    if(!proof.data||!proof.recording){
      $('useDefaultFolder').hidden=!shell.desktop||!$('recordPath').value.trim()||/^Recordings\/?$/.test($('recordPath').value.trim());
      showPermissionGateError(storageReport(proof));return;
    }
    $('useDefaultFolder').hidden=true;
    btn.textContent='正在获取位置…';
    let pos,hostReason='';
    waitingForFix=false;
    try{
      try{pos=await locate(true);}
      catch(err){
        if(err.code===1||err.stale||err.disabled)throw err;
        $('coarseOption').hidden=false;
        if(!$('acceptCoarse').checked)throw err;
        pos=await locate(false);
      }
    }catch(err){
      if(err.stale){
        hostReason=err.hostStatus||'';
        let permission;
        if(androidDevice()){
          const p=await phoneCommand('permission');
          if(!phoneAllowed(p))throw Object.assign(Error('定位权限被拒绝'),{code:1});
          if(!p.enabled)throw Object.assign(Error('已授权，请打开系统定位服务后重试'),{disabled:true});
        }else if(shell.os!=='windows'){
          try{permission=await bounded(navigator.permissions.query({name:'geolocation'}),1200);}catch{}
          if(permission?.state==='denied')throw Object.assign(Error('定位权限被拒绝'),{code:1});
          if(permission?.state==='prompt')throw err;
        }
        waitingForFix=true;
      }else{
        if(err.code===1||mobileDevice||!shell.desktop||!$('ipFallbackConsent').checked)throw err;
      if(!$('acceptCoarse').checked){
        $('coarseOption').hidden=false;
        throw new Error('精确定位暂不可用，如需 IP 区域估算请明确允许本次使用大致位置');
      }
        await activateIpFallback();
      }
    }
    if(pos){
      logHostSource(pos);
      const {latitude,longitude,accuracy}=pos.coords;
      if(!validFix(pos))throw new Error('定位数据已过期，请刷新定位');
      if(coarseFix(pos)&&!$('acceptCoarse').checked){
        $('coarseOption').hidden=false;
        const source=pos.source||'系统';
        const hint=source==='Windows IP'?'Windows 目前只返回 IP 区域。请打开 Wi-Fi 和 Windows 定位服务后重试，或允许本次使用大致位置。':'请开启精确定位后重试，或允许本次使用大致位置。';
        const msg=source+' 定位误差约 '+Math.round(accuracy)+' 米。'+hint;
        setPermissionRow('location','已授权 · 精度不足',msg);
        showPermissionGateError(msg);addSystem(msg,'WARN');return;
      }
      fixTimestamp=pos.timestamp||Date.now();
      state.gpsMode='system';state.gpsLat=latitude;state.gpsLon=longitude;
      gpsAccuracy=accuracy;gpsUpdatedAt=dateTime();
    }
    rememberSource(pos);
    const verified=await readMicrophoneStatus();
    showMicStatus(verified);
    if(accessRefused||quitting)return;
    if(verified==='已拒绝'||verified==='WebView2 未授权'){denyAccess('系统已拒绝麦克风权限');return;}
    if(!micAllowed(verified)||!navigator.onLine){
      clearGpsRuntime();
      showPermissionGateError(!micAllowed(verified)?'麦克风'+verified+'，请授权后重试':'设备离线，请连接网络后重试');
      return;
    }
    setPermissionRow('location',state.gpsMode==='ip'?'IP 区域估算':coarseFix()?'系统区域估算':'已授权',fixQuality());
    lockGate(false);
    if(hostReason){
      hostWarning(hostReason);
    }else if(waitingForFix){
      setPermissionRow('location','已授权 · 等待新坐标');
      renderLocationStatus();
      addSystem('定位已授权，暂未取得有效的新坐标，正在等待更新','WARN');
    }else{
      mapOwnPosition={...(mapOwnPosition||{}),lat:state.gpsLat,lon:state.gpsLon,
        region:mapOwnPosition&&(state.gpsMode==='ip'||addressId(mapOwnPosition)===addressId({lat:state.gpsLat,lon:state.gpsLon}))?mapOwnPosition.region:'行政区信息待解析',
        callsign:$('accountCallsign')?.value||'本机',source:state.gpsMode==='ip'?'IP':'系统定位'};
      renderLocationStatus();
      addSystem('本机定位 · '+localCoordinates());
    }
    watchGps();
    addSystem('麦克风权限 · '+verified+'，启动检查未采音');
    if(inputProblem)addSystem(inputProblem,'WARN');
    toast('启动检查通过');
    storage.setItem('wp-access-completed','2').catch(()=>{});launchAfterAccess();
  }catch(err){
    clearGpsRuntime();
    const msg=({1:'定位权限被拒绝',2:'系统定位服务不可用',3:'定位请求超时'})[err.code]||String(err.message||err);
    setPermissionRow('location',err.code===1?'已拒绝':err.disabled?'已授权 · 定位服务关闭':'待重试',msg);
    if(err.code===1)denyAccess(msg);else{showPermissionGateError(msg);addSystem(msg,'WARN');}
  }finally{
    btn.disabled=accessRefused;$('grantAudio').disabled=accessRefused;btn.textContent='重新检查并继续';
  }
}
let gpsWatchId=null,lastGpsBroadcast=null,fixTimestamp=0,fixConfirmedAt=0,watchEpoch=0;
// The retained coordinates can be older than the latest reading that agrees with them.
const fixAge=()=>Date.now()-Math.max(fixTimestamp,fixConfirmedAt);
function freshenFix(){
  if(shell.os!=='windows'&&!androidDevice()||state.gpsMode!=='system'&&!waitingForFix||fixAge()<15000)return;
  const epoch=watchEpoch;
  locate(true,false).then(pos=>{if(epoch===watchEpoch)applyFix(pos);}).catch(e=>handleWindowsError(e,epoch));
}
let fixSystems='',approximateGrant=false;
function rememberSource(pos){
  fixProvider=pos?.source||'系统定位';
  approximateGrant=pos?.approximate===true;
  fixSystems=Array.isArray(pos?.systems)?pos.systems.join(' / '):'';
}
function validFix(pos){
  const c=pos?.coords;
  return !hostProblem(pos)&&c&&[c.latitude,c.longitude,c.accuracy].every(Number.isFinite)&&
    Math.abs(c.latitude)<=90&&Math.abs(c.longitude)<=180&&c.accuracy>0&&
    (pos.timestamp==null||Math.abs(Date.now()-pos.timestamp)<=30000);
}
function coarseFix(pos){
  return pos ? pos.approximate===true||pos.source==='Windows IP'||pos.coords.accuracy>500 :
    approximateGrant||state.gpsMode==='ip'||fixProvider==='Windows IP'||gpsAccuracy>500;
}
function fixQuality(){
  if(state.gpsMode==='ip')return 'IP 区域估算';
  if(hostStatus)return '等待主机定位';
  if(!gpsAccuracy)return waitingForFix?(phoneHint||'已授权 · 等待新坐标'):'等待定位';
  return (coarseFix()?fixProvider+' · 大致位置':fixProvider)+' ±'+Math.round(gpsAccuracy)+' 米';
}
function applyFix(pos){
  if(!validFix(pos))return;
  logHostSource(pos);
  const stamp=pos.timestamp||Date.now();
  const {latitude:lat,longitude:lon,accuracy}=pos.coords;
  if(coarseFix(pos)&&!$('acceptCoarse').checked){
    if(hostStatus)hostWarning('coarse');
    else if(!shell.desktop&&waitingForFix){
      phoneCoarse=true;
      phoneHint='目前仅有大致位置，正在等待更精确的坐标';
      renderLocationStatus();
    }
    return;
  }
  if(state.gpsMode==='system'&&gpsAccuracy!=null){
    if(androidDevice()&&Math.abs(stamp-fixTimestamp)<5&&state.gpsLat===lat&&state.gpsLon===lon&&
        accuracy===gpsAccuracy&&pos.source===fixProvider&&(pos.systems||[]).join(' / ')===fixSystems&&
        !!pos.approximate===approximateGrant)return;
    // A less precise reading that agrees proves the device has not moved.
    if(!coarseFix(pos)&&!coarseFix()&&stamp>fixConfirmedAt&&
      haversineMeters(state.gpsLat,state.gpsLon,lat,lon)<=accuracy+gpsAccuracy)fixConfirmedAt=stamp;
    // A contemporaneous GNSS fix may arrive just behind the cellular fix.
    const upgrade=pos.systems?.includes('北斗')&&!fixSystems.includes('北斗')&&
      fixTimestamp-stamp<=6000&&accuracy<=Math.max(50,gpsAccuracy*2);
    if(stamp<fixTimestamp&&!upgrade&&!(coarseFix()&&!coarseFix(pos)))return;
    if(coarseFix(pos)&&!coarseFix())return;
    if(!coarseFix()&&stamp-fixTimestamp<60000&&accuracy>Math.max(50,gpsAccuracy*2))return;
  }
  if(state.gpsMode==='ip'){
    clearInterval(ipRefreshTimer);ipRefreshTimer=null;
    window.removeEventListener('online',refreshIpFallback);
    mapAutoFit=true;
  }
  phoneCoarse=false;phoneHint='';
  const firstAfterWait=waitingForFix;
  if(firstAfterWait)mapAutoFit=true;
  if(hostStatus){hostWarning('');mapAutoFit=true;}
  waitingForFix=false;
  rememberSource(pos);
  fixTimestamp=stamp;gpsUpdatedAt=dateTime();gpsAccuracy=accuracy;
  const same=mapOwnPosition&&state.gpsMode==='system'&&addressId(mapOwnPosition)===addressId({lat,lon});
  state.gpsLat=lat;state.gpsLon=lon;state.gpsMode='system';
  mapOwnPosition={lat,lon,region:same?mapOwnPosition.region:'行政区信息待解析',
    callsign:$('accountCallsign')?.value||'本机',source:'系统定位'};
  renderLocationStatus();
  if(firstAfterWait||currentPage==='permissions'){
    setPermissionRow('location','已授权',fixQuality());
    if(currentPage==='permissions')refreshAccess();
  }
  if(!lastGpsBroadcast||haversineMeters(lastGpsBroadcast.lat,lastGpsBroadcast.lon,lat,lon)>20){
    addSystem('本机 · '+localCoordinates());lastGpsBroadcast={lat,lon};
  }
}
function watchGps(){
  if(gpsWatchId!==null||winFixTimer!==null)return;
  const epoch=++watchEpoch;
  if(shell.os==='windows'||androidDevice()){
    let pending=false;
    const started=Date.now();
    const poll=async()=>{
      if(document.hidden||pending||epoch!==watchEpoch)return;
      pending=true;
      try{const pos=await locate(true,false);if(epoch===watchEpoch)applyFix(pos);}
      catch(e){
        handleWindowsError(e,epoch);
        if(epoch===watchEpoch&&androidDevice()&&e.code!==1){
          if(e.disabled){phoneHint='系统定位服务已关闭';phoneCoarse=false;}
          if(waitingForFix||fixTimestamp&&Date.now()-fixTimestamp>30000)renderLocationStatus();
        }
      }
      finally{pending=false;}
    };
    // Poll quickly while acquiring a first fix, then ease off. One outstanding read.
    const schedule=()=>{
      const fast=androidDevice()&&Date.now()-started<30000&&(waitingForFix||!gpsAccuracy||gpsAccuracy>50);
      winFixTimer=setTimeout(async()=>{
        try{await poll();}finally{if(epoch===watchEpoch)schedule();}
      },fast?450:androidDevice()?3000:10000);
    };
    schedule();
    return;
  }
  if(!navigator.geolocation)return;
  gpsWatchId=navigator.geolocation.watchPosition(pos=>{
    if(epoch===watchEpoch)applyFix(pos);
  },err=>{
    if(epoch!==watchEpoch||state.gpsMode==='ip')return;
    if(err.code===1)forceGpsExit('系统定位权限已被关闭');
    else $('mapFixQuality').textContent='上次定位 · '+fixQuality();
  },{enableHighAccuracy:true,maximumAge:0,timeout:20000});
}
async function refreshFix(){
  if(!state.gpsMode&&!waitingForFix){lockGate(true);return;}
  const epoch=watchEpoch;
  const old=fixTimestamp;
  try{
    const pos=await locate(true);
    if(epoch!==watchEpoch)return;
    applyFix(pos);
    if(fixTimestamp===old){toast('未取得更可靠的位置，已保留原定位','warn');return;}
    fitStationMap();toast(fixQuality());
  }catch(e){
    if(epoch!==watchEpoch)return;
    if(e.hostStatus){hostWarning(e.hostStatus);toast(fixQuality(),'warn');return;}
    if(e.code===1&&(state.gpsMode==='system'||waitingForFix))forceGpsExit('定位授权已撤销');
    else if(waitingForFix){renderLocationStatus();toast(phoneHint||'已授权，正在获取新坐标','warn');}
    else toast('暂时无法取得新的系统定位，已保留原位置','warn');
  }
}
function forceGpsExit(reason){setPermissionRow('location','已拒绝',reason);denyAccess(reason);}
function exitWithoutGps(){return quitApp();}
// Interactive dual-station map. Coordinates stay in memory; labels show administrative areas only.
const MAP_TILE_SIZE=256;
function mercatorProject(lat,lon,z){const size=MAP_TILE_SIZE*Math.pow(2,z);const clamped=Math.max(-85.05112878,Math.min(85.05112878,lat));const sin=Math.sin(clamped*Math.PI/180);return{x:(lon+180)/360*size,y:(0.5-Math.log((1+sin)/(1-sin))/(4*Math.PI))*size};}
function mapDistanceText(){if(!mapOwnPosition||!mapRemotePosition)return '等待双方位置';if(mapRemotePosition.broad)return '对方仅有省级位置';if(coarseFix())return '定位精度不足';const km=haversineMeters(mapOwnPosition.lat,mapOwnPosition.lon,mapRemotePosition.lat,mapRemotePosition.lon)/1000;return km<1?`${Math.round(km*1000)} 米`:`${km.toFixed(1)} 公里`;}
function updateStationDistance(){const text=mapDistanceText();['stationDistance','mapDistanceDetail'].forEach(id=>{if($(id))$(id).textContent=text;});}
// Keep one map instance, its listeners and its viewport across both pages.
function showStationMapPage(page){
  const slot=$(page==='location'?'locationMapSlot':'radioMapSlot');
  const card=$('consoleStationMapCard');
  if(card.parentElement!==slot){
    if(slot.moveBefore)slot.moveBefore(card,null);
    else{if(amapFrame)stopAmap();slot.append(card);}
    requestAnimationFrame(()=>amapPort?.postMessage({type:'resize'}));
  }
  if(page==='location')renderLocationStatus();
  else renderStationMap();
}
function syncStationLegend(){
  paintRoster();
  for(const [key,pos] of [['Own',mapOwnPosition],['Remote',mapRemotePosition]]){
    $('map'+key+'Call').textContent=pos?.callsign?' · '+pos.callsign:'';
    $('map'+key+'Region').textContent=pos?liveRegion(pos):(key==='Own'?(hostStatus?'等待主机定位':'等待定位'):remoteLabel||missingPlace(recentStations.get(displayedStation)));
  }
  $('stationMapLocateOwn').disabled=!mapOwnPosition;
  updateStationDistance();
}
function amapKeyValue(){if(isTdt())return "";return String(window.WAVEPILOT_MAP_CONFIG?.amapKey||'').trim();}
let amapFrame=null,amapPort=null,amapTimeout=0,amapFailure='',amapComplete=false,lastAmapView='';
let preservedView=null,amapDiagnostic='';
function amapPosition(p){if(p.xy)return p.xy;const [lat,lon]=wgs84ToGcj02(Number(p.lat),Number(p.lon));return [lon,lat];}
function stationName(kind,p){
  const label=kind==='own'?'本机':'对方',call=String(p.callsign||'').trim();
  return call&&call!==label?label+' · '+call:label;
}
function toStationPoint(p,kind){
  if(!p||!Number.isFinite(p.lat)||!Number.isFinite(p.lon))return null;
  const own=kind==='own',area=!own&&recentStations.get(p.stationKey)?.area;
  return {xy:amapPosition(p),key:p.stationKey,current:!own&&p.stationKey===speakerKey(),
          id:own?addressId(p):area?.id,resolve:own?state.gpsMode!=='ip'&&(!usableAddress(p.region)||addressAnchor?.refresh===true):area?.mode==='sdk',
          name:stationName(kind,p),area:liveRegion(p)};
}
function sdkView(){
  const own=toStationPoint(mapOwnPosition,'own'),remote=toStationPoint(mapRemotePosition,'remote');
  return {own,remote,places:sdkPlaces(),stations:remotePoints().map(p=>toStationPoint(p,'remote')),satellite:hasSatellite()&&satelliteOn,fontScale:state.fontScale,dark:activeTheme()==='dark',fit:mapAutoFit,zoom:stationMapState.zoom,
    center:(!mapAutoFit&&preservedView)||own?.xy||remote?.xy||[stationMapState.centerLon,stationMapState.centerLat]};
}
// A single unpaired AMAP_KEY is a Web Service key. Preserve JS-only
// installations when the service explicitly reports a platform mismatch.
let preferredSatelliteCompat=true,satelliteCompat=true,satelliteRetried=false,satellitePreview=null,roadWarning=false;
let legacyJs=false,restTicket=0,restTimer=0,restView='',restRegion='',restUrl='';
function standardMapKey(){
  if(isTdt())return '';
  return window.WAVEPILOT_MAP_CONFIG?.amapServiceKey||amapKeyValue();
}
function usesWebService(){
  const cfg=window.WAVEPILOT_MAP_CONFIG||{};
  return Boolean(!isTdt()&&!satelliteOn&&!legacyJs&&standardMapKey()&&(cfg.amapServiceKey||(!cfg.amapSecurityCode&&!cfg.amapJs)));
}
let drawnView=null,dragFrame=0;
let zoomFrame=0,visualCamera=null;
function camera(){
  return {lat:stationMapState.centerLat,lon:stationMapState.centerLon,zoom:stationMapState.zoom};
}
function cameraDelta(from,to){
  const a=mercatorProject(from.lat,from.lon,to.zoom),b=mercatorProject(to.lat,to.lon,to.zoom);
  const world=MAP_TILE_SIZE*2**to.zoom,x=a.x-b.x;
  return {x:x-Math.round(x/world)*world,y:a.y-b.y,k:2**(to.zoom-from.zoom)};
}
function previewMap(view){
  const el=$('stationMapSdk').querySelector('.rest-map');
  if(!drawnView||!el)return;
  const {sx,sy}=staticSize(),{x,y,k}=cameraDelta(drawnView,view);
  el.style.transform='translate3d('+x*sx+'px,'+y*sy+'px,0) scale('+k+')';
}
function stopZoom(){
  cancelAnimationFrame(zoomFrame);zoomFrame=0;visualCamera=null;
}
function animateCamera(from){
  stopZoom();
  clearTimeout(restTimer);restTicket++;restView='';
  const to=camera(),delta=cameraDelta(from,to),start=performance.now();
  const dest=mercatorProject(to.lat,to.lon,to.zoom),world=MAP_TILE_SIZE*2**to.zoom;
  const frame=now=>{
    const t=Math.min(1,Math.max(0,(now-start)/220));
    if(t>=1){stopZoom();renderStationMap();return;}
    const ease=1-(1-t)**3,zoom=from.zoom+(to.zoom-from.zoom)*ease;
    // Interpolate in projected coordinates, keeping the point under the cursor fixed.
    const share=from.zoom===to.zoom?ease:(1-2**(from.zoom-zoom))/(1-2**(from.zoom-to.zoom));
    const x=dest.x+delta.x*(1-share),y=dest.y+delta.y*(1-share);
    visualCamera={zoom,lon:(x/world*360+720)%360-180,
      lat:180/Math.PI*Math.atan(Math.sinh(Math.PI*(1-2*y/world)))};
    if(isTdt())previewTiles(visualCamera);
    else if(usesWebService())previewMap(visualCamera);
    renderStationMarkers(visualCamera);
    zoomFrame=requestAnimationFrame(frame);
  };
  visualCamera=from;zoomFrame=requestAnimationFrame(frame);
}
function clearStaticImage(){
  drawnView=null;$('stationMapSdk').style.backgroundImage='';
  if(restUrl){URL.revokeObjectURL(restUrl);restUrl='';}
  $('stationMapSdk').replaceChildren();
}
function resetStatic(){
  clearTimeout(restTimer);restTicket++;regionTicket++;restView='';restRegion='';
  clearStaticImage();
}
function staticSize(){
  const map=$('stationMap'),w=map.clientWidth,h=map.clientHeight;
  const scale=Math.max(1,w/1024,h/1024);
  const width=Math.max(1,Math.round(w/scale)),height=Math.max(1,Math.round(h/scale));
  return {width,height,sx:w/width,sy:h/height};
}
function projectStation(p,z){
  if(!usesWebService())return mercatorProject(p.lat,p.lon,z);
  const [lon,lat]=amapPosition(p);
  return mercatorProject(lat,lon,z);
}
function switchToJs(){
  if(isTdt()||legacyJs)return;
  legacyJs=true;
  for(const rec of recentStations.values()){
    if(rec.area)refreshStationArea(rec);
    else if(!rec.point){rec.lookup='';showRegistered(rec.person);}
  }
  resetStatic();amapComplete=false;mapAutoFit=true;
  renderStationMap();
}
function renderStaticMap(){
  const sdk=$('stationMapSdk');
  sdk.style.display='block';
  $('stationMapMarkers').style.display='';$('stationMapOverlay').style.display='';
  renderStationMarkers();
  const own=toStationPoint(mapOwnPosition,'own');
  if(own?.resolve&&restRegion!==own.id){
    restRegion=own.id;
    serviceRegion(own.id,standardMapKey());
  }
  if(!own&&!remotePoints().length){mapNotice('等待定位');return;}
  const {width,height}=staticSize();
  const view={lon:+stationMapState.centerLon.toFixed(6),lat:+stationMapState.centerLat.toFixed(6),
    width,height,zoom:stationMapState.zoom};
  const fingerprint=JSON.stringify(view);
  if(restView===fingerprint)return;
  restView=fingerprint;amapComplete=false;
  const ticket=++restTicket;
  clearTimeout(restTimer);
  previewMap(view);
  if(!restUrl)mapNotice('正在加载高德地图…');
  if(stationMapState.dragging){restView='';return;}
  restTimer=setTimeout(async()=>{
    let url='';
    try{
      const request=()=>bounded(invoke('amap_static',{key:standardMapKey(),...view}),10500);
      let bytes;
      try{bytes=await request();}
      catch(e){
        if(ticket!==restTicket)return;
        if(!['service','timeout','network','HTTP 502','HTTP 503','HTTP 504'].includes(mapReason(e)))throw e;
        await new Promise(resolve=>setTimeout(resolve,350));
        if(ticket!==restTicket)return;
        bytes=await request();
      }
      if(ticket!==restTicket)return;
      const buffer=rasterBytes(bytes);
      const image=new Image();
      image.className='rest-map';image.alt='高德地图';image.draggable=false;
      url=URL.createObjectURL(new Blob([buffer],{type:rasterType(buffer)}));
      await loadRaster(image,url);
      if(ticket!==restTicket)return;
      if(restUrl)URL.revokeObjectURL(restUrl);drawnView=view;sdk.style.backgroundImage='';sdk.replaceChildren(image);restUrl=url;url='';
      amapComplete=true;
      mapNotice('');
    }catch(err){
      if(ticket!==restTicket)return;
      const problem=mapReason(err);
      const reason={restKey:'AMAP_KEY 无效',origin:'来源受限',quota:'配额已用尽或请求过快',
        code:'签名校验失败',scope:'未开通静态地图权限',timeout:'请求超时',decode:'图片解码失败',restType:'Web 服务 Key 类型不匹配',
        network:'网络连接失败',tile:'未返回图像'}[problem]||(/^HTTP \d{3}$/.test(problem)?problem:'静态地图请求失败');
      if(!legacyJs&&(problem==='restType'||window.WAVEPILOT_MAP_CONFIG?.amapJs||window.WAVEPILOT_MAP_CONFIG?.amapSecurityCode)){
        addSystem('高德标准图 · '+reason+'，正在使用高德 JS 地图','WARN');switchToJs();return;
      }
      mapNotice('高德 · '+reason+'，请重新加载',true);
      addSystem('高德 · '+reason,'WARN');
    }finally{if(url)URL.revokeObjectURL(url);}
  },115);
}
function stopAmap(){
  resetStatic();
  clearTimeout(amapTimeout);amapPort?.close();amapPort=null;
  amapFrame?.remove();amapFrame=null;
  amapComplete=false;lastAmapView='';amapDiagnostic='';
  $('stationMapSdk').style.display='none';
}
function mapNotice(text,error=false){
  $('stationMapStatus').hidden=!text;$('stationMapStatus').textContent=text;
  $('stationMapStatus').classList.toggle('map-failure',error);
}
function failAmap(reason){
  if(satelliteOn&&!satelliteRetried&&['timeout','init','script','draw','policy'].includes(reason)){
    satelliteRetried=true;satelliteCompat=!satelliteCompat;stopAmap();
    addSystem('高德卫星底图 · '+(reason==='policy'?'资源受限':reason==='timeout'?'超时':'初始化失败')+'，切换至高德卫星图层 '+(satelliteCompat?'1.4.15':'2.0'),'WARN');
    renderAmapStationMap();return;
  }
  const message={
    policy:'高德地图资源被 WebView 安全策略拦截。',
    key:'未配置高德 Key，请在 Actions 设置 AMAP_KEY 后重新编译。',
    platform:'高德 Key 类型不匹配，请改用 Web 端 JS API Key。',
    auth:'高德 Key 无效或平台不匹配，请使用 Web 端（JS API）的 AMAP_KEY。',
    code:'高德安全校验失败，请核对与 Key 配套的 AMAP_SECURITY_CODE。',
    origin:'高德拒绝当前来源，请在高德控制台检查域名或 IP 限制。',
    quota:'高德服务额度或频率已达上限，请稍后重试。',
    script:'高德脚本加载失败，请检查网络后重新加载。',
    init:'高德地图初始化失败，请检查 Web 端 Key、配套安全密钥和域名限制。',
    draw:'高德图层绘制失败，请重新加载。',
    timeout:'高德底图加载超时，请检查网络、Web 端 Key、配套安全密钥和域名限制。'
  }[reason]||'高德地图加载失败，请重新加载。';
  if(satelliteOn){
    satelliteOn=false;satellitePreview=null;satelliteCompat=false;legacyJs=false;paintMapOptions();stopAmap();
    addSystem(message+' 正在重新加载高德标准地图','WARN');
    toast('卫星影像加载失败，已返回高德标准图','warn');
    fitStationMap();return;
  }
  stopAmap();amapFailure=message;
  addSystem(message,'WARN');
  showMapError();
}
function showMapError(){
  if(mapOwnPosition?.region==='行政区信息待解析'){
    mapOwnPosition.region='已定位 · '+amapFailure.split('，')[0].replace(/。$/,'');
    $('locationRegion').textContent=$('ownGpsDisplay').textContent=mapOwnPosition.region;
    syncStationLegend();
  }
  $('stationMapMarkers').style.display='';$('stationMapOverlay').style.display='';
  renderStationMarkers();
  mapNotice(amapFailure,true);
}
let regionTicket=0;
async function serviceRegion(id,key){
  if(isTdt())return;
  const ticket=++regionTicket;
  const [lon,lat]=amapPosition(mapOwnPosition);
  let response;
  try{response={type:'region',parts:await invoke('amap_region',{key,lon,lat})};}
  catch(e){response={type:'geocode-failed',reason:String(e)};}
  if(isTdt()||ticket!==regionTicket)return;
  // Geocoding cannot decide whether a different endpoint can draw the map.
  mapMessage({...response,id,service:true});
}
function mapMessage(data){
  // The map frame has the keyboard after a click on it.
  if(data.type==='key'){if(['Escape','F11'].includes(data.key))window.fullKey?.(data.key);return;}
  if(data.type==='station-place'){
    const aux=pastLookups.get(data.id);
    if(!isTdt()&&aux?.point.address){aux.finish(data.xy);return;}
    if(!isTdt())for(const rec of recentStations.values()){
      const req=rec.placeRequest;
      if(req&&req.id===data.id){req.finish(data.xy);break;}
    }
    return;
  }
  if(data.type==='diagnostic'){
    if(['auth','code','origin','quota'].includes(data.reason))amapDiagnostic=data.reason;
    if(data.reason==='policy'&&!amapDiagnostic&&['img-src','connect-src','script-src','worker-src','script-src-elem'].includes(data.directive)){
      amapDiagnostic='policy';
      addSystem('高德资源加载受限 · '+data.directive+' · '+(['amap','autonavi','blob','data'].includes(data.category)?data.category:'其他来源'),'WARN');
    }
  }
  if(data.type==='failed'){failAmap(data.reason);return;}
  if(data.type==='road-error'&&!roadWarning){
    roadWarning=true;addSystem('高德卫星图已显示，路网叠加失败','WARN');
  }
  if(data.type==='sdk'&&!amapComplete)mapNotice(satelliteOn?(satelliteRetried?'正在重试高德卫星影像…':'正在加载高德卫星影像…'):'正在加载高德底图…');
  if(data.type==='complete'){
    clearTimeout(amapTimeout);amapComplete=true;
    if(satelliteOn)preferredSatelliteCompat=satelliteCompat;
    satellitePreview?.remove();satellitePreview=null;
    if(amapFrame)amapFrame.style.pointerEvents='';
    mapNotice('');
  }
  if(data.type==='moved')mapAutoFit=false;
  if(data.type==='view'&&Array.isArray(data.center)&&data.center.length===2&&data.center.every(Number.isFinite)&&Number.isFinite(data.zoom)){
    preservedView=data.center;
    if(!mapAutoFit)stationMapState.zoom=Math.min(18,Math.max(2,Math.round(data.zoom)));
  }
  if(data.type==='region'||data.type==='geocode-failed'){
    if(data.stationKey!=null){
      const pending=pastLookups.get(data.id);
      if(pending&&pending.point.key===data.stationKey){pending.finish(data.parts);return;}
      const rec=recentStations.get(data.stationKey);
      if(!isTdt()&&rec?.area?.mode==='sdk'&&rec.area.id===data.id)stationAreaResult(rec,rec.area,data.parts);
      return;
    }
    const region=partsRegion(data.parts);
    if(!mapOwnPosition||state.gpsMode!=='system'||addressId(mapOwnPosition)!==data.id)return;
    // A duplicate SDK timeout can arrive after the service has already
    // resolved this anchor. Only a requested refresh needs another lookup.
    if(!region&&!addressAnchor.refresh&&usableAddress(mapOwnPosition.region))return;
    addressAnchor.refresh=false;
    const key=window.WAVEPILOT_MAP_CONFIG?.amapServiceKey;
    if(!region&&!data.service&&key&&nativeApp&&state.gpsMode==='system'&&['auth','platform','code','service','timeout','plugin','empty','origin',undefined].includes(data.reason)){
      serviceRegion(data.id,key);return;
    }
    if(!region&&usableAddress(mapOwnPosition.region))return;
    regionTicket++;
    const failure={
      restKey:'高德 Web 服务 Key 无效',restType:'高德 Key 的服务平台不匹配',scope:'请开通高德逆地理编码权限',
      platform:'高德平台不匹配，请为 AMAP_KEY 使用 Web 端 JS API Key',
      auth:'高德 Key 无效，请核对 AMAP_KEY',code:'高德安全校验失败',origin:'高德来源受限',
      quota:'高德服务额度或频率超限',empty:'高德未返回该位置的行政区',
      timeout:'高德行政区查询超时',plugin:'高德地址插件加载失败'
    }[data.reason]||'高德地址查询失败';
    const area=region||'已定位 · '+failure;
    if(!region&&!['auth','platform','code','quota','origin','restKey','restType','scope'].includes(data.reason))scheduleAddressRetry(data.id);
    if(!region&&mapOwnPosition.region!==area)addSystem(failure+'，可在地图中点击重新加载。','WARN');
    if(region)geography.remember(mapOwnPosition,region);
    if(mapOwnPosition.region!==area){
      mapOwnPosition.region=area;
      renderLocationStatus();
    }
  }
}
function renderAmapStationMap(){
  if(isTdt())return;
  if(amapFailure){showMapError();return;}
  if(usesWebService()){renderStaticMap();return;}
  if(!amapKeyValue()){failAmap('key');return;}
  const sdk=$('stationMapSdk');
  const view=sdkView(),fingerprint=JSON.stringify(view);
  if(amapFrame){
    if(fingerprint!==lastAmapView&&amapPort){
      lastAmapView=fingerprint;amapPort.postMessage({type:'update',view});
    }
    return;
  }
  $('stationMapMarkers').style.display='none';$('stationMapOverlay').style.display='none';
  sdk.style.display='block';
  mapNotice('正在连接高德地图…');
  const frame=amapFrame=document.createElement('iframe');
  frame.title='高德地图';
  // ArkWeb serves both documents locally. Keep the SDK isolated from the radio bridge.
  const localFrame=shell.os==='harmony';
  frame.setAttribute('sandbox',localFrame?'allow-scripts':'allow-scripts allow-same-origin');
  const proto=location.protocol;
  const base=proto==='tauri:'?'wpmap://localhost':(proto==='https:'?'https':'http')+'://wpmap.localhost';
  frame.src=localFrame?'amap.html':base+'/map';
  frame.onload=()=>{
    if(amapFrame!==frame||amapPort)return;
    const channel=new MessageChannel();
    amapPort=channel.port1;
    amapPort.onmessage=({data})=>{if(amapFrame===frame&&data)mapMessage(data);};
    const view=sdkView();lastAmapView=JSON.stringify(view);
    // WKWebView's custom URL scheme uses an opaque origin.
    frame.contentWindow.postMessage({type:'wp-map',view,compat:satelliteCompat,key:amapKeyValue(),
      code:String(window.WAVEPILOT_MAP_CONFIG?.amapSecurityCode||'').trim()},
      localFrame||base.startsWith('wpmap:')?'*':base,[channel.port2]);
  };
  frame.onerror=()=>{if(amapFrame===frame)failAmap('script');};
  amapTimeout=setTimeout(()=>{if(amapFrame===frame&&!amapComplete)failAmap(amapDiagnostic||'timeout');},satelliteOn?(satelliteRetried?18000:12000):12000);
  if(satelliteOn&&satellitePreview){
    // Under the old picture, not transparent: a WebView may stop drawing a page
    // that it takes for invisible, and that page would never be complete.
    frame.style.cssText='position:absolute;inset:0;pointer-events:none';
    satellitePreview.style.cssText+=';position:absolute;inset:0;z-index:1;pointer-events:none';
    sdk.replaceChildren(frame,satellitePreview);
  }else sdk.replaceChildren(frame);
}
// During an AMap outage, keep the position markers and distance on a blank surface.
function renderStationMarkers(view=camera()){
  const map=$('stationMap'),markers=$('stationMapMarkers'),overlay=$('stationMapOverlay');
  const w=map.clientWidth,h=map.clientHeight;
  if(w<30||h<30)return;
  const z=view.zoom,center=mercatorProject(view.lat,view.lon,z);
  const {sx,sy}=usesWebService()?staticSize():{sx:1,sy:1};
  const pts=[];
  let count=0;
  for(const [kind,p] of [['own',mapOwnPosition],...remotePoints().map(p=>['remote',p])]){
    if(!p||!Number.isFinite(p.lat)||!Number.isFinite(p.lon))continue;
    const q=projectStation(p,z),world=MAP_TILE_SIZE*2**z;
    const x=w/2+(q.x-center.x-Math.round((q.x-center.x)/world)*world)*sx,y=h/2+(q.y-center.y)*sy;
    pts.push({kind,x,y,selected:p===mapRemotePosition});
    let el=markers.children[count++];
    if(!el){
      el=document.createElement('div');
      el.append(document.createElement('b'),document.createElement('small'));
      markers.append(el);
    }
    el.className=`station-map-marker ${kind}`;
    if(kind==='remote')el.classList.add(p.stationKey===speakerKey()?'speaking':p===mapRemotePosition?'selected':'recent');
    el.style.left=`${x}px`;el.style.top=`${y}px`;
    const name=stationName(kind,p),area=liveRegion(p);
    if(el.firstChild.textContent!==name)el.firstChild.textContent=name;
    if(el.lastChild.textContent!==area)el.lastChild.textContent=area;
  }
  while(markers.childElementCount>count)markers.lastElementChild.remove();
  overlay.setAttribute('viewBox',`0 0 ${w} ${h}`);
  overlay.setAttribute('width',w);overlay.setAttribute('height',h);
  const line=$('stationMapLink');
  if(line){
    const a=pts.find(p=>p.kind==='own'),peers=a?pts.filter(p=>p.kind==='remote'):[];
    while(overlay.childElementCount>Math.max(1,peers.length))overlay.lastElementChild.remove();
    line.style.display=peers.length?'':'none';
    peers.forEach((b,i)=>{
      let edge=overlay.children[i];
      if(!edge){edge=line.cloneNode(false);edge.removeAttribute('id');overlay.append(edge);}
      edge.setAttribute('x1',a.x);edge.setAttribute('y1',a.y);
      edge.setAttribute('x2',b.x);edge.setAttribute('y2',b.y);
    });
  }
  updateStationDistance();
}

function adjustStationViewport(width,height){
  const points=[mapOwnPosition,...remotePoints()].filter(Boolean).map(p=>projectStation(p,0));
  if(!points.length)return;
  if(usesWebService())({width,height}=staticSize());
  const xs=points.map(p=>p.x-Math.round((p.x-points[0].x)/MAP_TILE_SIZE)*MAP_TILE_SIZE);
  const ys=points.map(p=>p.y),left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
  stationMapState.centerLon=((left+right)/2/MAP_TILE_SIZE*360+720)%360-180;
  const midY=(top+bottom)/2/MAP_TILE_SIZE;
  stationMapState.centerLat=180/Math.PI*Math.atan(Math.sinh(Math.PI*(1-2*midY)));
  const dx=right-left,dy=bottom-top;
  const scale=Math.min(Math.max(72,width-190)/(dx||1e-8),Math.max(80,height-170)/(dy||1e-8));
  stationMapState.zoom=points.length===1?11:Math.max(2,Math.min(15,Math.floor(Math.log2(scale))));
}
function renderStationMap(){
  syncStationLegend();
  if($('gpsGate').classList.contains('visible'))return;
  const map=$('stationMap'),w=map.clientWidth,h=map.clientHeight;
  if(w<30||h<30){
    if(!isTdt()&&amapKeyValue()&&!usesWebService()&&$('gridView').getAttribute('aria-pressed')!=='true'&&
      (pastLookups.size||[...recentStations.values()].some(r=>r.placeRequest||r.area?.mode==='sdk')||addressAnchor?.refresh))
      renderAmapStationMap();
    return;
  }
  if(zoomFrame&&!mapAutoFit){renderStationMarkers(visualCamera);return;}
  if(mapAutoFit){stopZoom();adjustStationViewport(w,h);}
  stationMapState.zoom=Math.max(2,Math.min(usesWebService()?17:18,stationMapState.zoom));
  const grid=$('gridView').getAttribute('aria-pressed')==='true';
  map.classList.toggle('grid-only',grid);
  map.setAttribute('aria-label',grid?'双方相对位置示意图':(isTdt()?'天地图':'高德地图')+'上的本机与对方电台位置');
  if(grid){
    if(shell.os==='harmony'&&mapOwnPosition&&state.gpsMode==='system'&&!usableAddress(mapOwnPosition.region)){
      const {lat,lon}=mapOwnPosition,id=addressId(mapOwnPosition);
      if(!addressAnchor.resolving){
        addressAnchor.resolving=true;
        invoke('host_region',{lat,lon}).then(parts=>{
          if(!parts?.some(Boolean))throw Error('empty');
          mapMessage({type:'region',parts,id,service:true});
        }).catch(()=>{
          if(mapOwnPosition&&addressAnchor?.id===id&&!usableAddress(mapOwnPosition.region)){
            mapOwnPosition.region='已定位 · 系统地址不可用';
            scheduleAddressRetry(id);renderLocationStatus();
          }
        });
      }
    }
    $('stationMapMarkers').style.display='';$('stationMapOverlay').style.display='';
    renderStationMarkers();mapNotice('');return;
  }
  if(isTdt())renderTdt();else renderAmapStationMap();
}
function resetMap(){
  stopZoom();
  satelliteCompat=preferredSatelliteCompat;satelliteRetried=false;satellitePreview=null;roadWarning=false;
  resetTdt();stopAmap();amapFailure='';
  $('stationMapStatus').classList.remove('map-failure');
}
function fitStationMap(){
  stopZoom();
  mapAutoFit=true;preservedView=null;lastAmapView='';renderStationMap();
}
function initStationMap(){
  const map=$('stationMap');if(!map||map.dataset.bound)return;map.dataset.bound='1';
  const reload=(manual=false)=>{
    legacyJs=false;resetMap();
    if(manual)stationRegions.clear();
    refreshHostRegion();
    // Reconnection retries failed lookups immediately, without discarding good data.
    for(const [key,item] of placeCache)if(manual||item.failed)placeCache.delete(key);
    for(const [key,item] of callerCache)if(item.failed||manual&&!item.pending)callerCache.delete(key);
    geography.refresh();
    for(const rec of recentStations.values()){
      if(rec.area)refreshStationArea(rec);
      else refreshRegistered(rec,manual);
    }
    if(mapOwnPosition?.region?.startsWith('已定位 · ')){
      mapOwnPosition.region='行政区信息待解析';
      renderLocationStatus();
    }
    renderStationMap();
  };
  window.addEventListener('online',()=>reload());
  initMapOptions();
  const grid=$('gridView');
  function selectView(on){
    grid.setAttribute('aria-pressed',String(on));paintMapOptions();
    resetMap();fitStationMap();
  }
  grid.onclick=()=>{
    const on=grid.getAttribute('aria-pressed')!=='true';
    storage.setItem('wp-grid-only',on?'1':'0');selectView(on);
  };
  if(storage.getItem('wp-grid-only')==='1')selectView(true);
  $('reloadStationMap').onclick=()=>{tdtHolds.clear();preferredTiles='';reload(true);};
  map.addEventListener('pointerdown',e=>{
    if(amapFrame||e.target.closest('button'))return;
    stopZoom();mapAutoFit=false;stationMapState.dragging=true;
    stationMapState.pointerX=e.clientX;stationMapState.pointerY=e.clientY;
    const c=mercatorProject(stationMapState.centerLat,stationMapState.centerLon,stationMapState.zoom);
    stationMapState.centerWorldX=c.x;stationMapState.centerWorldY=c.y;
    map.setPointerCapture(e.pointerId);map.classList.add('dragging');
  });
  map.addEventListener('pointermove',e=>{
    if(!stationMapState.dragging)return;
    const {sx,sy}=usesWebService()?staticSize():{sx:1,sy:1};
    const dx=(e.clientX-stationMapState.pointerX)/sx,dy=(e.clientY-stationMapState.pointerY)/sy;
    const size=MAP_TILE_SIZE*2**stationMapState.zoom;
    const x=((stationMapState.centerWorldX-dx)%size+size)%size;
    const y=Math.max(0,Math.min(size,stationMapState.centerWorldY-dy));
    stationMapState.centerLon=x/size*360-180;
    stationMapState.centerLat=180/Math.PI*Math.atan(Math.sinh(Math.PI-2*Math.PI*y/size));
    preservedView=null;
    if(!dragFrame)dragFrame=requestAnimationFrame(()=>{dragFrame=0;renderStationMap()});
  });
  const stop=()=>{if(!stationMapState.dragging)return;stationMapState.dragging=false;map.classList.remove('dragging');renderStationMap();};
  map.addEventListener('lostpointercapture',stop);
  map.addEventListener('pointerup',stop);map.addEventListener('pointercancel',stop);
  const zoom=(delta,pointer)=>{
    const old=stationMapState.zoom,from=visualCamera||camera();
    mapAutoFit=false;
    stationMapState.zoom=Math.max(2,Math.min(usesWebService()?17:18,stationMapState.zoom+delta));
    if(old===stationMapState.zoom)return;
    if(pointer&&!amapPort){
      const r=map.getBoundingClientRect(),{sx,sy}=usesWebService()?staticSize():{sx:1,sy:1},diff=1-2**(old-stationMapState.zoom);
      const c=mercatorProject(stationMapState.centerLat,stationMapState.centerLon,old),world=MAP_TILE_SIZE*2**old;
      const x=c.x+(pointer.clientX-r.left-r.width/2)/sx*diff,y=c.y+(pointer.clientY-r.top-r.height/2)/sy*diff;
      stationMapState.centerLon=((x/world*360+360)%360)-180;
      stationMapState.centerLat=180/Math.PI*Math.atan(Math.sinh(Math.PI*(1-2*Math.max(0,Math.min(1,y/world)))));
    }
    if(amapPort)amapPort.postMessage({type:'zoom',delta});else animateCamera(from);
  };
  let wheel=0,lastWheel=0;
  map.addEventListener('wheel',e=>{
    if(amapFrame)return;
    e.preventDefault();
    const now=performance.now();
    if(now-lastWheel>140||wheel*e.deltaY<0)wheel=0;
    lastWheel=now;wheel+=e.deltaY*(e.deltaMode?48:1);
    if(Math.abs(wheel)>=45){zoom(wheel<0?1:-1,e);wheel=0;}
  },{passive:false});
  $('stationMapZoomIn').onclick=()=>zoom(1);
  $('stationMapZoomOut').onclick=()=>zoom(-1);
  $('stationMapLocateOwn').onclick=()=>{
    if(!mapOwnPosition)return;
    stopZoom();mapAutoFit=false;stationMapState.centerLat=mapOwnPosition.lat;
    stationMapState.centerLon=mapOwnPosition.lon;stationMapState.zoom=12;
    preservedView=isTdt()?[mapOwnPosition.lon,mapOwnPosition.lat]:amapPosition(mapOwnPosition);
    if(usesWebService())[stationMapState.centerLon,stationMapState.centerLat]=preservedView;
    if(amapPort)amapPort.postMessage({type:'locate',xy:preservedView});else renderStationMap();
  };
  $('mapFitBoth').onclick=fitStationMap;
  const resize=()=>{if(map.clientWidth&&map.clientHeight){amapPort?.postMessage({type:'resize'});renderStationMap();}};
  if(window.ResizeObserver)new ResizeObserver(resize).observe(map);
  else window.addEventListener('resize',resize);
  fitStationMap();
}
function wgs84ToGcj02(lat,lon){const a=6378245.0,ee=0.00669342162296594323;if(lon<72.004||lon>137.8347||lat<0.8293||lat>55.8271)return [lat,lon];const transformLat=(x,y)=>-100+2*x+3*y+.2*y*y+.1*x*y+.2*Math.sqrt(Math.abs(x))+(20*Math.sin(6*x*Math.PI)+20*Math.sin(2*x*Math.PI))*2/3+(20*Math.sin(y*Math.PI)+40*Math.sin(y/3*Math.PI))*2/3+(160*Math.sin(y/12*Math.PI)+320*Math.sin(y*Math.PI/30))*2/3;const transformLon=(x,y)=>300+x+2*y+.1*x*x+.1*x*y+.1*Math.sqrt(Math.abs(x))+(20*Math.sin(6*x*Math.PI)+20*Math.sin(2*x*Math.PI))*2/3+(20*Math.sin(x*Math.PI)+40*Math.sin(x/3*Math.PI))*2/3+(150*Math.sin(x/12*Math.PI)+300*Math.sin(x/30*Math.PI))*2/3;let dLat=transformLat(lon-105,lat-35),dLon=transformLon(lon-105,lat-35),rad=lat/180*Math.PI,magic=Math.sin(rad);magic=1-ee*magic*magic;const sqrt=Math.sqrt(magic);dLat=dLat*180/((a*(1-ee))/(magic*sqrt)*Math.PI);dLon=dLon*180/(a/sqrt*Math.cos(rad)*Math.PI);return [lat+dLat,lon+dLon];}
function openMapForCoordinates(lat,lon,label='位置'){
  if(isTdt()){
    navigate('location');mapAutoFit=false;
    stationMapState.centerLon=Number(lon);stationMapState.centerLat=Number(lat);
    stationMapState.zoom=13;renderStationMap();return;
  }
  let url;const [gLat,gLon]=wgs84ToGcj02(lat,lon);url=`https://uri.amap.com/marker?position=${encodeURIComponent(gLon+','+gLat)}&name=${encodeURIComponent(label)}`;if(window.__TAURI__?.opener?.openUrl){window.__TAURI__.opener.openUrl(url).catch(e=>addError(`打开地图失败：${String(e)}`));}else window.open(url,'_blank','noopener,noreferrer');}
function renderLocationStatusSummary(){renderLocationStatus();}
function updateConnectionUI(){
  reception.present();
  syncTray();
  const lang=getLang();
  const status=connecting?(lang==='en'?'Connecting':lang==='zh-TW'?'連線中':'连接中'):
    connected?(lang==='en'?'Connected':lang==='zh-TW'?'已連線':'已连接'):
    (lang==='en'?'Offline':lang==='zh-TW'?'未連線':'未连接');
  $('connectionPill').classList.toggle('connected',connected);
  $('connectionText').textContent=status;
  $('networkStatus').textContent=status;
  $('connectButton').classList.toggle('disconnect',connected);
  $('sessionState').querySelector('i').style.background=connected?'var(--mint)':'';
  $('voiceLed').classList.toggle('active',connected);
  window.modemGateway?.paint();
  $('pttButton').classList.toggle('active',transmitting);
  $('pttButton').setAttribute('aria-pressed',String(transmitting));
  $('pttRing').classList.toggle('transmitting',transmitting);
  $('barMode').textContent=$('modeSelect').value+' · '+status;
  $('connectLabel').textContent=pendingRecovery?(lang==='en'?'Cancel retry':lang==='zh-TW'?'取消重連':'取消重连'):connecting?'取消连接':connected?tr('disconnect'):tr('connect');
  for(const id of ['modeSelect','radioHost','slotSelect','ccSelect','moduleSelect','accountEssid','accountTgid','tgidInput','privateCall','credentialNetworkSelect','nxdnTarget','p25Target','iaxNode','iaxUser'])$(id).disabled=connected||connecting;
  $('identityLookupQuery').disabled=connecting||connected;
  $('lookupRadioIdentity').disabled=connecting||connected||radioIdentityLookupBusy;
  $('txReady').textContent=connected?'监听中':'待机';
  $('latencyText').textContent='PING —';$('signalStrength').textContent='— dBm';$('vocoderStatus').textContent='未启动';
  $('voiceStateText').textContent=connected?'协议监听 · 无音频解码':'等待连接';
  $('sessionStateLabel').textContent=connecting?'登录中':connected?'已连接 · 监听数据':'待机';
  paintDmr();
}

// The wall clock keeps counting while a phone suspends JavaScript timers.
// Cache closed sessions at render time. Ticks only repaint the active values.
let closedQsoSeconds=0;
function liveSeconds(item,at=Date.now()){
  return Math.max(0,Math.floor((at-item.startAtMs)/1000))||0;
}
function qsoTime(item){
  const current=item.status==='completed'?null:item.id===activeQsoSession?.id?activeQsoSession:
    item.id===activeQsoSegment?.id?activeQsoSegment:null;
  return current?formatDuration(liveSeconds(current)):item.duration||'00:00:00';
}
function bindQsoTime(node,item){
  node.textContent=qsoTime(item);
  if(item.status==='active'&&(item.id===activeQsoSession?.id||item.id===activeQsoSegment?.id))node.dataset.runningId=item.id;
}
function paintQsoTimes(){
  const at=Date.now();
  const current=activeQsoSession?liveSeconds(activeQsoSession,at):0;
  if(activeQsoSession?.status==='active')activeQsoSession.duration=formatDuration(current);
  if(activeQsoSegment?.status==='active')activeQsoSegment.duration=formatDuration(liveSeconds(activeQsoSegment,at));
  $('qsoDuration').textContent=formatDuration(closedQsoSeconds+current);
  for(const node of document.querySelectorAll('[data-running-id]')){
    const id=node.dataset.runningId;
    if(id===activeQsoSession?.id)node.textContent=formatDuration(current);
    else if(id===activeQsoSegment?.id)node.textContent=formatDuration(liveSeconds(activeQsoSegment,at));
    else delete node.dataset.runningId;
  }
}
function formatDuration(sec){const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;return [h,m,s].map(n=>String(n).padStart(2,'0')).join(':');}function parseDuration(str){const a=str.split(':').map(Number);return a[0]*3600+a[1]*60+a[2];}

function stopTransmit(reason='toggle'){
  endCapture();
  const mine=seenDmr.get(String(state.dmrid));if(mine)mine.state='ended';
  if(!transmitting)return;
  closeQsoSegment(reason==='disconnect'?'disconnect':'tx-end');
  transmitting=false;
  $('pttRing').classList.remove('transmitting');
  updateConnectionUI();
  if(reason==='disconnect')addSystem('连接断开，TX 已强制停止','WARN');
  else addSystem('再次点击发射按钮：结束本机 TX');
  addServerLog('TX 结束');
}


let lastHeardSnapshot=[];
function renderTgActivityUnavailable(){
  const tgid=$('tgidInput')?.value||'—';
  $('tgActivityId').textContent=tgid;
  $('tgRecentCount').textContent='—';
  $('tgLiveCount').textContent='—';
  $('tgLastHeard').textContent='尚无数据';
  $('tgActivityState').textContent='等待网络数据';
  $('tgActivitySource').textContent='连接后统计当前节点的通话组活动。';
}
function applyTgActivitySnapshot(records,source='网络 Last-Heard'){
  if(!Array.isArray(records)){renderTgActivityUnavailable();return;}
  const wanted=String($('tgidInput')?.value||'').trim();
  const nowMs=Date.now();
  const matched=records.filter(row=>{
    const dest=String(row.destinationId??row.destId??row.destination??row.tgid??row.target??'').replace(/^TG\\s*/i,'').trim();
    return dest===wanted;
  });
  const recent=matched.filter(row=>{
    const raw=row.timestampMs??row.timestamp??row.time??row.receivedAt;
    const ts=typeof raw==='number'?(raw<1e12?raw*1000:raw):Date.parse(raw||'');
    return Number.isFinite(ts)&&nowMs-ts<=5*60*1000&&nowMs-ts>=0;
  });
  const active=recent.filter(row=>/in.?progress|active|ongoing|进行中|通话中/i.test(String(row.state??row.status??'')));
  const activeCalls=new Set(active.map(row=>String(row.sourceId??row.callsign??row.sourceCall??row.srcCall??row.call??'').trim().toUpperCase()).filter(Boolean));
  const calls=new Set(recent.map(row=>String(row.sourceId??row.callsign??row.sourceCall??row.srcCall??row.call??'').trim().toUpperCase()).filter(Boolean));
  const getTs=r=>{const x=r.timestampMs??r.timestamp??r.time??r.receivedAt;return typeof x==='number'?(x<1e12?x*1000:x):Date.parse(x||'')||0;};
  const last=recent.reduce((best,r)=>!best||getTs(r)>getTs(best)?r:best,null);
  $('tgActivityId').textContent=wanted||'—';
  $('tgRecentCount').textContent=String(calls.size);
  $('tgLiveCount').textContent=String(activeCalls.size||active.length);
  $('tgLastHeard').textContent=last?`${last.callsign??last.sourceCall??last.srcCall??'未知呼号'} · ${last.time??last.timestamp??'刚刚'}`:'近 5 分钟无记录';
  $('tgActivityState').textContent='实时数据已接收';
  $('tgActivitySource').textContent=`数据来源：${source}；近 5 分钟按台站 ID 去重。更新时间：${dateTime()}`;
  lastHeardSnapshot=records;
}
function renderTgActivity(){
  if(!$('tgActivityCard'))return;
  if($('modeSelect')?.value!=='DMR'){$('tgActivityCard').hidden=true;return;}
  $('tgActivityCard').hidden=false;

  if(connected){refreshHeard();return;}
  renderTgActivityUnavailable();
}

function participantSummary(record){
  const participants=Array.isArray(record.participants)?record.participants:[];
  if(!participants.length)return record.callsign||'尚未识别远端台站';
  const names=participants.map(p=>p.callsign||`未知台 ${p.sourceId||''}`).filter(Boolean);
  return `${participants.length} 位 · ${names.slice(0,3).join('、')}${names.length>3?` 等 ${names.length} 位`:''}`;
}
function participantQthSummary(record){
  const values=Array.from(new Set((record.participants||[]).map(stationQth).filter(x=>x!=='未记录')));
  return values.join('；')||record.remoteQth||'未记录';
}
function renderQso(){
  const grouped=groupSegments();
  const q=$('qsoSearch').value.trim().toLowerCase();
  const rows=qsoRecords.filter(r=>{
    const names=(r.participants||[]).map(p=>[p.callsign,p.sourceId,p.dmrId,p.registeredQth,p.registeredRegion,p.liveQth].join(' ')).join(' ');
    const modeOk=qsoFilter==='all'||(qsoFilter==='other'?!['DMR','M17','D-STAR'].includes(r.mode):r.mode===qsoFilter);
    return modeOk&&(!q||(grouped.get(r.id)||[]).some(seg=>[seg.callsign,seg.displayName,...radioValues(seg)].join(' ').toLowerCase().includes(q))||[r.localCall,r.callsign,r.host,r.target,r.mode,r.localQth,r.remoteQth,r.frequency,names].join(' ').toLowerCase().includes(q));
  });
  const visibleRows=rows.slice(0,500);$('qsoRows').replaceChildren();$('qsoCards').replaceChildren();
  for(const r of visibleRows){
    const tr=document.createElement('tr');
    const segments=grouped.get(r.id)||[];
    const latest=segments.reduce((last,x)=>!last||x.startAtMs>last.startAtMs||x.startAtMs===last.startAtMs&&x.sequence>last.sequence?x:last,null);
    const speaker=latest?[latest.direction,latest.callsign,latest.displayName].filter(Boolean).join(' '):'暂无发言';
    const cells=[r.time,`${r.localCall||'—'} / ${participantSummary(r)}`,speaker,
      [r.mode,r.frequency,r.host,r.target].filter(Boolean).join(' · '),[r.localQth||'未记录',participantQthSummary(r)].join(' / '),r.duration||'00:00:00'];
    cells.forEach((value,i)=>{
      const td=document.createElement('td');td.textContent=value;
      if(i===5)bindQsoTime(td,r);
      if(i===1)td.className='qso-calls';
      if(i===2)td.append(radioFields(latest||r));
      tr.append(td);
    });
    const action=document.createElement('td'),detail=document.createElement('button');detail.className='table-action';detail.textContent='详情';detail.addEventListener('click',()=>showQsoDetail(r));action.append(rowActions(detail,r));tr.append(action);$('qsoRows').append(tr);
    const card=document.createElement('article');card.className='qso-mobile-card';
    const head=document.createElement('div');head.className='qso-mobile-head';const title=document.createElement('b');title.textContent=`${r.localCall||'—'} / ${participantSummary(r)}`;const time=document.createElement('span');time.textContent=r.time;head.append(title,time);
    const meta=document.createElement('div');meta.className='qso-mobile-meta';const m1=document.createElement('span');m1.textContent=`${r.mode} · ${r.frequency||'频率未提供'}`;const m2=document.createElement('span');m2.textContent=`${r.host} · ${r.target}`;meta.append(m1,m2);
    const qth=document.createElement('div');qth.className='qso-mobile-qth';const q1=document.createElement('span');q1.textContent=`本机 QTH：${r.localQth||'未记录'}`;const q2=document.createElement('span');q2.textContent=`参与者 QTH：${participantQthSummary(r)}`;qth.append(q1,q2);
    const foot=document.createElement('div');foot.className='qso-mobile-foot';const summary=document.createElement('span');const clock=document.createElement('span');bindQsoTime(clock,r);summary.append('时长 ',clock,` · ${r.segmentCount||0} 段发言 · ${r.recording?'已录音':'未录音'}`);const btn=document.createElement('button');btn.className='table-action';btn.textContent='详情';btn.addEventListener('click',()=>showQsoDetail(r));foot.append(summary,rowActions(btn,r));const who=document.createElement('b');who.textContent='最近发言 · '+speaker;card.append(head,meta,who,radioFields(latest||r),qth,foot);$('qsoCards').append(card);
  }
  $('qsoTableCount').textContent=`当前显示 ${visibleRows.length} 条；匹配 ${rows.length} 条，共保存 ${qsoRecords.length} 条会话`;
  $('qsoTotal').textContent=qsoRecords.length;
  if($('qsoSegmentsTotal'))$('qsoSegmentsTotal').textContent=qsoSegments.length;
  if($('qsoParticipantsTotal'))$('qsoParticipantsTotal').textContent=new Set(qsoRecords.flatMap(r=>(r.participants||[]).map(p=>p.key||p.sourceId||p.callsign))).size;
  if($('qsoRecordings'))$('qsoRecordings').textContent=qsoRecords.filter(r=>r.recording).length;
  closedQsoSeconds=qsoRecords.reduce((sum,r)=>r.id===activeQsoSession?.id?sum:sum+(parseDuration(r.duration||'00:00:00')||0),0);
  paintQsoTimes();
}
window.addEventListener('resize',updateTimelineRange);
function exportButton(r,segment=null){
  const button=document.createElement('button');
  button.type='button';button.className='table-action';button.textContent=segment?'导出此段':'导出';
  button.setAttribute('aria-label',segment?'导出这段发言':'导出这条通联记录 '+r.time);
  button.onclick=()=>exportReport('qso',r,segment);
  return button;
}
function rowActions(detail,r){
  const actions=document.createElement('div');actions.className='qso-row-actions';
  actions.append(detail,exportButton(r));return actions;
}
function showQsoDetail(record){
  const r=normalizeQsoSession(record),segments=qsoSegments.filter(x=>x.sessionId===r.id).sort((a,b)=>(a.startAtMs||a.timestampMs)-(b.startAtMs||b.timestampMs));
  showModal(`<div class="qso-detail-modal">
    <header class="timeline-title"><h2 id="qsoDetailTitle"></h2><div class="qso-title-actions"><select id="qsoDetailFormat" aria-label="导出格式"><option value="csv">CSV</option><option value="xls">XLS</option><option value="xlsx">XLSX</option></select><button class="secondary-button" id="qsoDetailExport">⇩ 导出此记录</button><button class="secondary-button" id="closeComponent">关闭</button></div></header>
    <details id="qsoOverview"><summary>会话资料与参与台站 <span id="qsoDetailParticipantCount"></span></summary>
      <div class="qso-detail-grid" id="qsoDetailGrid"></div><div class="qso-detail-participants" id="qsoDetailParticipants"></div>
    </details>
    <div class="timeline-toolbar"><b>发言时间轴</b><span id="qsoDetailSegmentCount"></span>
      <div class="timeline-fold"><button id="talkExpand" aria-controls="qsoTalkTimeline">全部展开</button><button id="talkCollapse" aria-controls="qsoTalkTimeline">全部收起</button></div>
      <nav aria-label="时间轴翻页"><button id="talkFirst">最早</button><button id="talkPrev">上一页</button><button id="talkNext">下一页</button><button id="talkLast">最新</button></nav>
    </div>
    <div class="timeline-body">
      <div class="qso-talk-timeline" id="qsoTalkTimeline" tabindex="0" aria-label="发言时间轴，点击每条展开详情"></div>
      <input id="talkScroll" type="range" min="0" max="1" step="1" value="0" aria-label="滚动发言时间轴" aria-orientation="vertical">
    </div>
  </div>`);
  $('qsoDetailTitle').dataset.session=r.id;
  $('qsoDetailFormat').value=$('qsoExportFormat').value;
  $('qsoDetailFormat').onchange=()=>{$('qsoExportFormat').value=$('qsoDetailFormat').value;};
  $('qsoDetailExport').onclick=()=>exportReport('qso',qsoRecords.find(x=>x.id===r.id)||r);
  $('qsoDetailTitle').textContent=`${r.localCall||'—'} · ${r.mode} · ${r.target}`;
  const fields=[['会话开始',r.time],['会话结束',r.endTime|| (r.endAtMs?new Date(r.endAtMs).toLocaleString('zh-CN',{hour12:false}):'进行中')],['服务器',r.host],['协议 / 目标',`${r.mode} / ${r.target}`],['本机呼号 / DMR ID',`${r.localCall||'—'} / ${r.localDmrId||'未提供'}`],['本机坐标',r.localFix||'未记录'],['本机 QTH',r.localQth||'未记录'],['参与台站',`${r.participants.length} 位`],['发言明细',`${segments.length} 段`],['通联时长',r.duration||'进行中'],['本机 IP（通联时）',r.localIp||'未提供'],['对方终端 IP',r.remoteIp||'协议未提供'],['服务器 IP',r.serverIp||'未解析'],['录音',r.recording?'已启用 TX / RX 分轨':'未录音（默认关闭）'],['结果',r.result||r.status||'未知']];
  for(const [label,value] of fields){const a=document.createElement('span'),b=document.createElement('b');a.textContent=label;b.textContent=value;if(label==='通联时长')bindQsoTime(b,r);$('qsoDetailGrid').append(a,b);}
  $('qsoDetailParticipantCount').textContent=`${r.participants.length} 位远端台站`;
  for(const p of r.participants){const card=document.createElement('article');card.className='qso-detail-participant';const head=document.createElement('div');head.className='qso-detail-participant-head';const name=document.createElement('b');name.textContent=p.callsign||'未知台';const count=document.createElement('span');count.textContent=`${p.talkspurtCount||0} 次发言`;head.append(name,count);const meta=document.createElement('small');meta.textContent=`SrcID / DMR ID：${p.sourceId||'—'} / ${p.dmrId||'—'}`;const qth=document.createElement('small');qth.textContent=(p.registeredRegion?'登记地行政区 '+p.registeredRegion+' · ':'')+`登记 QTH：${p.registeredQth||'未收录'}；实时 QTH：${p.liveQth||'未收到'}`;card.append(head,meta,qth);$('qsoDetailParticipants').append(card);}
  $('qsoDetailSegmentCount').textContent=`${segments.length} 段 · 按开始时间排序`;
  if(!segments.length){const empty=document.createElement('p');empty.className='qso-timeline-empty';empty.textContent='此记录没有逐次发言明细。旧版本记录仅包含会话汇总，不会补造历史发言内容。';$('qsoTalkTimeline').append(empty);}
  const list=$('qsoTalkTimeline');
  for(const seg of segments){
    const item=document.createElement('details');
    item.className='qso-talk-item '+(seg.direction==='TX'?'tx':'rx');
    item.dataset.seq=String(seg.id||seg.sequence);
    const top=document.createElement('summary');top.className='qso-talk-item-top';
    const dir=document.createElement('b');dir.textContent=seg.direction==='TX'?'TX':'RX';
    const seq=document.createElement('span');seq.textContent='#'+String(seg.sequence||0).padStart(2,'0');
    const speaker=document.createElement('strong');speaker.textContent=[seg.callsign||'未知台',seg.displayName].filter(Boolean).join(' ');
    const time=document.createElement('time');time.textContent=seg.time||'—';
    const duration=document.createElement('span');bindQsoTime(duration,seg);
    const info=document.createElement('span');info.textContent=seg.gatewayId?'GW '+seg.gatewayId:'';
    top.append(seq,dir,speaker,time,info,duration);
    const timing=document.createElement('small');timing.textContent='结束时间 '+(seg.endTime||'进行中');
    const qth=document.createElement('small');qth.textContent='QTH '+stationQth(seg);
    if(seg.reportedQth&&seg.reportedQth!==seg.liveQth)qth.textContent+=' · 原上报地址 '+seg.reportedQth;
    for(const [name,route] of Object.entries(seg.routeSources||{})){
      const original=route.raw||route.directory;
      if(original&&!seg[name]?.includes(original))qth.textContent+=' · '+route.value+' 原资料 '+original;
    }
    if(seg.registeredRegion&&seg.registeredQth!==seg.registeredRegion)qth.textContent+=' · 原登记资料 '+seg.registeredQth;
    qth.textContent+=[seg.localFix&&'本机 '+seg.localFix,seg.remoteFix&&'对方 '+seg.remoteFix,seg.access&&'接入 '+seg.access,seg.device&&'设备 '+seg.device].filter(Boolean).map(x=>' · '+x).join('');
    const rec=document.createElement('small');rec.textContent='录音 '+(seg.recordingStatus||'无文件');
    if(shell.os==='harmony'&&seg.recording&&seg.endTime&&/\/WP-[\w-]+\.(wav|aiff|flac)$/.test(seg.recordingStatus)){
      const save=document.createElement('button');
      save.type='button';save.className='secondary-button';save.textContent='导出录音';
      save.onclick=async()=>{
        save.disabled=true;
        try{
          const file=await invoke('export_file',{name:seg.recordingStatus.split('/').pop()});
          if(file)toast('录音已导出 · '+file);else toast('已取消保存');
        }catch(e){toast('导出失败 · '+errorText(e),'error');}
        finally{save.disabled=false;}
      };
      rec.append(' ',save);
    }
    const save=exportButton(r,seg);save.classList.add('talk-export');
    item.append(top,radioFields(seg),timing,qth,rec,save);list.append(item);
  }
  $('talkFirst').onclick=()=>{list.scrollTop=0;};
  $('talkLast').onclick=()=>{list.scrollTop=list.scrollHeight;};
  $('talkPrev').onclick=()=>{list.scrollTop-=Math.max(1,list.clientHeight-42);};
  $('talkNext').onclick=()=>{list.scrollTop+=Math.max(1,list.clientHeight-42);};
  $('talkScroll').oninput=e=>{list.scrollTop=e.target.valueAsNumber;};
  list.onscroll=updateTimelineRange;
  let queued=false;
  list.addEventListener('toggle',()=>{
    if(queued)return;
    queued=true;
    requestAnimationFrame(()=>{
      queued=false;
      if(list.isConnected){updateFoldButtons();updateTimelineRange();}
    });
  },true);
  function foldAll(open){
    const anchor=list.children[Number(list.dataset.first)||0];
    list.dataset.expandAll=open?'1':'0';
    for(const row of list.querySelectorAll('details'))row.open=open;
    if(anchor)list.scrollTop=anchor.offsetTop;
    updateFoldButtons();updateTimelineRange();
  }
  const labels={'zh-TW':['全部展開','全部收起'],en:['Expand all','Collapse all']}[getLang()];
  if(labels)[$('talkExpand').textContent,$('talkCollapse').textContent]=labels;
  $('talkExpand').onclick=()=>foldAll(true);
  $('talkCollapse').onclick=()=>foldAll(false);
  updateFoldButtons();
  $('qsoOverview').ontoggle=updateTimelineRange;
  updateTimelineRange();
}
function updateFoldButtons(){
  const list=$('qsoTalkTimeline');
  $('talkExpand').disabled=!list.querySelector('details:not([open])');
  $('talkCollapse').disabled=!list.querySelector('details[open]');
  if(!$('talkExpand').disabled)list.dataset.expandAll='0';
}
function updateTimelineRange(){
  const list=$('qsoTalkTimeline');
  if(!list)return;
  const rows=list.children,n=list.firstElementChild?.matches('details')?rows.length:0;
  // Binary search avoids measuring every row on each scroll.
  function firstAfter(y){
    let l=0,h=n;
    while(l<h){const m=(l+h)>>1;
      if(rows[m].offsetTop+rows[m].offsetHeight<=y)l=m+1;else h=m;
    }
    return l;
  }
  const start=firstAfter(list.scrollTop),end=firstAfter(list.scrollTop+list.clientHeight-1);
  list.dataset.first=String(start);
  $('qsoDetailSegmentCount').textContent=n?(start+1)+'–'+Math.min(end+1,n)+' / '+n+' 段':'0 段';
  const bar=$('talkScroll');
  const range=list.scrollHeight-list.clientHeight;
  bar.disabled=range<=0;
  bar.max=String(Math.max(1,range));bar.value=String(list.scrollTop);
  bar.setAttribute('aria-valuetext',$('qsoDetailSegmentCount').textContent);
  bar.style.setProperty('--thumb',Math.max(28,Math.floor(list.clientHeight*list.clientHeight/Math.max(1,list.scrollHeight)))+'px');
  $('talkFirst').disabled=$('talkPrev').disabled=list.scrollTop<1;
  $('talkLast').disabled=$('talkNext').disabled=list.scrollTop+list.clientHeight>=list.scrollHeight-1;
}
function qsoTable(record=null,segment=null){
  const header=['记录类型','会话ID','开始时间','结束时间','方向','发言呼号','SrcID','DestID','GWID','Info','DMR ID','QTH','发言时长','本机呼号','协议','服务器','TG/目标','本机QTH','会话时长','录音','结果','本机坐标','对方坐标','对方设备','上游台 / 空中别名 / 网关'];
  const rows=[],groups=groupSegments();
  for(const r of record?[record]:qsoRecords){
    const segments=(groups.get(r.id)||[]).filter(s=>!segment||s.id===segment.id).sort((a,b)=>a.startAtMs-b.startAtMs||a.sequence-b.sequence);
    const summary=radioKeys.map((_,i)=>[...new Set(segments.map(s=>radioValues(s,false)[i]).filter(Boolean))].join('; '));
    if(!segments.length)summary[0]=(r.participants||[]).map(p=>p.sourceId).filter(Boolean).join('; ');
    const tail=[r.localCall,r.mode,r.host,r.target,r.localQth,qsoTime(r)];
    rows.push(['会话',r.id,r.time,r.endTime||'','',(r.participants||[]).map(p=>p.callsign).join('; '),...summary,(r.participants||[]).map(p=>p.dmrId).join('; '),participantQthSummary(r),'',...tail,r.recording?'TX/RX':'关闭',r.result,r.localFix,'','',[...new Set(segments.map(routeText).filter(Boolean))].join('; ')]);
    for(const seg of segments)rows.push(['发言明细',seg.sessionId,seg.time,seg.endTime,seg.direction,seg.callsign,...radioValues(seg,false),seg.dmrId,stationQth(seg),qsoTime(seg),...tail,seg.recordingStatus||'无',seg.status||'',seg.localFix,seg.remoteFix,seg.device,routeText(seg)]);
  }
  return [header,...rows];
}
function logTable(format){
  if(format==='txt')return Object.entries(logs).map(([type,entries])=>'=== '+type.toUpperCase()+' ===\n'+entries.map(e=>e.time+' ['+e.level+'] '+e.message).join('\n')).join('\n\n')||'暂无日志';
  const rows=[['日志类型','时间','级别','内容']];
  const labels={system:'系统运行日志',server:'服务器连接日志',plugin:'插件下载日志',error:'错误与警告日志'};
  for(const [kind,entries] of Object.entries(logs))
    for(const row of entries)rows.push([labels[kind]||kind,row.time,row.level,row.message]);
  return rows;
}
function renderLogs(){
  const q=$('logSearch').value.trim().toLowerCase();
  const names={system:'系统运行日志',server:'服务器连接日志',plugin:'插件下载日志',error:'错误与警告日志'};
  $('logHeading').textContent=names[activeLog];
  const hidden=hiddenLogs.get(activeLog);
  $('restoreLogView').hidden=!hidden;
  $('clearLogView').disabled=!logs[activeLog].some(x=>!hidden?.has(x.id));
  const entries=!hidden&&!q?logs[activeLog]:logs[activeLog].filter(x=>
    !hidden?.has(x.id)&&(!q||(x.time+' '+x.level+' '+x.message).toLowerCase().includes(q)));
  $('logCount').textContent=`${entries.length} 条记录`;
  const lines=document.createDocumentFragment();
  for(const e of entries.slice(0,500)){
    const line=document.createElement('div');line.className='log-line';
    const t=document.createElement('span');t.className='log-time';t.textContent=e.time;
    const l=document.createElement('span');l.className='log-level '+e.level;l.textContent=e.level;
    const m=document.createElement('span');m.className='log-message';m.textContent=e.message;
    line.append(t,l,m);lines.append(line);
  }
  if($('logFooterStatus'))$('logFooterStatus').textContent=entries.length>500
    ?`匹配 ${entries.length} 条，当前显示最近 500 条；历史仍完整保留`
    :`当前显示 ${entries.length} 条；历史按保留期限保存`;
  $('logConsole').replaceChildren(lines);
  if(!entries.length){
    const empty=document.createElement('div');empty.style.color='#71899e';empty.textContent=hidden&&!q?'已清屏，后续新日志将在这里显示。历史记录仍可恢复。':'暂无匹配日志';$('logConsole').append(empty);
  }
}
function showModal(html){$('modalContent').innerHTML=html;$('modalBackdrop').classList.add('visible');}
function closeModal(){$('modalBackdrop').classList.remove('visible');}
// Only request a frame when a meter, the viewport or the active page changes.
function wakeWave(){
  if(animationFrame||document.hidden||!['radio','audio'].includes(currentPage))return;
  animationFrame=requestAnimationFrame(drawWave);
}
function initWave(){
  const canvas=$('voiceCanvas');
  if(window.ResizeObserver)new ResizeObserver(wakeWave).observe(canvas);
  if(window.IntersectionObserver)new IntersectionObserver(([entry])=>{
    drawWave.offscreen=!entry.isIntersecting;
    if(entry.isIntersecting)wakeWave();
  }).observe(canvas);
  document.addEventListener('visibilitychange',wakeWave);
  wakeWave();
}
function drawWave(tick){
  animationFrame=0;
  if(document.hidden||!['radio','audio'].includes(currentPage))return;
  if(tick-(drawWave.last||0)<32){wakeWave();return;}
  drawWave.last=tick;
  const mic=(capture?.stream||capture?.nativeLive)?txMeter:0;
  const rx=performance.now()-rxTime<250?rxMeter:0;
  if(mic||rx)wakeWave();
  for(const [meter,level,name] of [['input',mic,'tx'],['output',rx,'rx']]){
    const percent=Math.round(level*100)+'%';
    const field=$(meter+'MeterText');
    if(field.textContent!==percent){
      field.textContent=percent;
      $(meter+'Meter').style.width=percent;
      $(name+'LevelText').textContent=percent.padStart(3,'0');
    }
  }
  if(currentPage!=='radio'||drawWave.offscreen)return;
  const canvas=$('voiceCanvas'),rect=canvas.getBoundingClientRect();
  if(!rect.width||!rect.height)return;
  const dpr=Math.min(window.devicePixelRatio||1,2);
  const w=Math.max(300,Math.floor(rect.width*dpr)),h=Math.max(100,Math.floor(rect.height*dpr));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  const ctx=canvas.getContext('2d'),mid=h/2;
  ctx.clearRect(0,0,w,h);
  function draw(amp,color,phase,offset){
    ctx.beginPath();
    if(!amp){ctx.moveTo(0,mid+offset);ctx.lineTo(w,mid+offset);}
    else for(let x=0;x<w;x+=Math.max(2,Math.floor(w/400))){
      const envelope=.22+Math.sin(x/w*Math.PI)*.78;
      const noise=Math.sin(x*.035+frame*.12+phase)*.36+Math.sin(x*.081-frame*.073+phase)*.21+
        Math.sin(x*.014+frame*.05)*.2+Math.sin(x*.16+frame*.2+phase)*.12;
      const y=mid+offset+noise*amp*h*.75*envelope;
      if(x===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }
    ctx.strokeStyle=color;ctx.lineWidth=Math.max(1.3,dpr*1.3);
    ctx.shadowBlur=7*dpr;ctx.shadowColor=color;ctx.stroke();ctx.shadowBlur=0;
  }
  draw(mic,transmitting?'#ff8791':'#62e4c7',0,-h*.08);
  draw(rx,'#69aaff',2.1,h*.09);
  ctx.beginPath();ctx.moveTo(0,mid);ctx.lineTo(w,mid);ctx.strokeStyle='rgba(102,142,162,.14)';ctx.lineWidth=1;ctx.stroke();
  frame++;
}
function syncUi(){updateOperatorCards();syncGainLabels();syncRecordingUI();updateRadioContext();updateConnectionUI();applyTheme();applyLanguage();renderWeatherSummary();}

let radioIdentityLookupBusy=false;
let brandMeisterLookupBusy=false;
function identityLookupStatus(text, kind='neutral'){
  const el=$('identityLookupStatus');if(!el)return;el.textContent=text;el.className='subtle-tag identity-status '+kind;
}
function applyRadioIdentity(data){
  const callsign=String(data.callsign||'').trim().toUpperCase();
  const dmrId=String(data.dmrId||data.dmr_id||'').trim();
  if(!callsign||!dmrId)throw new Error('登记数据缺少呼号或 DMR ID，拒绝自动填充。');
  $('accountCallsign').value=callsign;
  $('accountDmrId').value=dmrId;
  $('mycall').value=callsign;
  const qth=String(data.qth||[data.city,data.state,data.country].filter(Boolean).join(' · ')).trim();
  $('profileLocation').value=qth;
  $('identityNameDisplay').textContent=data.name||'登记资料未提供';
  $('identityQthDisplay').textContent=qth||'登记资料未提供';
  $('identityUpdatedDisplay').textContent=dateTime();
  $('radioIdSourceState').textContent='已精确匹配';
  $('stationProfileStatus').textContent='RadioID 登记资料已同步';
  state.registeredQth=qth;state.callsign=callsign;state.dmrid=dmrId;state.mycall=callsign;state.identityName=data.name||'';state.identityUpdatedAt=dateTime();state.identitySource='RadioID.net';
  geography.identity();syncCredentialVisibility();persist();updateOperatorCards();
}
async function lookupRadioIdentity(auto=false){
  if(radioIdentityLookupBusy||connecting||connected)return;
  const query=String($('identityLookupQuery')?.value||state.identityLookupQuery||$('accountCallsign')?.value||$('accountDmrId')?.value||'').trim().toUpperCase();
  if(!query){identityLookupStatus('请输入呼号或 DMR ID','warn');toast('首次同步需要一个呼号或 DMR ID 作为查询索引','warn');$('identityLookupQuery')?.focus();return;}
  radioIdentityLookupBusy=true;
  const button=$('lookupRadioIdentity');if(button){button.disabled=true;button.textContent='正在查询…';}
  identityLookupStatus('正在查询 RadioID.net…');
  addSystem(`开始查询 RadioID.net 登记资料：${query}`,'INFO');
  try{
    let data;
    if(window.__TAURI__?.core?.invoke){
      if(!auto&&!await changeCredential('radioid')){identityLookupStatus('凭据保存失败','error');return;}
      data=await invoke('lookup_radioid_user',{query,useSaved:storage.credentials.radioid});
      applyRadioIdentity(data);
      identityLookupStatus('RadioID.net 已同步','success');
      addSystem(`RadioID.net 精确匹配成功：${data.callsign} / DMR ID ${data.dmrId}；登记 QTH：${data.qth||'未提供'}`,'INFO');
    }else{
      throw new Error('未检测到 RadioID 查询服务，请在客户端中重试。');
    }
    await lookupBrandMeisterProfile(auto);
    toast('RadioID 登记资料已自动填充');
  }catch(error){
    identityLookupStatus('查询失败 · 未覆盖现有资料','error');
    addError(`RadioID 自动查询失败：${String(error.message||error)}`);
    if(!auto)toast(String(error.message||error),'error');
  }finally{
    radioIdentityLookupBusy=false;if(button){button.disabled=connecting||connected;button.textContent='⌕ 查询并自动填写';}
  }
}
function bmPublicLabel(){return getLang()==='en'?'Public info only':getLang()==='zh-TW'?'僅查詢公開資料':'仅查询公开资料';}
async function lookupBrandMeisterProfile(auto=false){
  if(brandMeisterLookupBusy)return;
  const callsign=$('accountCallsign')?.value.trim().toUpperCase();
  if(!callsign)return;
  brandMeisterLookupBusy=true;
  $('bmSyncStatus').textContent='正在查询…';$('readBmProfile').disabled=true;
  try{
    let data;
    if(window.__TAURI__?.core?.invoke){
      if(!auto&&!await changeCredential('brandmeister')){$('bmSyncStatus').textContent='凭据保存失败';return;}
      data=await invoke('lookup_brandmeister_profile',{callsign,dmrId:$('accountDmrId')?.value||null,essid:$('accountEssid')?.value||'01',useSaved:storage.credentials.brandmeister});
      if(callsign!==$('accountCallsign').value.trim().toUpperCase())return;
      $('bmSyncStatus').textContent=data.accountFound?'BrandMeister 已匹配':'未查询到账户';
      $('bmAccountName').textContent=data.name||data.username||'未提供姓名';
      $('bmHotspotStatus').dataset.profile=data.profileLoaded?'loaded':'';
      $('bmHotspotStatus').textContent=data.profileLoaded?`热点 ${data.hotspotId} · 只读已加载`:(storage.credentials.brandmeister?'热点配置未返回':bmPublicLabel());
      $('bmTalkgroupSummary').textContent=data.profileLoaded?`静态 ${data.staticTalkgroups?.length||0} / 动态 ${data.dynamicTalkgroups?.length||0}`:'—';
      reception.profileLoaded(data);
      geography.device(data.devices||[],callsign);
      if(data.profileLoaded)addSystem(`BrandMeister 只读同步完成：热点 ${data.hotspotId}；静态 TG ${data.staticTalkgroups?.length||0} 个，动态 TG ${data.dynamicTalkgroups?.length||0} 个。`,'INFO');
    }else{throw new Error('当前环境不支持 BrandMeister 原生查询。');}
    if(!data.accountFound){$('bmSyncStatus').textContent='未查询到 BrandMeister 账户';$('bmAccountName').textContent='未匹配';}
  }catch(error){
    $('bmSyncStatus').textContent='补充查询不可用';$('bmAccountName').textContent='以 RadioID 资料为准';
    $('bmHotspotStatus').textContent='接口未返回热点资料';$('bmTalkgroupSummary').textContent='—';geography.device(null);
    addSystem(`BrandMeister 补充查询失败；RadioID 登记资料仍有效：${String(error.message||error)}`,'WARN');
    if(!auto)toast('BrandMeister 补充资料暂不可用；RadioID 登记资料已保留','warn');
  }finally{brandMeisterLookupBusy=false;$('readBmProfile').disabled=false;}
}
function autoSyncRadioIdentity(){
  const query=String(state.identityLookupQuery||'').trim()||((state.callsign&&state.callsign!=='N0CALL')?state.callsign:state.dmrid||'');
  if(!query)return;
  $('identityLookupQuery').value=query;
  return lookupRadioIdentity(true);
}
async function saveAccounts(){
  try{
    await persist();
    for(const service of ['radioid','brandmeister'])if(!await changeCredential(service))return;
    if(!await saveNetworkSecret())return;
    updateOperatorCards();$('mycallMain').value=$('mycall').value;$('urcallMain').value=$('urcall').value;
    const note=$('keyringRow').hidden?'':' · '+$('keyringStatus').textContent;
    addSystem('账户设置已保存到本机加密配置库'+note);toast('账户设置已加密保存'+note);
    refreshWeatherSummary();
  }catch{toast('账户设置保存失败，请检查存储空间','error');}
}
function syncAccountInputs(){for(const id of ['accountCallsign','accountDmrId','accountEssid','accountTgid','mycall','urcall','rptr1','rptr2','userText','profileLat','profileLon','profileLocation','profileDescription','profileUrl','softwareId','packageId','dmrOptions'])$(id).addEventListener('input',()=>{updateOperatorCards();if(id==='accountCallsign'||id==='accountDmrId'||id==='accountEssid')updateOperatorCards();});}
let pluginUpdateBusy=false;
async function runPluginUpdate(reason='manual'){
  if(pluginUpdateBusy)return;
  pluginUpdateBusy=true;
  const btn=$('downloadPlugin'),check=$('checkPlugins');btn.disabled=check.disabled=true;
  try{
    if(reason!=='repair'){
      if(await invoke('codec_check')!==true)throw Error('内置语音自检未通过，请检查安装版本');
      $('codecHealth').textContent='自检通过';addPluginLog('内置 DMR 编解码自检通过','INFO');
    }else{
      const result=await invoke('plugin_backup',{source:$('pluginSource').value,custom:$('pluginUrl').value.trim()});
      addPluginLog('已下载至 '+result.path+' · SHA-256 '+result.sha256,'INFO');
      toast('备份已保存，当前仍使用内置声码器');
    }
  }catch(e){
    if(reason!=='repair')$('codecHealth').textContent='自检失败';
    addPluginLog(errorText(e),'WARN');if(reason!=='startup')toast(errorText(e),'warn');
  }finally{pluginUpdateBusy=false;btn.disabled=check.disabled=false;}
}
function pluginDownload(){runPluginUpdate('repair');}
function autoCheckPluginsOnStartup(){runPluginUpdate('startup');}

async function openLicenseDetails(){
  let content='';
  if(!content){try{const response=await fetch('LICENSE.zh-CN.md',{cache:'no-store'});if(response.ok)content=await response.text();}catch{}}
  showModal(`<span class="eyebrow">CUSTOM SOURCE LICENSE</span><h2>许可与免责说明</h2><pre id="licenseFullText" class="license-full-text"></pre><div class="modal-actions"><button class="primary-button" id="closeComponent">关闭</button></div>`);
  const target=$('licenseFullText');if(target)target.textContent=content||'中文许可证文件未随当前构建包提供，请检查发行包中的 LICENSE.zh-CN.md。';
}
function bindEvents(){
  $all('[data-page]').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.page)));
  $('modeSelect').addEventListener('change',()=>{state.mode=$('modeSelect').value;syncModeUI();renderTgActivity();persist();});['moduleSelect','slotSelect','ccSelect','tgidInput','canSelect','m17Rate','ysfMode','ysfRate','p25Target','nxdnTarget','nxdnRan','iaxNode','urcallMain','mycallMain'].forEach(id=>$(id)?.addEventListener('input',updateProtocolAdvancedSummary));$('radioHost').addEventListener('change',()=>{state.host=$('radioHost').value;state.selectedHosts[$('modeSelect').value]=$('radioHost').value;updateRadioContext();syncCredentialVisibility();persist();});$('moduleSelect').addEventListener('change',persist);$('slotSelect').addEventListener('change',persist);$('ccSelect').addEventListener('change',()=>{persist();toast(`已选择 CC${$('ccSelect').value}`);});$('tgidInput').addEventListener('input',()=>{renderTgActivity();persist();});$('privateCall').addEventListener('change',persist);$('canSelect').addEventListener('change',persist);$('m17Rate').addEventListener('change',persist);for(const id of ['ysfMode','ysfRate','p25Target','nxdnTarget','nxdnRan','iaxNode'])$(id).addEventListener('change',persist);$('connectButton').onclick=()=>{launchAttempted=true;if(connected||connecting||pendingRecovery)disconnectLink();else connectLink(false);};

  $('micGain').addEventListener('input',()=>{$('audioMicGain').value=$('micGain').value;syncGainLabels();persist();});$('audioMicGain').addEventListener('input',()=>{$('micGain').value=$('audioMicGain').value;syncGainLabels();persist();});$('outputVolume').addEventListener('input',()=>{$('audioOutputVolume').value=$('outputVolume').value;syncGainLabels();persist();});$('audioOutputVolume').addEventListener('input',()=>{$('outputVolume').value=$('audioOutputVolume').value;syncGainLabels();persist();});$('refreshDevices').onclick=async()=>{if(shell.os==='windows'){await syncMicInputs();toast(inputProblem||$('deviceStatus').textContent);return;}if(!navigator.mediaDevices?.enumerateDevices){toast('当前环境不支持设备枚举','warn');return;}try{const ds=await navigator.mediaDevices.enumerateDevices();$('deviceStatus').textContent=`检测到 ${ds.length} 个音频端点`;toast(`已检测 ${ds.length} 个音频端点`);}catch(e){toast('设备枚举失败','error');}};
  for(const id of ['agcToggle','audioAgc','swtxToggle','swrxToggle','noiseSuppression','echoCancellation','ipv6Toggle','ipv6Audio'])$(id).addEventListener('change',()=>{if(id==='agcToggle')$('audioAgc').checked=$('agcToggle').checked;if(id==='audioAgc')$('agcToggle').checked=$('audioAgc').checked;if(id==='ipv6Toggle')$('ipv6Audio').checked=$('ipv6Toggle').checked;if(id==='ipv6Audio')$('ipv6Toggle').checked=$('ipv6Audio').checked;if(id==='swtxToggle')addSystem(`SWTX 软件发射路径：${$('swtxToggle').checked?'开启':'关闭'}（需通信核心支持）`);if(id==='swrxToggle')addSystem(`SWRX 软件接收路径：${$('swrxToggle').checked?'开启':'关闭'}（需通信核心支持）`);persist();});
  $('recordToggle').addEventListener('change',()=>{$('recordingEnabled').checked=$('recordToggle').checked;syncRecordingUI();persist();toast($('recordToggle').checked?'自动录音已启用：TX / RX 分轨':'自动录音已关闭');});$('recordingEnabled').addEventListener('change',()=>{$('recordToggle').checked=$('recordingEnabled').checked;syncRecordingUI();persist();});for(const id of ['recordUplink','recordDownlink','recordFormat','recordPath'])$(id).addEventListener('change',async()=>{
    flushTrack(true);persist();
    if(id==='recordPath'||id==='recordFormat')$('recordHint').textContent=storageReport(await probeStorage());
  });
  bindStorageActions();bindDirectories();
  $('readBmProfile').onclick=()=>{
    if(!$('accountCallsign').value.trim())return toast('请先查询并确认呼号','warn');
    if(!storage.credentials.brandmeister&&!$('bmApiKey').value.trim())return toast('读取个人热点配置需要 BrandMeister API Key','warn');
    lookupBrandMeisterProfile(false);
  };
  $('saveAccounts').onclick=saveAccounts;syncAccountInputs();$('lookupRadioIdentity').onclick=()=>lookupRadioIdentity(false);$('identityLookupQuery').addEventListener('change',persist);for(const id of ['accountCallsign','accountDmrId','accountEssid','accountTgid','mycall','urcall','rptr1','rptr2','userText'])$(id).addEventListener('input',()=>{updateOperatorCards();});
  $('serverSearch').addEventListener('input',renderServers);$('qsoFilters').addEventListener('click',e=>{const b=e.target.closest('button[data-filter]');if(!b)return;qsoFilter=b.dataset.filter;$all('#qsoFilters button').forEach(x=>x.classList.toggle('selected',x===b));renderQso();});$('qsoSearch').addEventListener('input',renderQso);$('exportQso').onclick=()=>exportReport('qso');
  $('logTabs').addEventListener('click',e=>{const b=e.target.closest('button[data-log]');if(!b)return;activeLog=b.dataset.log;$all('#logTabs button').forEach(x=>x.classList.toggle('selected',x===b));renderLogs();});$('logSearch').addEventListener('input',renderLogs);$('exportLogs').onclick=()=>exportReport('log');$('saveRetentionPolicy').onclick=saveRetentionPolicy;
  $('pluginSource').addEventListener('change',()=>{syncPluginSource();persist();});$('pluginUrl').addEventListener('input',syncPluginSource);$('downloadPlugin').onclick=pluginDownload;$('checkPlugins').onclick=()=>runPluginUpdate('manual');$('scanVocoder').onclick=()=>{addPluginLog('USB 声码器扫描暂未接入。','WARN');toast('暂不支持 USB 声码器扫描','warn');};$all('[data-plugin]').forEach(b=>b.onclick=()=>showModal(`<span class="eyebrow">COMPONENT INFORMATION</span><h2>${b.dataset.plugin}</h2><p>${b.dataset.plugin==='MBE'?'MBE / AMBE 软件声码器，适用于 DMR、D-STAR、P25、NXDN 等模式。':'Codec2 开源语音编解码器，用于 M17 模式。'}</p><div class="credential-note">当前仅展示组件信息。加载前需核对组件许可证、目标 ABI、签名与 SHA-256 后才能加载。</div><div class="modal-actions" style="margin-top:16px"><button class="primary-button" id="closeComponent">关闭</button></div>`));
  $('allowApproximate').onclick=()=>{
    $('acceptCoarse').checked=true;
    $('allowApproximate').hidden=true;
    void refreshFix();
  };
  $('allowGps').onclick=requestGps;$('exitWithoutGps').onclick=exitWithoutGps;$('refreshLocation').onclick=refreshFix;if($('openOwnMap'))$('openOwnMap').onclick=()=>{if(mapOwnPosition){$('stationMapLocateOwn').click();$('stationMap').scrollIntoView({behavior:'smooth',block:'center'});}};if($('ipFallbackConsent')){$('ipFallbackConsent').checked=storage.getItem('wavepilot-ip-fallback-consent')==='1';$('ipFallbackConsent').onchange=e=>{storage.setItem('wavepilot-ip-fallback-consent',e.target.checked?'1':'0');if($('ipFallbackToggle'))$('ipFallbackToggle').checked=e.target.checked;};}if($('ipFallbackToggle')){$('ipFallbackToggle').checked=$('ipFallbackConsent')?.checked||false;$('ipFallbackToggle').onchange=e=>{if($('ipFallbackConsent'))$('ipFallbackConsent').checked=e.target.checked;storage.setItem('wavepilot-ip-fallback-consent',e.target.checked?'1':'0');};}
  $('locationBroadcastToggle').onchange=e=>{
    const on=e.target.checked;
    addSystem(on?'DMR 发射时共享本机 GPS 已开启':'本次启动已关闭位置共享');
    toast(on?'发射时将共享有效的本机坐标':'已关闭 GPS 共享');paintTxPosition();
  };
  $('modalBackdrop').addEventListener('click',e=>{if(e.target===$('modalBackdrop'))closeModal();});document.addEventListener('click',async e=>{if(e.target.id==='closeComponent')closeModal();const reveal=e.target.closest('[data-reveal]');if(reveal){e.preventDefault();const input=$(reveal.dataset.reveal);input.type=input.type==='password'?'text':'password';}const ext=e.target.closest('[data-external-url]');if(ext){e.preventDefault();const url=ext.dataset.externalUrl;if(window.__TAURI__?.opener?.openUrl){try{await window.__TAURI__.opener.openUrl(url);}catch(err){toast(`无法打开系统浏览器：${String(err)}`,'error');}}else{window.open(url,'_blank','noopener,noreferrer');}}if(e.target.id==='showLicenseDetails'){openLicenseDetails();}});
  $('fontScale').addEventListener('input',e=>applyFontScale(e.target.value));
  $('fontScale').addEventListener('change',persist);
  $('fontReset').addEventListener('click',()=>{applyFontScale(defaultState.fontScale);persist();});
  $('captureDevice').addEventListener('change',persist);$('credentialNetworkSelect').addEventListener('change',()=>{syncCredentialVisibility();persist();});if($('languageSelect'))$('languageSelect').addEventListener('change',()=>{persist();applyLanguage();updatePageHeading();toast(getLang()==='en'?'Language updated':'界面语言已更新');});if($('themeSelect'))$('themeSelect').addEventListener('change',()=>{persist();applyTheme();toast(getLang()==='en'?'Theme updated':'主题已更新');});$('playbackDevice').addEventListener('change',persist);
}
function renderDeviceResources(info){
  const put=(id,v)=>{if($(id))$(id).textContent=v??'系统未开放'};
  put('deviceModel',info.model||'系统未开放');
  put('deviceOs',info.os||'系统未开放');
  put('deviceOsVersion',info.osVersion||'—');
  put('deviceArch',info.arch||'系统未开放');
  put('ramTotal',info.ramTotal||'系统未开放');
  put('ramAvailable',info.ramAvailable||'系统未开放');
  put('ramAvailableNote',info.ramAvailableNote||'系统未开放');
  put('storageTotal',info.storageTotal||'系统未开放');
  put('storageUsed',info.storageUsed||'系统未开放');
  put('storageAvailable',info.storageAvailable||'系统未开放');
  put('deviceResourceStatus',info.status||'部分信息不可用');
  put('deviceResourceNote',info.note||'数据由本机原生系统接口读取；不可读取的字段明确显示系统未开放。');
  put('profileDeviceModel',info.model||'系统未开放');
  put('profileDeviceOs',[info.os,info.osVersion].filter(Boolean).join(' · ')||'系统未开放');
  put('profileDeviceArch',info.arch||'系统未开放');
  put('profileDeviceRam',[info.ramTotal,info.ramAvailable?`可用 ${info.ramAvailable}`:''].filter(Boolean).join(' / ')||'系统未开放');
  put('profileDeviceStorage',[info.storageTotal,info.storageAvailable?`可用 ${info.storageAvailable}`:''].filter(Boolean).join(' / ')||'系统未开放');
  put('profileDeviceStatus',info.status||'部分信息不可用');
  $('profileDescription').value='WavePilot';
}

async function loadDeviceResources(){
  if(window.__TAURI__?.core?.invoke){
    try{
      const info=await window.__TAURI__.core.invoke('get_device_resources');
      if(androidDevice()){
        // Android bind mounts, APEX files and emulated storage overlap.
        const disk=await phoneCommand('volume').catch(()=>null);
        const gib=n=>(n/1073741824).toFixed(1)+' GiB';
        const ok=disk?.total>0&&disk.available>=0&&disk.available<=disk.total;
        info.storageTotal=ok?gib(disk.total):'系统未开放';
        info.storageAvailable=ok?gib(disk.available):'';
        info.storageUsed=ok?gib(disk.total-disk.available):'';
        $('profileDeviceStorage').previousElementSibling.textContent='存储容量（数据分区）';
        $('storageTotal').nextElementSibling.textContent='应用所在数据分区';
        info.note='存储容量按应用所在数据分区统计。';
        if(!ok)info.status='部分信息不可用';
      }
      renderDeviceResources(info);
      return;
    }catch(e){
      renderDeviceResources({status:'原生接口待接入',note:'当前 Tauri 工程尚未接入设备资源原生命令；不会用浏览器估算值冒充真实系统容量。'});
      addSystem(`设备资源读取暂不可用：${String(e)}`,'WARN');
      return;
    }
  }
  renderDeviceResources({status:'无法读取',note:'未检测到本机设备信息服务。'});
}

function initClock(){
  const tick=()=>{
    if(!document.hidden)$('clock').textContent=now();
    if(!activeQsoSession)return;
    if(!document.hidden&&(currentPage==='qso'||$('qsoTalkTimeline')))paintQsoTimes();
    if(Date.now()-(activeQsoSession.lastSeenMs||0)>=30000)persistActiveQsoSession();
  };
  tick();setInterval(tick,1000);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)persistActiveQsoSession();else tick();});
  window.addEventListener('pageshow',tick);
  const version=document.querySelector('meta[name="app-version"]')?.content||'26.12.11.0000';if($('appVersion'))$('appVersion').textContent=version;const year=new Date().getFullYear();const range=year>2026?`©2026-${year}`:'©2026';if($('footerCopyright'))$('footerCopyright').textContent=range;}
function renderLocationPageDefaults(){renderLocationStatus();initStationMap();}
