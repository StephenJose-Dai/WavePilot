'use strict';
// No getUserMedia here. The only capture path lives behind the DMR transmit button.
let accessRefused=false,askingDevice=false,approvedMicThisCheck=false;
function denyAccess(reason){
  if(accessRefused||quitting)return;
  accessRefused=true;
  lockGate(true);
  if(connected||connecting)void disconnectLink(reason);
  if(capture)endCapture();
  clearGpsRuntime();
  for(const el of $('gpsGate').querySelectorAll('button,input'))el.disabled=el.id!=='exitWithoutGps';
  $('exitWithoutGps').textContent='立即退出';
  $('permissionErrorDetail').hidden=false;
  $('permissionErrorDetail').textContent=reason+'。未获得必要授权，4 秒后退出。请允许访问后重新启动。';
  setTimeout(quitApp,4000);
  $('permissionErrorDetail').scrollIntoView({block:'nearest'});
  addSystem(reason+'，停止启动','WARN');
}
const approvedDevice=()=>storage.getItem('wp-device-consent')==='1';
async function requestDevicePermissions(){
  const permissions=[
    ['系统定位','读取运行本软件的设备位置，用于地图、天气、距离和通联日志。每次启动默认在 DMR 发射时共享有效的本机坐标，其他电台和网络节点可能留存。可在「位置与地图」关闭。'],
    ['麦克风','启动时只核验授权。仅在点击开始发射后采集语音，停止发射即释放。'],
    ['扬声器','播放接收的语音，输出设备由系统管理。'],
    ['应用数据存储','在应用私有目录保存加密设置、凭据和日志，并核验读写能力。'],
    ['录音目录','验证录音目录能否写入和删除测试文件。仅当你开启通话录音后才保存通联音频。'],
    ['网络连接','连接电台节点，获取公网出口地址、台站资料、地图、天气及版本信息。'],
    ['局域网访问','在选择内网节点时与该节点通信。系统防火墙和网络策略仍然生效。']
  ];
  if(shell.desktop)permissions.push(['IP 区域估算','系统定位不可用且允许本次大致位置时，向 ipwho.is 查询公网出口所在区域。可在权限查看中关闭。']);
  const dialog=$('deviceConsent');
  askingDevice=true;
  try{
    for(const [index,[title,purpose]] of permissions.entries()){
      $('deviceStep').textContent='WAVEPILOT · 应用授权 '+(index+1)+' / '+permissions.length;
      $('deviceTitle').textContent='允许使用'+title+'？';
      $('devicePurpose').textContent=purpose;
      const granted=await new Promise(resolve=>{
        dialog.returnValue='cancel';
        dialog.addEventListener('close',()=>resolve(dialog.returnValue==='allow'),{once:true});
        dialog.showModal();
      });
      if(!granted){denyAccess('已拒绝'+title+'授权');return false;}
      if(quitting||accessRefused)return false;
    }
    if(shell.desktop){
      await storage.setItem('wavepilot-ip-fallback-consent','1');
      $('ipFallbackConsent').checked=true;
      if($('ipFallbackToggle'))$('ipFallbackToggle').checked=true;
    }
    await storage.setItem('wp-device-consent','1');
    approvedMicThisCheck=true;
    return true;
  }finally{askingDevice=false;}
}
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
    if(item.state==='denied'&&!micRequest)denyAccess('麦克风权限已被系统拒绝');
    else if(item.state!=='granted'&&!micRequest&&!(shell.os==='windows'&&micAgreed()))revokeMic();
    if(currentPage==='permissions')refreshAccess();
  };
  return item.state;
}
const micAgreed=()=>storage.getItem('wp-mic-consent')==='1';
// Only an explicit refusal may close an approved session. Windows keeps desktop
// consent per executable path, so a portable copy can report "undecided" or
// nothing at all although recording is allowed. Those answers are settled by
// opening the device: here on request, otherwise by the next transmission.
async function windowsMic(request){
  const agreed=micAgreed();
  const os=await bounded(invoke('device_access',{kind:'mic',request}),request?95000:4000).catch(()=>'unknown');
  if(os==='denied')return os;
  if(os!=='granted'){
    if(!request&&!agreed)return 'prompt';
    if(request){
      const probe=await bounded(invoke('device_access',{kind:'mic-probe',request:true}),95000).catch(()=>'unknown');
      if(probe==='denied')return 'prompt';
    }
  }
  if(!request){
    if(!agreed)return await webMicState()==='denied'?'webDenied':'prompt';
    let browser=await webMicState().catch(()=>'unknown');
    if(browser!=='granted'){
      // The WebView2 profile lost the saved permission. Restore the user's choice.
      await bounded(invoke('device_access',{kind:'web-mic',request:true}),10000).catch(()=>{});
      browser=await webMicState().catch(()=>'unknown');
    }
    return browser==='denied'?'webDenied':'granted';
  }
  const browser=await webMicState();
  // The caller has just accepted the app's explicit microphone-only dialog.
  if(browser!=='granted'){
    await bounded(invoke('device_access',{kind:'web-mic',request:true}),10000);
    if(await webMicState()!=='granted')return 'webDenied';
  }
  await storage.setItem('wp-mic-consent','1');
  return 'granted';
}
// Android 7+ can still use platform message ports on WebViews which
// lack the AndroidX listener feature. Subframes cannot supply native ports.
let portsReady;
const legacyAndroidBridge=new Promise(resolve=>{portsReady=resolve;});
if(window===top&&!window.WaveDevice&&['http://tauri.localhost','https://tauri.localhost'].includes(location.origin)){
  window.addEventListener('message',event=>{
    if(window.WaveDevice||event.source!==null||event.data!=='wavepilot-device-ports'||event.ports.length!==3)return;
    [window.WaveDevice,window.WaveFolders,window.WaveAccess]=event.ports;
    portsReady();
  });
  window.wpPortsReady=true;
}
// One dispatcher per main-frame bridge. Concurrent resume, capture, storage
// and UI probes must not steal each other's callbacks.
const androidDevice=()=>typeof window.WaveDevice?.postMessage==='function';
let deviceSequence=0,phoneFix=null,phoneHint='',phoneCoarse=false;
function resetPhoneLocation(){
  phoneHint='';phoneCoarse=false;phoneFix=null;
  if(androidDevice())phoneCommand('stopLocation').catch(()=>{});
}
function phoneSearchHint(status,fix){
  if(status.grant==='coarse')return '仅获大致位置权限，可在系统设置中开启精确位置';
  if(fix?.gps===false)return '卫星定位不可用，请检查系统定位设置';
  return fix?.visible>0?'可见 '+fix.visible+' 颗卫星，正在等待定位':'正在搜索卫星，请移至开阔处';
}
const phoneReplies=new Map();
function phoneCommand(cmd,args={},timeout=3500){
  const id=++deviceSequence;
  return bounded(new Promise((resolve,reject)=>{
    phoneReplies.set(id,{resolve,reject});
    WaveDevice.onmessage=({data})=>{
      let msg;
      try{msg=JSON.parse(data);}catch{return;}
      const pending=phoneReplies.get(msg.id);
      if(!pending)return;
      phoneReplies.delete(msg.id);
      if(msg.ok)pending.resolve(msg.value);else pending.reject(Error(msg.value));
    };
    WaveDevice.postMessage(JSON.stringify({id,cmd,...args}));
  }),timeout).finally(()=>phoneReplies.delete(id));
}
const phoneAllowed=p=>p?.grant==='fine'||p?.grant==='coarse';
function phoneLocationLabel(p){
  if(!p)return '系统状态读取失败';
  if(!phoneAllowed(p))return p.grant==='denied'?'已拒绝':'待授权';
  if(!p.enabled)return '已授权 · 系统定位服务关闭';
  const grant=p.grant==='fine'?'已授权':'已授权 · 大致位置';
  return grant+' · '+(waitingForFix||!fixTimestamp?'等待新坐标'+(phoneHint?' · '+phoneHint:''):fixQuality());
}
async function locateAndroid(request){
  if(phoneFix)return phoneFix;
  const epoch=watchEpoch;
  const operation=(async()=>{
    let status=await phoneCommand(request?'authorize':'permission',{},request?95000:3500);
    if(request&&!phoneAllowed(status)){
      // A vendor dialog may close before PackageManager publishes the grant.
      await new Promise(resolve=>setTimeout(resolve,400));
      status=await phoneCommand('permission');
    }
    if(epoch!==watchEpoch)throw Error('定位已停止');
    setPermissionRow('location',phoneLocationLabel(status));
    if(!phoneAllowed(status))throw Object.assign(Error('定位授权被拒绝'),{code:1});
    if(!status.enabled)throw Object.assign(Error('已授权，请打开系统定位服务后重试'),{disabled:true});
    const fix=await phoneCommand('locate');
    if(epoch!==watchEpoch)throw Error('定位已停止');
    if(fix==='denied')throw Object.assign(Error('定位授权已撤销'),{code:1});
    if(fix==='disabled')throw Object.assign(Error('已授权，请打开系统定位服务后重试'),{disabled:true});
    const usable=validFix(fix);
    if(usable)fix.approximate=status.grant==='coarse';
    phoneCoarse=!!(usable&&coarseFix(fix)&&!$('acceptCoarse').checked);
    phoneHint=phoneCoarse&&status.grant==='fine'?'目前仅有大致位置，正在搜索卫星':phoneSearchHint(status,fix);
    if(!usable||phoneCoarse)throw Object.assign(Error(phoneHint),{stale:true});
    phoneHint='';
    return fix;
  })();
  phoneFix=operation;
  try{return await operation;}finally{if(phoneFix===operation)phoneFix=null;}
}
async function getMic(request){
  if(shell.os==='windows')return windowsMic(request);

  if(window.WaveAccess){
    return bounded(new Promise(resolve=>{
      WaveAccess.onmessage=({data})=>resolve(data);
      WaveAccess.postMessage(request?'mic':'status');
    }),request?90000:3000);
  }
  if(['macos','ios','harmony'].includes(shell.os)){
    const result=await bounded(invoke('device_access',{kind:'mic',request}),request?95000:4000);
    if(result!=='unknown')return result;
  }
  try{
    const item=await bounded(navigator.permissions.query({name:'microphone'}),1600);
    item.onchange=()=>{
      if(item.state==='denied'&&!micRequest)denyAccess('系统已拒绝麦克风访问');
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
  if(accessRefused||askingDevice||!approvedDevice())return '待授权';
  const approved=approvedMicThisCheck;
  approvedMicThisCheck=false;
  $('grantAudio').disabled=true;
  try{
    let status=await readMicrophoneStatus();
    if(!micAllowed(status)){
      if(shell.os==='windows'&&!approved&&!(await promptTxConsent())){
        denyAccess('已拒绝麦克风授权');return '已拒绝';
      }
      const reply=await readMicrophoneStatus(true);
      status=await readMicrophoneStatus();
      if(reply==='已拒绝'&&(!androidDevice()||!micAllowed(status)))status=reply;
    }
    showMicStatus(status);
    if(status==='已拒绝'||status==='WebView2 未授权')denyAccess('麦克风授权被拒绝，请检查系统麦克风设置');
    if(micAllowed(status)){
      if(shell.os==='windows'||androidDevice())await syncMicInputs();
      else{
        try{
          const devices=await bounded(navigator.mediaDevices.enumerateDevices(),2000);
          syncOutputs(devices);
          speakerFound=devices.some(d=>d.kind==='audiooutput');
          setPermissionRow('speaker',speakerFound?'可用':'应用已允许 · 系统管理');
        }catch{speakerFound=false;}
      }
    }
    return status;
  }finally{$('grantAudio').disabled=accessRefused||$('allowGps').disabled;}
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
  }),cmd==='choose'?300000:(cmd==='save'||cmd==='report')?120000:15000).finally(()=>treeTasks.delete(id));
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
    if($('gpsGate').classList.contains('visible')&&/取消|拒绝/.test(errorText(e)))denyAccess('录音目录授权已拒绝');
    else if($('gpsGate').classList.contains('visible'))showPermissionGateError(errorText(e));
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
// Persist the preference, not the resolved default. A portable installation
// may move to another drive between launches.
let resolvedFolder='',folderPreference='Recordings/',storageSerial=0;
function requestedRecordingFolder(){
  if(!shell.desktop)return 'Recordings/';
  const value=$('recordPath').value.trim();
  return value&&value===resolvedFolder?folderPreference:value||'Recordings/';
}
async function probeStorage(requestTree=false){
  const folder=requestedRecordingFolder(),serial=++storageSerial;
  const format=$('recordFormat').value||'wav';
  let value;
  try{value=await bounded(invoke('check_storage',{folder,format}),12000);}
  catch(e){value={error:errorText(e)};}
  if(serial!==storageSerial||folder!==requestedRecordingFolder())return storageProof||{error:'目录已更改，请重新检查'};
  storageProof={fallback:value?.fallback===true,format,data:storage.ready&&value?.data===true,recording:value?.recording===true&&!!value.directory,
    directory:value?.directory||'',error:value?.error||''};
  if(!androidTree()&&storageProof.recording){
    folderPreference=folder;
    resolvedFolder=storageProof.directory;
    $('recordPath').value=$('recordPath').title=resolvedFolder;
    $('recordHint').textContent=(storageProof.fallback?'安装目录不可写，改存至 ':'录音将保存至 ')+resolvedFolder+' · 录音文件不加密';
  }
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
  return (s.fallback?'安装目录不可写，使用应用数据目录 · ':'')+s.format.toUpperCase()+' 写入、同步、回读、删除已通过 · '+s.directory;
}
// Authorization and freshness are independent. Discard stale callbacks.
let waitingForFix=false;
async function freshWebFix(precise){
  const first=await webLocate(precise);
  if(first?.waiting&&shell.os==='harmony')throw Object.assign(Error('正在搜索卫星'),{stale:true});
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
    state.gpsMode='';fixTimestamp=fixConfirmedAt=0;mapAutoFit=true;clearAddress();resetMap();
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
  if(androidDevice())return locateAndroid(request);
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
  setPermissionRow('speaker',approvedDevice()?'应用已允许':'待授权','由系统选择音频输出');
  if(!storageProof){
    setPermissionRow('storage','待验证');setPermissionRow('recording','待验证');
  }
  const mic=await readMicrophoneStatus();
  showMicStatus(mic);
  if((mic==='已拒绝'||mic==='WebView2 未授权')&&!approvedMicThisCheck&&!$('allowGps').disabled){denyAccess('系统已拒绝麦克风访问');return false;}
  if(!micAllowed(mic)&&!$('allowGps').disabled)revokeMic();
  else if((shell.os==='windows'||androidDevice())&&micAllowed(mic)&&!capture)void syncMicInputs();
  let allowed=shell.os==='windows'&&state.gpsMode==='system';
  if(androidDevice()){
    const p=await phoneCommand('permission').catch(()=>null);
    allowed=phoneAllowed(p)&&p.enabled;
    setPermissionRow('location',phoneLocationLabel(p));
    if(p&&!phoneAllowed(p)&&!$('allowGps').disabled&&(state.gpsMode==='system'||waitingForFix)){
      forceGpsExit('定位权限已被系统撤销');
    }
    if(currentPage==='permissions')void refreshAccess();
    return allowed&&micAllowed(mic)&&storage.ready&&navigator.onLine;
  }else if(shell.os!=='windows'){
    try{
      const geo=await bounded(navigator.permissions.query({name:'geolocation'}),1200);
      geo.onchange=()=>{if(geo.state==='denied'&&(state.gpsMode==='system'||waitingForFix))forceGpsExit('定位权限已被系统撤销');};
      if(geo.state==='denied'){
        if(state.gpsMode==='system'||waitingForFix)forceGpsExit('定位权限已被系统撤销');
        else denyAccess('系统已拒绝定位权限');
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
  if(!accessRefused&&!askingDevice&&approvedDevice()&&!document.hidden&&storage.ready&&!$('allowGps').disabled&&!$('grantAudio').disabled&&!quitting){
    checkStartupPermissionStates().then(allowed=>{
      if(androidDevice()&&allowed&&!accessRefused&&!document.hidden&&$('gpsGate').classList.contains('visible')&&!treePicking&&!$('allowGps').disabled)void requestGps();
    });
    if((shell.os==='windows'||androidDevice())&&(state.gpsMode==='system'||waitingForFix)&&!$('gpsGate').classList.contains('visible')){
      const epoch=watchEpoch;
      locate(true,false).then(p=>{if(epoch===watchEpoch)applyFix(p);})
        .catch(e=>handleWindowsError(e,epoch));
    }
  }
}
document.addEventListener('visibilitychange',recheckOnResume);
window.addEventListener('focus',recheckOnResume);
