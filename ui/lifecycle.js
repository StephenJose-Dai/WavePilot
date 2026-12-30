'use strict';
async function radioBackground(action){
  const volume=$('swrxToggle').checked?Number($('outputVolume').value)/100:0;
  if(shell.os==='harmony')return invoke('output_gain',{offset:volume}).catch(()=>{});
  if(!androidDevice())return;
  try{await phoneCommand('radioService',{action,volume});}
  catch(e){if(action==='start')addError('系统未允许电台后台运行 · '+errorText(e));}
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&(connected||connecting))void radioBackground('gain');
});
const nativeApp=Boolean(window.__TAURI__?.core?.invoke);
const invoke=(command,params={})=>window.__TAURI__.core.invoke(command,params);
const mobileDevice=/Android|iPhone|iPad|iPod|Mobile|OpenHarmony|HarmonyOS/i.test(navigator.userAgent)||
  (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
let shell={desktop:!mobileDevice,tray:false,maximized:false,fullscreen:false};
let bootReady,launchAttempted=false,quitting=false,credentialScope='',linkToken='',loginTimer,retryTimer;
let automatic=false,retries=0,stopping=false;
let pendingRecovery=null,linkGeneration=0,linkProfile='',recovering=false;
document.addEventListener('change',e=>{
  if(connected&&['outputVolume','audioVolume','swrxToggle'].includes(e.target.id))void radioBackground('gain');
});
function cancelRecovery(){
  clearTimeout(retryTimer);
  pendingRecovery=null;
  ++linkGeneration;
}
function resumeRecovery(){
  const next=pendingRecovery;
  if(!next||!navigator.onLine||stopping)return;
  cancelRecovery();
  updateConnectionUI();
  if(connected||connecting)return;
  if(quitting||accessRefused||$('gpsGate').classList.contains('visible')||
      (next.auto&&!next.established&&!$('autoConnect').checked)){
    if(shell.os==='android')void radioBackground('stop');return;
  }
  try{
    if(JSON.stringify(nodeConfig())!==next.profile)throw Error();
  }catch{if(shell.os==='android')void radioBackground('stop');showLinkHint('节点或账户已更改，请手动连接');return;}
  void connectLink(next.auto,next);
}
function scheduleRecovery(next,delay){
  cancelRecovery();
  pendingRecovery=next;
  updateConnectionUI();
  if(navigator.onLine){
    showLinkHint('网络中断，'+delay/1000+' 秒后重连 · '+$('radioHost').value);
    retryTimer=setTimeout(resumeRecovery,delay);
  }else showLinkHint('等待网络恢复，恢复后将重连当前节点');
}
window.addEventListener('online',resumeRecovery);
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&pendingRecovery&&navigator.onLine)resumeRecovery();
});
function transientLinkFailure(reason){
  if(/拒绝|不正确|密码|凭据|账号|取消|服务器已断开|denied|unauthorized|invalid password/i.test(reason))return false;
  return /超时|域名解析|不可达|无法访问网络|接收失败|发送控制帧失败|network (?:is )?unreachable|no route to host|network (?:is )?down|timed? ?out|os error (?:51|64|65|100|101|113|10050|10051|10060|10065)\b/i.test(reason);
}
const errorText=e=>String(e?.message||e);

let trayChannel;
function syncTray(){
  if(!nativeApp||!shell.desktop)return;
  const status={type:'status',callsign:$('accountCallsign').value.trim(),mode:$('modeSelect').value,node:selectedHost()?.name,
    connected,connecting,pinned:shell.pinned,ready:!$('gpsGate').classList.contains('visible')};
  invoke('tray_status',{status}).catch(()=>{});
  trayChannel?.postMessage(status);
}
async function initTray(){
  if(!shell.desktop)return;
  try{if(window.BroadcastChannel){
    trayChannel=new BroadcastChannel('wp-tray-v1');
    trayChannel.onmessage=e=>{if(e.data?.type==='query')syncTray();};
  }}catch{trayChannel=null;}
  await window.__TAURI__.event.listen('tray-refresh',syncTray);
  await window.__TAURI__.event.listen('tray-command',async({payload})=>{
    if($('gpsGate').classList.contains('visible'))return;
    if(payload==='pin')await setPinned(!shell.pinned,true);
    else if(payload==='link'){
      if(!connecting&&!quitting&&!$('gpsGate').classList.contains('visible')){
        if(connected||pendingRecovery)await disconnectLink();else await connectLink(false);
      }
    }else if(['radio','servers','status','permissions','logs','qso'].includes(payload))navigate(payload);
    syncTray();
  });
  syncTray();
}
const pinKey='wp-window-pinned';
let pinBusy=false,pinReady=false;
function paintPin(){
  const button=$('winPin'),on=shell.pinned===true;
  button.hidden=!pinReady||!shell.desktop;
  button.disabled=pinBusy;
  button.setAttribute('aria-pressed',String(on));
  const words=({
    'zh-CN':['窗口置顶','取消置顶'],
    'zh-TW':['視窗置頂','取消置頂'],
    'en':['Always on top','Unpin window']
  })[getLang()]||['窗口置顶','取消置顶'];
  button.title=words[Number(on)];
  button.setAttribute('aria-label',button.title);
}
async function setPinned(enabled,remember=false){
  if(pinBusy||!pinReady||!shell.desktop||quitting)return;
  pinBusy=true;paintPin();
  try{
    const result=await invoke('set_window_pinned',{enabled});
    if(typeof result!=='boolean')throw Error('无法读取窗口状态');
    shell.pinned=result;
    if(result!==enabled)throw Error('当前桌面未应用该设置');
    if(remember){
      try{await storage.setItem(pinKey,enabled?'1':'0');}
      catch{toast('窗口状态已更改，但无法保存下次启动的设置','warn');return;}
    }
  }catch(e){
    toast('窗口置顶设置失败 · '+errorText(e),'error');
  }finally{pinBusy=false;paintPin();syncTray();}
}
function initPin(){
  pinReady=nativeApp&&typeof shell.pinned==='boolean';
  $('winPin').onclick=()=>setPinned(!shell.pinned,true);
  let saved=null;
  try{saved=storage.getItem(pinKey);}catch{}
  paintPin();
  if(nativeApp&&saved!==null&&(saved==='1')!==shell.pinned)setPinned(saved==='1');
}

