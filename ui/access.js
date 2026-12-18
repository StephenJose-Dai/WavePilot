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
async function getMic(request){
  if(window.WaveAccess){
    return bounded(new Promise(resolve=>{
      WaveAccess.onmessage=({data})=>resolve(data);
      WaveAccess.postMessage(request?'mic':'status');
    }),request?90000:3000);
  }
  if(['windows','macos','ios'].includes(shell.os)){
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
    granted:'已授权',denied:'已拒绝',prompt:'待授权',managed:'应用已授权 · 系统管理'
  })[status]||'系统未提供状态').catch(()=>'无法核验').finally(()=>{micRequest=null;});
  return micRequest;
}
async function authorizeMicrophone(){
  $('grantAudio').disabled=true;
  try{
    let status=await readMicrophoneStatus();
    if(!micAllowed(status)){
      const reply=await readMicrophoneStatus(true);
      status=await readMicrophoneStatus();
      if(reply==='已拒绝'&&!micAllowed(status))status=reply;
    }
    showMicStatus(status);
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
async function locate(precise,request=true){
  if(shell.os==='windows'){
    try{
      const fix=await bounded(invoke('device_access',{kind:'location',request}),request?45000:14500);
      if(fix?.coords&&!validFix(fix)){
        try{return await freshWebFix(true);}
        catch(e){if(e.code===1)throw e;throw Object.assign(Error('已授权，等待新坐标'),{stale:true});}
      }
      if(validFix(fix)){
        if(!coarseFix(fix)||!navigator.geolocation||!precise)return fix;
        // Compare fresh system positions. Never replace a precise point with an IP centroid.
        try{
          const other=await bounded(freshWebFix(true),6500);
          if(validFix(other)){
            const sameCentroid=fix.source==='Windows IP'&&
              haversineMeters(fix.coords.latitude,fix.coords.longitude,other.coords.latitude,other.coords.longitude)<1;
            if(!sameCentroid&&other.coords.accuracy<fix.coords.accuracy)return other;
          }
        }catch(e){if(e.code===1)throw e;}
        if(!validFix(fix))throw Object.assign(Error('等待更新系统坐标'),{stale:true});
        return fix;
      }
    }catch(e){
      if(e.stale)throw e;
      if(e.code===1||String(e)==='denied')throw Object.assign(Error('Windows 已拒绝定位'),{code:1});
      if(mapReason(e)==='timeout')throw Object.assign(Error('定位超时'),{code:3});
    }
  }
  if(!navigator.geolocation)throw Error('系统定位接口不可用');
  return freshWebFix(precise);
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
        .catch(e=>{if(epoch===watchEpoch&&e.code===1)forceGpsExit('定位权限已撤销');});
    }
  }
}
document.addEventListener('visibilitychange',recheckOnResume);
window.addEventListener('focus',recheckOnResume);
