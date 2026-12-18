'use strict';
// No getUserMedia here. The only capture path lives behind the DMR transmit button.
let micRequest=null,storageProof=null,winFixTimer=null,fixProvider='系统定位',linuxConsent=false;
const micAllowed=value=>value==='已授权'||(shell.os==='linux'&&linuxConsent&&value==='应用已授权 · 系统管理');
function showMicStatus(status){
  setPermissionRow('microphone',status);
  const ready=micAllowed(status);
  $('micPending').hidden=ready;
  $('grantAudio').hidden=ready;
  $('appSettings').hidden=!window.WaveAccess&&(shell.os!=='windows'||ready);
  if(shell.os==='windows'){
    $('appSettings').textContent='打开 Windows 麦克风隐私设置';
    $('appSettings').onclick=()=>invoke('device_access',{kind:'mic-settings',request:true})
        .catch(()=>showPermissionGateError('请在 Windows 设置中打开麦克风权限'));
  }
  if(window.WaveAccess)$('appSettings').onclick=()=>WaveAccess.postMessage('settings');
  $('micAdvice').textContent='麦克风'+status+'。启动授权不会采集声音。'+
    (shell.os==='windows'?'请检查 Windows 设置 → 隐私和安全性 → 麦克风 → 允许桌面应用访问麦克风。':
    shell.os==='linux'?'允许应用在发射时使用麦克风，系统音频服务可能在首次使用时另行询问。':'若系统不再弹窗，请到系统设置中授权。');
}
function revokeMic(){
  if(!$('gpsGate').classList.contains('visible')){
    stopTransmit('disconnect');disconnectLink('麦克风权限已撤销');
    clearGpsRuntime();showPermissionGateError('请重新授予麦克风权限');
  }
}
let lastMicPermission=null;
function promptTxConsent(){
  const dialog=$('micConsent');
  return new Promise(resolve=>{
    dialog.returnValue='cancel';
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='allow'),{once:true});
    dialog.showModal();
  });
}
async function webMicState(){
  if(lastMicPermission)lastMicPermission.onchange=null;
  const item=await bounded(navigator.permissions.query({name:'microphone'}),2200);
  lastMicPermission=item;
  item.onchange=()=>{
    if(item.state!=='granted'&&!micRequest)revokeMic();
    if(currentPage==='permissions')refreshAccess();
  };
  return item.state;
}
async function windowsMic(request){
  const os=await bounded(invoke('device_access',{kind:'mic',request}),request?95000:4000);
  if(os!=='granted')return os;
  const browser=await webMicState();
  if(!request){
    if(browser==='denied')return 'webDenied';
    if(browser!=='granted'||storage.getItem('wp-mic-consent')!=='1')return 'prompt';
    return 'granted';
  }
  // The caller has just accepted the app's explicit microphone-only dialog.
  if(browser!=='granted'){
    await bounded(invoke('device_access',{kind:'web-mic',request:true}),10000);
    if(await webMicState()!=='granted')return 'webDenied';
  }
  await storage.setItem('wp-mic-consent','1');
  return 'granted';
}
async function getMic(request){
  if(shell.os==='windows')return windowsMic(request);

  if(window.WaveAccess){
    return bounded(new Promise(resolve=>{
      WaveAccess.onmessage=({data})=>resolve(data);
      WaveAccess.postMessage(request?'mic':'status');
    }),request?90000:3000);
  }
  if(['macos','ios'].includes(shell.os)){
    const result=await bounded(invoke('device_access',{kind:'mic',request}),request?95000:4000);
    if(result!=='unknown')return result;
  }
  try{
    const item=await bounded(navigator.permissions.query({name:'microphone'}),1600);
    item.onchange=()=>{
      if(item.state==='denied')revokeMic();
      if(currentPage==='permissions')refreshAccess();
    };
    if(item.state==='granted'||item.state==='denied')return item.state;
    if(shell.os!=='linux')return item.state;
  }catch{if(shell.os!=='linux')return 'unknown';}
  // Desktop Linux WebKit has no permission-only OS audio prompt.
  if(request)linuxConsent=true;
  return linuxConsent?'managed':'prompt';
}
async function readMicrophoneStatus(request=false){
  if(micRequest){
    const pending=await micRequest;
    if(!request||micAllowed(pending))return pending;
  }
  micRequest=getMic(request).then(status=>({
    granted:'已授权',webDenied:'WebView2 未授权',denied:'已拒绝',prompt:'待授权',managed:'应用已授权 · 系统管理'
  })[status]||'系统未提供状态').catch(()=>'无法核验').finally(()=>{micRequest=null;});
  return micRequest;
}
async function authorizeMicrophone(){
  $('grantAudio').disabled=true;
  try{
    let status=await readMicrophoneStatus();
    if(!micAllowed(status)){
      if(shell.os==='windows'&&!(await promptTxConsent())){
        showMicStatus(status);return status;
      }
      const reply=await readMicrophoneStatus(true);
      status=await readMicrophoneStatus();
      if(reply==='已拒绝'&&!micAllowed(status))status=reply;
    }
    showMicStatus(status);
    if(shell.os==='windows'&&micAllowed(status))await syncMicInputs();
    return status;
  }finally{$('grantAudio').disabled=$('allowGps').disabled;}
}
const androidTree=()=>/^android/i.test(shell.os)||!!window.WaveFolders;
let treeSerial=0,treePicking=false;
const treeTasks=new Map();
function treeOperation(cmd,path){
  if(!window.WaveFolders)return Promise.reject(Error('请更新 Android 系统 WebView 和客户端后重新授权文件夹'));
  const id=++treeSerial;
  WaveFolders.onmessage=({data})=>{
    let r;
    try{r=JSON.parse(data);}catch{return;}
    treeTasks.get(r.id)?.(r);
  };
  return bounded(new Promise((resolve,reject)=>{
    treeTasks.set(id,r=>r.ok?resolve(r.value):reject(Error(r.value)));
    WaveFolders.postMessage(JSON.stringify({id,cmd,path}));
  }),cmd==='choose'?300000:cmd==='save'?120000:15000).finally(()=>treeTasks.delete(id));
}
async function pickRecordingTree(){
  if(treePicking||track||$('allowGps').disabled)return toast('当前操作完成后可更换目录','warn');
  treePicking=true;
  try{
    await writing;
    await treeOperation('choose');
    const proof=await probeStorage();
    $('accessHelp').textContent=$('recordHint').textContent=storageReport(proof);
    if(!proof.recording)throw Error(proof.error);
    if($('gpsGate').classList.contains('visible'))$('permissionErrorDetail').hidden=true;
    if(currentPage==='permissions')refreshAccess();
    toast('录音目录 · '+proof.directory);
  }catch(e){
    if($('gpsGate').classList.contains('visible'))showPermissionGateError(errorText(e));
    else toast(errorText(e),'error');
  }finally{treePicking=false;}
}
function initFolders(){
  for(const id of ['pickTree','changeTree','recordTree']){
    $(id).hidden=!androidTree();$(id).onclick=pickRecordingTree;
  }
  if(androidTree()){
    document.querySelector('[data-permission=recording] small').textContent='请选择录音文件夹，点击“使用此文件夹”并允许。授权后会检查读写。';
    $('accessConsent').textContent='继续将申请麦克风、录音目录和定位权限。推荐在“文档”中创建 WavePilot 录音文件夹。配置和日志仍保存在应用私有目录。';
  }
}
async function probeStorage(requestTree=false){
  const folder=$('recordPath').value.trim();
  let value;
  try{value=await bounded(invoke('check_storage',{folder}),12000);}
  catch(e){value={error:errorText(e)};}
  storageProof={data:storage.ready&&value?.data===true,recording:value?.recording===true&&!!value.directory,
    directory:value?.directory||'',error:value?.error||''};
  if(androidTree()&&storageProof.recording){
    try{
      let path;
      try{path=await treeOperation('check');}
      catch(e){
        if(!requestTree||!window.WaveFolders)throw e;
        path=await treeOperation('choose');
      }
      storageProof.directory=path;
      $('recordPath').value=path;
      $('pickTree').textContent='更换录音文件夹';
    }catch(e){
      storageProof.recording=false;storageProof.error=errorText(e);
      storageProof.directory='';$('recordPath').value='';
      $('pickTree').textContent='授权录音文件夹';
    }
  }
  setPermissionRow('storage',storageProof.data?'可用':'不可用','应用目录写入、回读、删除');
  setPermissionRow('recording',storageProof.recording?'可用':'不可用',storageProof.directory||storageProof.error);
  return storageProof;
}
function storageReport(s){
  if(!s.data||!s.recording)return (s.data?'录音目录':'本地存储')+'读写检查失败 · '+(s.error||'请检查目录和剩余空间');
  return 'WAV 写入、同步、回读、删除已通过 · '+s.directory;
}
// Authorization and freshness are independent. Discard stale callbacks.
let waitingForFix=false;
async function freshWebFix(precise){
  const first=await webLocate(precise);
  if(validFix(first))return first;
  const geo=navigator.geolocation;
  let handle,timeout;
  try{
    return await new Promise((resolve,reject)=>{
      const accept=v=>{if(validFix(v))resolve(v);};
      const rejectDenied=e=>{if(e?.code===1)reject(e);};
      timeout=setTimeout(()=>reject(Object.assign(Error('正在等候新的定位数据'),{stale:true})),5500);
      if(geo.watchPosition)handle=geo.watchPosition(accept,rejectDenied,{enableHighAccuracy:true,maximumAge:0,timeout:5000});
      webLocate(true).then(accept,rejectDenied);
    });
  }finally{clearTimeout(timeout);if(handle!=null)geo.clearWatch(handle);}
}
// Windows supplies the source attestation on the native position only. WebView
// geolocation can be backed by the same redirected device, with no source flag.
let hostStatus='',winRead=null,verifiedHostSource='';
function logHostSource(pos){
  const source=pos?.remoteSession&&pos.remoteSource===false?pos.source:'';
  if(source&&verifiedHostSource!==source)addSystem('远程桌面会话 · Windows 已确认使用主机位置 · '+source);
  verifiedHostSource=source;
}
function hostProblem(fix){
  if(fix?.remoteSource===true)return 'redirected';
  if(fix?.hostStatus)return fix.hostStatus;
  if(fix?.remoteSession&&fix.remoteSource!==false)return 'unverified';
  return '';
}
const hostMessages={
  redirected:'已忽略远程桌面转送的位置。请在运行 WavePilot 的电脑上关闭“允许位置替代”，保留定位服务，或在连接文件中设置 redirectlocation:i:0 后重新连接。',
  unverified:'当前远程会话无法确认坐标属于主机。请关闭位置替代并使用支持位置来源检查的 Windows 版本。',
  unavailable:'已授权，Windows 暂未提供主机位置。请检查主机的定位服务和 Wi-Fi。',
  coarse:'主机仅返回大致位置，正在等待更精确的主机定位。'
};
function hostWarning(reason){
  if(reason!==hostStatus&&reason)addSystem(hostMessages[reason],'WARN');
  if(reason&&!hostStatus&&mapOwnPosition){
    // A session change invalidates previously used locations and any reverse lookup.
    clearInterval(ipRefreshTimer);ipRefreshTimer=null;
    window.removeEventListener('online',refreshIpFallback);
    state.gpsLat=state.gpsLon=gpsAccuracy=gpsUpdatedAt=mapOwnPosition=lastGpsBroadcast=null;
    state.gpsMode='';fixTimestamp=0;mapAutoFit=true;resetMap();
    $('locationBroadcastToggle').checked=false;
  }
  if(reason)verifiedHostSource='';
  hostStatus=reason;
  $('hostLocationHelp').hidden=!reason;
  $('hostLocationReason').textContent=hostMessages[reason]||'';
  if(reason){
    waitingForFix=true;
    setPermissionRow('location','已授权 · 等待主机位置',hostMessages[reason]);
    renderLocationStatus();
    if(currentPage==='permissions')refreshAccess();
  }
}
function handleWindowsError(e,epoch){
  if(epoch!==watchEpoch)return;
  if(e.code===1)forceGpsExit('系统定位权限已被关闭');
  else if(e.hostStatus)hostWarning(e.hostStatus);
}
document.getElementById('hostLocationSettings').onclick=()=>invoke('device_access',{kind:'location-settings',request:true})
  .catch(()=>toast('请打开 Windows 设置 → 隐私和安全性 → 位置','warn'));