function applySize(full){
  shell.maximized=full;
  $('winMax').setAttribute('aria-pressed',String(full));
  $('winMax').title=full?'还原':'最大化';
  $('winMax').setAttribute('aria-label',$('winMax').title);
  $('winMax').querySelector('path').setAttribute('d',full?
    'M3 7h10v10H3z M7 5V3h10v10h-2':'M4.5 4.5h11v11h-11z');
  document.body.classList.remove('expanded');
}
function paintFull(){
  const app=!!shell.fullscreen,map=mapFull.on;
  $('winFull').setAttribute('aria-pressed',String(app));
  $('winFull').title=app?'退出全屏（Esc 或 F11）':'全屏（F11）';
  $('winFull').setAttribute('aria-label',app?'退出全屏':'全屏');
  $('winFull').querySelector('path').setAttribute('d',app?'M8 3.5V8H3.5M12 3.5V8h4.5M16.5 12H12v4.5M8 16.5V12H3.5':'M3.5 8V4h4.6M12 4h4.5v4M16.5 12v4H12M8 16H3.5v-4');
  document.documentElement.classList.toggle('map-full',map);
  $('mapFull').setAttribute('aria-pressed',String(map));
  $('mapFull').textContent=map?'✕ 退出全屏':'⛶ 全屏观看';
}
// The map has its own full screen. It borrows the window's only when the window was not full screen already,
// and gives back exactly that.
const mapFull={on:false,borrowed:false};
let fullTask=Promise.resolve();
function setAppFull(on){
  return fullTask=fullTask.then(async()=>{
    if(!shell.desktop||!nativeApp||!!shell.fullscreen===on)return;
    try{shell.fullscreen=!!await invoke('shell_action',{action:on?'fullscreen':'windowed'});}
    catch(e){toast('无法切换全屏 · '+errorText(e),'error');}
    paintFull();
  });
}
function toggleAppFull(){
  mapFull.borrowed=false; // the operator's own choice now
  return setAppFull(!shell.fullscreen);
}
function setMapFull(on){
  if(mapFull.on===on)return fullTask;
  mapFull.on=on;
  const back=!on&&mapFull.borrowed;
  mapFull.borrowed=on&&shell.desktop&&nativeApp&&!shell.fullscreen;
  paintFull();
  return mapFull.borrowed?setAppFull(true):back?setAppFull(false):fullTask;
}
function fullKey(key){
  if(key==='F11'){if(shell.desktop&&nativeApp)toggleAppFull();}
  else if(key==='Escape'){
    if(mapFull.on)setMapFull(false);
    else if(shell.fullscreen)setAppFull(false);
  }
}
// F11 arrives from viewport.js, which holds back all function keys.
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.repeat&&!e.isComposing&&!document.querySelector('dialog[open]')&&!$('gpsGate').classList.contains('visible'))fullKey('Escape');
});
async function windowAction(action){
  try{
    if(action==='hide'||action==='minimize'){
      stopTransmit();
      // macOS neither hides nor minimizes a full screen window before its animation has ended.
      if(shell.os==='macos'&&shell.fullscreen){
        mapFull.on=mapFull.borrowed=false;await setAppFull(false);
        await new Promise(done=>setTimeout(done,900));
      }
    }
    if(action==='toggle'&&shell.fullscreen){mapFull.borrowed=false;return void await setAppFull(false);}
    if(action==='drag'&&shell.fullscreen)return;
    if(shell.desktop&&nativeApp){
      const result=await invoke('shell_action',{action});
      if(action==='toggle'||action==='maximized')applySize(result);
    }
  }catch(e){toast(errorText(e),'error');}
}
function askToClose(){
  if(!shell.desktop||$('exitBox').open||quitting)return;
  $('exitQuestion').textContent='是否退出软件？';
  $('exitExplanation').textContent='选择“是”将断开连接并退出软件。选择“否”仅关闭窗口，软件继续在后台运行，可从系统托盘重新打开。';
  if(shell.os==='linux')$('exitExplanation').textContent+=' 如桌面不支持托盘点击，请再次启动程序恢复窗口。';
  $('exitNo').textContent='否，关闭窗口';
  $('exitYes').textContent='是，退出软件';
  $('exitBox').showModal();
}
async function quitApp(){
  if(quitting)return;
  quitting=true;clearTimeout(retryTimer);clearTimeout(ipRetry);
  try{
    await disconnectLink('退出软件');endCapture();
    clearGpsRuntime();
    await writing;await storage.flush();
  }finally{
    if(nativeApp){
      try{await invoke('shell_action',{action:'quit'});}
      catch(e){quitting=false;toast(errorText(e),'error');}
    }else window.close();
  }
}
function paintStartup(){
  document.documentElement.dataset.windowUi=shell.desktop?'desktop':'mobile';
  $('windowBar').hidden=!shell.desktop;
  if(!shell.desktop&&$('exitBox').open)$('exitBox').close();
  $('autoStart').disabled=!shell.desktop||typeof shell.autostart!=='boolean';
  $('autoStart').checked=!!shell.autostart&&shell.desktop;
  $('autoStartHint').textContent=!shell.desktop?'仅桌面系统支持登录时启动':$('autoStart').disabled?'无法读取系统启动项':'登录系统时启动 WavePilot';
  $('desktopLocation').hidden=!shell.desktop;
}
async function bindShell(){
  $('winMin').onclick=()=>windowAction('minimize');
  $('winMax').onclick=()=>windowAction('toggle');
  $('winFull').onclick=toggleAppFull;
  $('mapFull').onclick=()=>setMapFull(!mapFull.on);
  $('winClose').onclick=askToClose;
  $('dragSurface').ondblclick=()=>{if(shell.desktop)windowAction('toggle');};
  $('dragSurface').onmousedown=e=>{
    if(e.button===0&&e.detail===1&&nativeApp&&shell.desktop){e.preventDefault();windowAction('drag');}
  };
  $('exitCancel').onclick=()=>$('exitBox').close();
  $('exitNo').onclick=()=>{
    $('exitBox').close();
    windowAction('hide');
  };
  $('exitYes').onclick=async()=>{
    $('exitBox').close();
    if(shell.desktop)await quitApp();
  };
  $('autoStart').onchange=async()=>{
    const next=$('autoStart').checked;$('autoStart').disabled=true;
    try{
      shell.autostart=await invoke('set_autostart',{enabled:next});
      if(shell.autostart!==next)throw Error('系统未应用更改');
      toast(next?'已开启开机自启':'已关闭开机自启');
    }catch(e){toast('设置启动项失败 · '+errorText(e),'error');}
    finally{paintStartup();}
  };
  $('autoConnect').onchange=()=>{
    if(!$('autoConnect').checked&&pendingRecovery?.auto&&!pendingRecovery.established){cancelRecovery();if(shell.os==='android')void radioBackground('stop');updateConnectionUI();}
    persist();$('autoConnectHint').textContent=$('autoConnect').checked?'下次启动自动登录当前节点':'下次启动保持离线';
  };
  $('accountTgid').oninput=()=>{$('tgidInput').value=$('accountTgid').value;updateProtocolAdvancedSummary();};
  $('tgidInput').addEventListener('input',()=>{$('accountTgid').value=$('tgidInput').value;});
  $('accountEssid').addEventListener('change',()=>{syncCredentialVisibility();persist();});
  $('iaxUser').onchange=()=>{syncCredentialVisibility();persist();};
  $('forgetSecret').onclick=()=>saveNetworkSecret(true);
  if(nativeApp){
    try{
      shell=await invoke('shell_state');
      reception.init();
      applySize(shell.maximized);paintFull();syncCredentialVisibility();
      await window.__TAURI__.event.listen('shell-close',askToClose);
      await window.__TAURI__.event.listen('shell-quit',quitApp);
      await window.__TAURI__.event.listen('radio-link',e=>handleLink(e.payload));
      await initTray();
      if(shell.desktop)await window.__TAURI__.event.listen('shell-restored',()=>{
        if(shell.pinned)setPinned(true);
      });
      let resizeTimer;
      if(shell.desktop)window.addEventListener('resize',()=>{
        clearTimeout(resizeTimer);resizeTimer=setTimeout(async()=>{
          await fullTask;
          const full=await invoke('shell_action',{action:'is-fullscreen'}).catch(()=>shell.fullscreen);
          if(!!full!==!!shell.fullscreen){shell.fullscreen=!!full;if(!full)mapFull.borrowed=false;paintFull();}
          if(!full)windowAction('maximized');
        },100);
      });
    }catch(e){addError('窗口或事件初始化失败 · '+errorText(e));}
  }
  paintStartup();initPin();
}
function nodeConfig(){
  const host=selectedHost(),mode=$('modeSelect').value,auth=networkAuth();
  if(!host||!host.address||!(+host.port))throw Error('请从服务器列表选择节点，或手动添加节点');
  const callsign=$('accountCallsign').value.trim().toUpperCase(),dmrId=$('accountDmrId').value.trim();
  if(!callsign||['DEMO1','N0CALL'].includes(callsign))throw Error('请先在账户与身份中同步呼号');
  const target=$(mode==='NXDN'?'nxdnTarget':mode==='P25'?'p25Target':mode==='IAX'?'iaxNode':'tgidInput').value.trim();
  if(mode==='DMR'&&(!/^[1-9]\d{0,7}$/.test(dmrId)||Number(dmrId)>16777215||!/^[1-9]\d{0,7}$/.test(target)||+target>16777215))throw Error('请检查 DMR ID 和 TGID');
  const iaxUser=$('iaxUser').value.trim();
  if(mode==='IAX'&&!iaxUser)throw Error('请在高级参数中填写 IAX2 注册用户名');
  return {mode,iaxUser,name:host.name,host:host.address,port:+host.port,callsign,dmrId,essid:$('accountEssid').value,
    auth,profileUrl:$('profileUrl').value.trim(),module:$('moduleSelect').value,cc:+$('ccSelect').value,target,ipv6:$('ipv6Toggle').checked};
}
async function saveNetworkSecret(forget=false){
  if($('keyringRow').hidden)return true;
  const scope=credentialKey();
  if(!forget&&!$('rememberSecret').checked){
    ++credentialRead;
    const field=$(networkAuth()+'Password');
    $('keyringStatus').textContent=field?.value?'当前密码仅本次使用，重启后不会沿用新输入的密码':'未保存新密码，仅可使用此节点与身份下已有的凭据';
    return true;
  }
  try{
    const config=nodeConfig(),field=$(config.auth+'Password');
    if(!forget&&!field?.value){
      if(await invoke('has_secret',{config})!==true)throw Error('请先填写此节点的专用密码');
      if(scope===credentialKey())$('keyringStatus').textContent='沿用已保存的当前节点密码';
      return true;
    }
    ++credentialRead;
    const typed=field.value;
    await invoke('store_secret',{config,password:forget?null:typed});
    if(scope!==credentialKey()||field.value!==typed){
      toast('已处理原节点凭据，当前内容已更改，请重新核对','warn');return false;
    }
    field.value='';$('rememberSecret').checked=!forget;
    field.placeholder=forget?'请输入节点密码':'已加密保存，留空沿用';
    $('keyringStatus').textContent=forget?'已删除当前节点的密码':'已将当前节点的密码保存到本机加密配置库';
    return true;
  }catch(e){
    $('keyringStatus').textContent=errorText(e);toast(errorText(e),'error');return false;
  }
}
function showLinkHint(text){
  $('autoConnectHint').textContent=text;
  $('radioContext').textContent=text;
}
async function launchAfterAccess(){
  await bootReady;
  if(launchAttempted||quitting||$('gpsGate').classList.contains('visible'))return;
  launchAttempted=true;
  geoData.start();
  geography.identity();
  if(state.callsign&&state.dmrid)void refreshSavedIdentity();
  else await autoSyncRadioIdentity();
  if(quitting||accessRefused||$('gpsGate').classList.contains('visible'))return;
  autoCheckPluginsOnStartup();
  void modem.launch().then(()=>modem.running?rig.refresh():rig.launch());
  setTimeout(wavePilotUpdates.automatic,1500);
  refreshNetworkInfo();
  const mode=$('modeSelect').value;
  const refresh=checkDirectory(mode);
  if(!$('autoConnect').checked)return;
  if(!selectedHost()&&initialSelection&&refresh){
    await refresh;
    if(mode!==$('modeSelect').value||selectedHost()?.name!==initialSelection)return;
  }
  if(!connected&&!connecting&&$('autoConnect').checked)connectLink(true);
}
async function connectLink(auto,recovery=null){
  if(connected||connecting||quitting||stopping||$('gpsGate').classList.contains('visible'))return;
  cancelRecovery();
  if(!recovery)retries=0;
  let config;
  try{config=nodeConfig();}catch(e){
    showLinkHint(errorText(e));if(!auto)toast(errorText(e),'warn');return;
  }
  if(radioIdentityLookupBusy){showLinkHint('请等待登记信息同步完成');return;}
  if(!nativeApp){showLinkHint('请使用已安装的客户端');return;}
  linkProfile=JSON.stringify(config);
  recovering=!!recovery?.established;
  if(!navigator.onLine){
    scheduleRecovery({auto,profile:linkProfile,established:recovering},2000);return;
  }
  automatic=auto;persist();
  const token=linkToken=makeHistoryId('connection');
  connecting=true;updateConnectionUI();
  showLinkHint((auto?'正在自动连接 · ':'正在连接 · ')+config.name);
  addServerLog((recovery?'网络恢复重连':auto?'启动自动连接':'手动连接')+' · '+config.mode+' / '+config.name);
  loginTimer=setTimeout(()=>failLink('服务器登录超时',token),config.mode==='DMR'?38000:30000);
  try{
    const password=['DMR','IAX'].includes(config.mode)&&config.auth!=='none'?$(config.auth+'Password')?.value||null:null;
    if(shell.os==='android'||shell.os==='harmony'){
      await radioBackground('start');
      if(token!==linkToken)return;
    }
    if(shell.os==='ios'&&navigator.audioSession)try{navigator.audioSession.type='playback';}catch{}
    await invoke('start_link',{config:config.mode==='DMR'?{...config,alias:txAlias()}:config,password,token});
  }catch(e){failLink(errorText(e),token);}
}
async function failLink(reason,token){
  if(!token||token!==linkToken)return;
  const next={auto:automatic,established:connected||recovering,profile:linkProfile};
  const delays=next.established?[2000,5000,10000,20000,30000]:[5000,15000];
  const retry=transientLinkFailure(reason)&&retries<delays.length&&
    (next.established||(next.auto&&!reason.includes('已停止重试')));
  const stopped=disconnectLink(reason,false,retry);
  const generation=linkGeneration;
  await stopped;
  if(generation!==linkGeneration||quitting||accessRefused)return;
  addServerLog(reason,'ERROR');showLinkHint(reason);toast(reason,'error');
  if(retry&&(next.established||$('autoConnect').checked)){
    scheduleRecovery(next,delays[retries++]);
  }else if(retry&&shell.os==='android')void radioBackground('stop');
}
function handleLink({token,event,data={}}){
  if(!token||token!==linkToken||quitting)return;
  if(event==='rptl_repeat'&&connecting){
    addServerLog(`DMR RPTL · ${data.family} · UDP ${data.endpoint} · ${data.elapsedMs} ms 未收到登记确认，已在原端口补发一次`);
    showLinkHint('正在等待节点确认登记 · '+data.family);
    return;
  }
  if(event==='retry'&&connecting){
    const progress=`正在重试 ${data.attempt}/${data.total||3} · ${data.family}`;
    addServerLog(data.reason+' · '+progress+(data.endpoint?' · UDP '+data.endpoint:''),'WARN');
    showLinkHint(progress+' · '+$('radioHost').value);return;
  }
  if(event==='offline'){failLink(data.message||'服务器已断开',token);return;}
  if(event==='online'&&connecting){
    clearTimeout(loginTimer);connecting=false;connected=true;sessionStart=Date.now();retries=0;
    seenDmr.clear();lastHeardSnapshot=[];dmrReady=data.dmrAudio===true;relayReady=data.relay===true;
    try{resumeSpeaker();}catch{addSystem('系统音频输出暂不可用','WARN');}
    updateConnectionUI();showRadioFields(null);
    $('remoteCallsignDisplay').textContent='等待远端发言';$('remoteSpeakerState').textContent='监听中';
    $('lastUpdate').textContent='最后更新：'+now();
    createQsoSession();renderTgActivity();refreshNetworkInfo(selectedHost());
    const label='服务器已确认 · '+$('radioHost').value;
    addServerLog(label+(data.endpoint?` · ${data.family} · UDP ${data.endpoint} · 握手 ${data.elapsedMs} ms`:''));
    showLinkHint(label);reception.online();
    return;
  }
  if(!connected)return;
  if(event==='alias'){
    const m=normalizeStationMeta(data);
    const seg=qsoSegments.find(s=>s.direction==='RX'&&s.sessionId===activeQsoSession?.id&&
      m.streamId&&s.streamId===m.streamId&&s.sourceId===m.sourceId);
    // The alias names the station even if the directory cannot be reached.
    const heard=/^\s*([A-Z0-9]{1,2}\d[A-Z]{1,4})\b/i.exec(m.talkerAlias||'')?.[1].toUpperCase();
    if(seg&&heard&&qsoParticipantMap.get(seg.participantKey)?.callsign==='未知台')
      updateParticipantMetadata({sourceId:m.sourceId,streamId:m.streamId,callsign:heard});
    if(seg&&m.talkerAlias&&seg.alias?.split(' · ')[0]!==m.talkerAlias){
      routeDetails(seg,m);
      if($('liveFields').dataset.segment===seg.id)displayRoute(seg);
      persistHistoryRecord('qso-segment',seg).catch(console.warn);refreshQsoViews();
    }
    return;
  }
  if(event==='tx-report'){
    const seg=activeQsoSegment;
    if(seg?.direction!=='TX')return;
    if(data.position&&(!seg.positionSent||data.source&&seg.positionSource!==data.source)){seg.positionSent=true;seg.positionSource=data.source||'';showOwnReport(seg);}
    const alias=String(data.talkerAlias||'').trim();
    if(alias&&seg.alias!==alias){
      seg.alias=alias;
      if($('liveFields').dataset.segment===seg.id)displayRoute(seg);
      refreshQsoViews();
    }
    return;
  }
  if(event==='tx-pcm'){recordAudio('TX',data.samples);return;}
  if(['position','gps','location'].includes(event)){
    const m=normalizeStationMeta(data);
    const seg=activeQsoSegment;
    // Many radios repeat identical GPS blocks throughout the same transmission.
    if(event==='position'&&m.lat!=null&&!m.liveQth&&seg?.direction==='RX'&&
       seg.sourceId===m.sourceId&&seg.streamId===m.streamId&&!m.deviceModel&&!m.callsign&&
       seg.remoteFix===coordinates(m,'对方定位 WGS84',m.accuracy))return;
    if(m.sourceId||m.streamId||m.callsign||!capture)updateParticipantMetadata(m);
    return;
  }
  if(event==='pcm'){
    recordAudio('RX',data.samples);
    if(!data.nativePlayback)playDmr(data);
    else if(!document.hidden&&!capture&&$('swrxToggle').checked){
      rxMeter=measureLevel(data.samples,1/32768);rxTime=performance.now();wakeWave();
    }
    reception.audio(data);
    return;
  }
  if(event==='tx'){
    if(data.rf)modem.adopt(data);else rig.adopt();
    // A handheld may carry another operator's ID.
    const callsign=!data.rf?state.callsign:!data.sourceId?data.callsign||state.callsign:String(data.sourceId)===String(state.dmrid)?state.callsign:'ID '+data.sourceId;
    if(capture){WavePilotRadioEvents.onTxStart({...data,callsign});hearDmr('tx',{...data,callsign});}
    return;
  }
  if(event==='tx-end'){if(capture?.rf)capture.closed=true;if(transmitting||capture?.rf)stopTransmit();return;}
  if(event==='rx')reception.incoming(data);
  if(['rx','frame','end'].includes(event))hearDmr(event,data);
  if(capture&&['rx','frame','end'].includes(event))return;
  const starts=event==='rx'||(event==='frame'&&!activeQsoSegment&&!transmitting);
  if(starts){
    beginRxTalkspurt(data);paintDmr();
    identifyCaller(data,token);
  }
  if(event==='frame'){
    // Location metadata may omit the gateway/destination fields of a voice
    // counter. Match it by station and stream before applying the stricter UI filter.
    if(!starts&&(reportedCoords(data)||reportAddress(data)))updateParticipantMetadata(data);
    const seg=activeQsoSegment;
    if(seg?.direction!=='RX'||seg.streamId!==String(data.streamId)||seg.sourceId!==String(data.sourceId)
      ||seg.destinationId!==String(data.destinationId)||seg.gatewayId!==String(data.gatewayId))return;
    const rec=recentStations.get(seg.participantKey);
    if(rec)rec.last=Date.now();
    if(!data.info)return;
    // Update the live counter without a database write or a new log entry per packet.
    seg.info=String(data.info);
    if($('liveFields').dataset.segment===seg.id)$('remoteInfo').textContent=seg.info;
    if((currentPage==='qso'||$('qsoTalkTimeline'))&&Date.now()-(handleLink.lastPaint||0)>500){
      handleLink.lastPaint=Date.now();
      for(const field of document.querySelectorAll('.radio-fields[data-live]')){
        if(field.dataset.live===seg.id)field.lastElementChild.lastElementChild.textContent=radioValues(seg)[3];
      }
    }
  }
  if(event==='end'){enqueueRx('end');endRxTalkspurt(data);paintDmr();}
}
// Cache a RadioID answer for a short time, never for the lifetime of the app.
// Include relay lookups so aliases and source IDs share the same refresh policy.
const callerCache=new Map(),directoryLifetime=5*60*1000;
function directoryEntry(key,force=false){
  const old=callerCache.get(key);
  if(old&&(old.pending||(!force&&Date.now()<old.until)))return old;
  if(callerCache.size>=250&&!old)callerCache.delete(callerCache.keys().next().value);
  const entry={pending:true,until:Infinity};
  callerCache.set(key,entry);
  let missing=false;
  entry.promise=bounded(invoke('lookup_radioid_user',{query:key,useSaved:false}),12000)
    .catch(e=>{missing=/没有返回|未找到/.test(errorText(e));return null;}).then(user=>{
      if(key!==String(user?.dmrId)&&key!==String(user?.callsign||'').toUpperCase())user=null;
      entry.pending=false;entry.failed=!user;
      // A timeout is worth another try while the station is still talking.
      entry.failures=user||missing?0:(old?.failures||0)+1;
      entry.until=Date.now()+(user?directoryLifetime:[60000,5000,15000][entry.failures]||60000);
      return user;
    });
  return entry;
}
async function resolveCaller(id,token,force=false){
  const key=String(id),rec=recentStations.get(key);
  if(!/^\d{6,8}$/.test(key)||!nativeApp||!rec||!navigator.onLine)return;
  const before=knownPlace(rec.person);
  const entry=directoryEntry(key,force);
  rec.checkDirectoryAt=Infinity;
  const station=await entry.promise;
  if(!connected||token!==linkToken||recentStations.get(key)!==rec||callerCache.get(key)!==entry)return;
  rec.checkDirectoryAt=entry.until;
  if(!station&&displayedStation===key){
    if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    syncStationLegend();
  }
  if(!station||String(station.dmrId)!==key||(!force&&rec.lastDirectory===entry))return;
  if(seenDmr.has(key))seenDmr.get(key).callsign=station.callsign;
  // A newer address delivered by the stream while lookup was pending wins.
  let qth=knownPlace({registeredQth:station.qth});
  if(before!==knownPlace(rec.person))qth='';
  else if(qth)rec.directoryQth=qth;
  else if(station.qth===''&&before&&before===rec.directoryQth){
    qth='未收录';rec.directoryQth='';
  }
  rec.lastDirectory=entry;
  updateParticipantMetadata({sourceId:key,callsign:station.callsign,displayName:station.name||'',registeredQth:qth});
}
async function disconnectLink(reason='已断开连接',log=true,keepBackground=false){
  if(!keepBackground&&shell.os==='android')void radioBackground('stop');
  clearTimeout(loginTimer);cancelRecovery();recovering=false;
  if(!connected&&!connecting&&!linkToken){updateConnectionUI();showLinkHint(reason);return;}
  stopTransmit('disconnect');closeDmr();reception.reset();seenDmr.clear();lastHeardSnapshot=[];
  linkToken='';automatic=false;stopping=true;
  connected=false;connecting=false;sessionStart=null;
  finishQsoSession(reason);showRadioFields(null);
  $('remoteCallsignDisplay').textContent='等待对方呼号';$('remoteSpeakerState').textContent='已结束';
  $('remoteAddressDisplay').textContent='等待接收';$('remoteGpsDisplay').textContent='等待对方上报';
  $('remoteIpDisplay').textContent='协议未提供';
  clearStations();$('peerModel').textContent='协议未提供';peerAccess.reset();mapRemotePosition=null;mapAutoFit=true;refreshWeatherSummary();renderStationMap();
  updateConnectionUI();renderTgActivity();renderSessionParticipants();
  if(log)addServerLog(reason);
  showLinkHint(reason);
  try{if(nativeApp)await invoke('stop_link');}catch(e){addError(errorText(e));}
  finally{stopping=false;}
}
async function startAccessCheck(){
  lockGate(true);
  if(shell.os==='android'&&!window.WaveAccess){
    await bounded(legacyAndroidBridge,4500).catch(()=>{});
    if(androidDevice())void loadDeviceResources();
  }
  $('backgroundSettings').hidden=shell.os!=='android'||!androidDevice();
  $('backgroundSettings').onclick=async()=>{
    $('accessHelp').textContent='连接电台后会启动后台接收服务。若锁屏后仍断开，请在系统的应用电量设置中允许频航 WavePilot 后台运行，并关闭对此应用的省电限制。';
    try{await phoneCommand('backgroundSettings');}catch{toast('请在系统设置中打开应用详情 → 电池 → 允许后台运行','warn');}
  };
  $('refreshInputs').hidden=shell.os!=='windows'&&!androidDevice();
  $('restoreFolder').hidden=!shell.desktop;
  void findAi();
  $('recordPath').readOnly=!shell.desktop;
  if(!shell.desktop)$('recordPath').value='Recordings/';
  const fresh=!approvedDevice();
  if(fresh){
    try{if(!await requestDevicePermissions())return;}
    catch{showPermissionGateError('无法完成授权或保存授权记录，请退出后重新启动');return;}
  }
  const allowed=await initGpsGate();
  if(accessRefused||quitting)return;
  if(fresh){await requestGps();return;}
  if(!nativeApp||!allowed||storage.getItem('wp-access-completed')!=='2'||(!state.callsign&&!state.identityLookupQuery))return;
  const ready=()=>{
    if(!$('allowGps').disabled&&$('gpsGate').classList.contains('visible')&&!quitting)requestGps();
  };
  if(!navigator.onLine){window.addEventListener('online',ready,{once:true});return;}
  ready();
}
function init(){
  restoreForm();fillRadioHosts();
  restoring=false;syncCredentialVisibility();renderServers();renderQso();renderTgActivity();renderLogs();
  syncUi();initClock();bindEvents();refreshWeatherSummary();loadDeviceResources();renderLocationPageDefaults();
  renderNetworkInfo();
  $('directIPv6').onclick=()=>refreshPublicIp(true,true);
  window.addEventListener('focus',()=>{if(launchAttempted&&!quitting&&navigator.onLine)refreshPublicIp();});
  $('refreshPublicIp').onclick=()=>refreshPublicIp(true);
  window.addEventListener('online',()=>{if(launchAttempted)refreshPublicIp(true);});
  updateProxy.init();initWave();initStationMap();databases.init();rig.init();modem.init();
  $('shareCoarseToggle').onchange=()=>{persist();paintTxPosition();};
  $('accessToggle').onchange=persist;
  $('aliasNote').oninput=$('aliasText').oninput=paintAlias;
  $('aliasToggle').onchange=$('aliasText').onchange=$('aliasStyle').onchange=$('aliasNote').onchange=()=>{
    persist();paintAlias();
    if(connected&&$('modeSelect').value==='DMR')toast('空中别名将在重新连接后生效');
  };
  const cached=!!(state.callsign&&state.dmrid);
  if(cached){
    $('identityNameDisplay').textContent=state.identityName||state.callsign;
    $('identityQthDisplay').textContent=$('profileLocation').value=state.registeredQth||'待联网核对';
    $('identityUpdatedDisplay').textContent=state.identityUpdatedAt||'本机记录';
    $('radioIdSourceState').textContent='已从配置库恢复';
    $('identityLookupQuery').value=state.callsign;
    updateOperatorCards();
  }
  const platformReady=bindShell();bootReady=Promise.all([platformReady,bindNetworkEvents(),loadHistoryData()]);
  wavePilotUpdates.init();platformReady.then(startAccessCheck);
}
async function bootStorage(){
  const gate=$('vaultGate');
  if(!gate.open)gate.showModal();
  gate.oncancel=e=>e.preventDefault();
  $('vaultRetryRow').hidden=true;
  $('vaultHeading').textContent='正在打开加密数据库';
  $('vaultMessage').textContent='首次升级将导入本机配置、通联记录和日志，请稍候。';
  try{
    if(!nativeApp)throw Error('请从安装的 WavePilot 客户端启动');
    await storage.open();
    reception.remember();
    restoreSettings();
  }catch(e){
    $('vaultHeading').textContent='未能打开或迁移本机数据';
    $('vaultMessage').textContent=errorText(e)+'。已停止启动，不会切换到明文存储。请确认系统凭据可用，并关闭其他旧版窗口。';
    $('vaultRetryRow').hidden=false;
    $('vaultRetry').onclick=bootStorage;
    $('vaultExit').onclick=()=>nativeApp?invoke('shell_action',{action:'quit'}):window.close();
    return;
  }
  gate.close();
  init();
}
bootStorage();

