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
async function probeStorage(){
  const folder=$('recordPath').value.trim();
  let value;
  try{value=await bounded(invoke('check_storage',{folder}),12000);}
  catch(e){value={error:errorText(e)};}
  storageProof={data:storage.ready&&value?.data===true,recording:value?.recording===true&&!!value.directory,
    directory:value?.directory||'',error:value?.error||''};
  setPermissionRow('storage',storageProof.data?'可用':'不可用','应用目录写入、回读、删除');
  setPermissionRow('recording',storageProof.recording?'可用':'不可用',storageProof.directory||storageProof.error);
  return storageProof;
}
function storageReport(s){
  if(!s.data||!s.recording)return (s.data?'录音目录':'本地存储')+'读写检查失败 · '+(s.error||'请检查目录和剩余空间');
  return 'WAV 写入、同步、回读、删除已通过 · '+s.directory;
}
async function locate(precise,request=true){
  if(shell.os==='windows'){
    try{
      const fix=await bounded(invoke('device_access',{kind:'location',request}),request?45000:14500);
      if(validFix(fix)){
        if(!coarseFix(fix)||!navigator.geolocation||!precise)return fix;
        // Compare fresh system positions. Never replace a precise point with an IP centroid.
        try{
          const other=await webLocate(true);
          if(validFix(other)){
            const sameCentroid=fix.source==='Windows IP'&&
              haversineMeters(fix.coords.latitude,fix.coords.longitude,other.coords.latitude,other.coords.longitude)<1;
            if(!sameCentroid&&other.coords.accuracy<fix.coords.accuracy)return other;
          }
        }catch(e){if(e.code===1)throw e;}
        return fix;
      }
    }catch(e){
      if(e.code===1||String(e)==='denied')throw Object.assign(Error('Windows 已拒绝定位'),{code:1});
      if(mapReason(e)==='timeout')throw Object.assign(Error('定位超时'),{code:3});
    }
  }
  if(!navigator.geolocation)throw Error('系统定位接口不可用');
  return webLocate(precise);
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
      geo.onchange=()=>{if(geo.state==='denied'&&state.gpsMode==='system')forceGpsExit('定位权限已被系统撤销');};
      if(geo.state==='denied'){
        if(state.gpsMode==='system')forceGpsExit('定位权限已被系统撤销');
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
  renderPermissionDefaults();lockGate(true);return checkStartupPermissionStates();
}
function recheckOnResume(){
  if(!document.hidden&&storage.ready&&!$('allowGps').disabled&&!$('grantAudio').disabled&&!quitting){
    checkStartupPermissionStates();
    if(shell.os==='windows'&&state.gpsMode==='system'&&!$('gpsGate').classList.contains('visible')){
      const epoch=watchEpoch;
      locate(true,false).then(p=>{if(epoch===watchEpoch)applyFix(p);})
        .catch(e=>{if(epoch===watchEpoch&&e.code===1)forceGpsExit('定位权限已撤销');});
    }
  }
}
document.addEventListener('visibilitychange',recheckOnResume);
window.addEventListener('focus',recheckOnResume);