async function locate(precise,request=true){
  if(shell.os!=='windows'){
    if(!navigator.geolocation)throw Error('系统定位接口不可用');
    return freshWebFix(precise);
  }
  if(!request&&winRead)return winRead;
  const operation=(async()=>{
    let fix;
    try{
      fix=await bounded(invoke('device_access',{kind:'location',request}),request?95000:15000);
    }catch(e){
      if(e.code===1||String(e)==='denied')throw Object.assign(Error('Windows 已拒绝定位'),{code:1});
      if(mapReason(e)==='timeout')throw Object.assign(Error('定位超时'),{code:3});
      throw Error('Windows 主机定位暂不可用');
    }
    const reason=hostProblem(fix);
    if(reason)throw Object.assign(Error(hostMessages[reason]),{stale:true,hostStatus:reason});
    if(!validFix(fix))throw Object.assign(Error('已授权，等待新的主机坐标'),{stale:true});
    return fix;
  })();
  winRead=operation;
  try{return await operation;}finally{if(winRead===operation)winRead=null;}
}
async function checkStartupPermissionStates(){
  setPermissionRow('network',navigator.onLine?'在线':'离线');
  setPermissionRow('wifi','系统管理','连接局域网节点时按系统要求授权');
  setPermissionRow('speaker','系统管理','由系统选择音频输出');
  if(!storageProof){
    setPermissionRow('storage','待验证');setPermissionRow('recording','待验证');
  }
  const mic=await readMicrophoneStatus();
  showMicStatus(mic);
  if(!micAllowed(mic)&&!$('allowGps').disabled)revokeMic();
  else if(shell.os==='windows'&&micAllowed(mic))void syncMicInputs();
  let allowed=shell.os==='windows'&&state.gpsMode==='system';
  if(shell.os!=='windows'){
    try{
      const geo=await bounded(navigator.permissions.query({name:'geolocation'}),1200);
      geo.onchange=()=>{if(geo.state==='denied'&&(state.gpsMode==='system'||waitingForFix))forceGpsExit('定位权限已被系统撤销');};
      if(geo.state==='denied'){
        if(state.gpsMode==='system'||waitingForFix)forceGpsExit('定位权限已被系统撤销');
        else showPermissionGateError('定位权限未授权');
        setPermissionRow('location','已拒绝');return false;
      }
      allowed=geo.state==='granted';
    }catch{}
  }else{
    // A remembered installation may recheck through Geolocator, never through a saved coordinate.
    allowed=allowed||storage.getItem('wp-access-completed')==='2';
  }
  setPermissionRow('location',allowed&&shell.os!=='windows'?'已授权':'待核验');
  return allowed&&micAllowed(mic)&&storage.ready&&navigator.onLine;
}
function initGpsGate(){
  initFolders();renderPermissionDefaults();lockGate(true);return checkStartupPermissionStates();
}
function recheckOnResume(){
  if(!document.hidden&&storage.ready&&!$('allowGps').disabled&&!$('grantAudio').disabled&&!quitting){
    checkStartupPermissionStates();
    if(shell.os==='windows'&&(state.gpsMode==='system'||waitingForFix)&&!$('gpsGate').classList.contains('visible')){
      const epoch=watchEpoch;
      locate(true,false).then(p=>{if(epoch===watchEpoch)applyFix(p);})
        .catch(e=>handleWindowsError(e,epoch));
    }
  }
}
document.addEventListener('visibilitychange',recheckOnResume);
window.addEventListener('focus',recheckOnResume);