async function refreshSavedIdentity(){
  const id=state.dmrid,call=state.callsign;
  try{
    const data=await invoke('lookup_radioid_user',{query:String(id),useSaved:storage.credentials.radioid});
    if(!data||state.callsign!==call||state.dmrid!==id||data.callsign!==call||String(data.dmrId)!==String(id))return;
    state.identityName=data.name||state.identityName;state.registeredQth=data.qth||state.registeredQth;
    state.identityUpdatedAt=dateTime();
    $('identityNameDisplay').textContent=state.identityName||call;
    $('identityQthDisplay').textContent=$('profileLocation').value=state.registeredQth||'未提供';
    geography.identity();
    $('identityUpdatedDisplay').textContent=state.identityUpdatedAt;
    $('radioIdSourceState').textContent='已联网核对';
    await persist();
  }catch{$('radioIdSourceState').textContent='使用本机缓存';}
  if(state.callsign===call)await lookupBrandMeisterProfile(true);
}

// A gateway ID can be the receiving hotspot. Preserve the actual source, any
// declared upstream identity, and the on-air alias as distinct pieces of evidence.
function routeText(seg){
  return [seg?.origin&&'上游台 · '+seg.origin,seg?.alias&&'空中别名 · '+seg.alias,
    seg?.gateway&&'网关 · '+seg.gateway].filter(Boolean).join(' / ');
}
function displayRoute(seg){
  const el=$('remoteRoute'),text=routeText(seg);
  el.textContent=text;el.hidden=!text;
}
function routeDetails(seg,m){
  if(!seg||seg.direction!=='RX'||activeQsoSession?.mode!=='DMR')return;
  const clean=v=>typeof v==='string'?v.trim().slice(0,120):'';
  const call=/\b([A-Z0-9]{1,3}\d[A-Z]{1,4})\b/i;
  const alias=clean(m.talkerAlias);
  const upstream=clean(m.originalCallsign||m.originCallsign||m.upstreamCallsign);
  const gateway=clean(m.gatewayCallsign||m.repeaterCallsign);
  const id=String(m.gatewayId||''),base=/^\d{9}$/.test(id)?id.slice(0,7):id;
  function set(field,value,query,prefixes){
    let qth='',fix;
    for(const prefix of prefixes){
      const location=m[prefix+'Location']||m[prefix+'Position']||m[prefix+'Gps'];
      qth=qth||reportedArea(m[prefix+'Qth']||m[prefix+'Address']||location?.address||location);
      fix=fix||reportedCoords({lat:m[prefix+'Lat']??m[prefix+'Latitude'],
        lon:m[prefix+'Lon']??m[prefix+'Longitude']??m[prefix+'Lng'],location,liveQth:m[prefix+'Qth']});
    }
    geography.route(seg,field,value,query,qth,fix);
  }
  if(upstream)set('origin',[upstream,clean(m.originalName)].filter(Boolean).join(' · '),upstream.match(call)?.[1],['original','origin','upstream']);
  if(alias)set('alias',alias,alias.match(call)?.[1],['alias']);
  if(gateway)set('gateway',gateway,gateway.match(call)?.[1],['gateway','repeater']);
  else if(/^\d{7}$/.test(base)&&base!==String(activeQsoSession.localDmrId)&&base!==seg.sourceId&&!seg.gateway)
    set('gateway',id,base,['gateway','repeater']);
}
