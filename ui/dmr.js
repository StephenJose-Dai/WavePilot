'use strict';
// Only the native DMR worker can acknowledge a transmission.
let relayReady=false,dmrReady=false, capture=null, speaker=null, cursor=0;
let inputProblem='',inputSerial=0,speakerFound=false,selectedRedirect='';
$('captureDevice').addEventListener('change',()=>{
  selectedRedirect=$('captureDevice').selectedOptions[0]?.dataset.redirected==='1'?$('captureDevice').value:'';
  if(shell.os==='windows')void syncMicInputs();
  paintDmr();
});
const remoteAudio=label=>/remote audio|remote desktop|remote sound|远程音频|遠端音訊|遠端音效|远程桌面|遠端桌面|\brdp\b|anydesk|teamviewer|rustdesk|todesk|向日葵|sunlogin|splashtop|parsec|citrix|vmware virtual microphone/i.test(label||'');
const nativeLabel=s=>s.toLowerCase().replace(/\s*\([\da-f]{4}:[\da-f]{4}\)$/i,'').trim();
function winInput(op,c){
  if(androidDevice())return phoneCommand(op,{session:c?.nativeId,device:c?.device,
    ...(op==='start'?{agc:$('agcToggle').checked,noise:$('noiseSuppression').checked,echo:$('echoCancellation').checked}:{})});
  return invoke(shell.os==='harmony'?'mic':'windows_input',{op,id:c?.nativeId||'',device:c?.device||'',token:c?.args.token||''});
}
function syncOutputs(devices){
  const box=$('playbackDevice'),Context=window.AudioContext||window.webkitAudioContext;
  const pickable=shell.desktop&&typeof Context?.prototype?.setSinkId==='function';
  const wanted=box.value||state.playbackDevice||'';
  const choices=[new Option('系统默认扬声器','')];
  if(pickable)for(const output of devices){
    if(output.kind!=='audiooutput'||!output.deviceId||['default','communications'].includes(output.deviceId))continue;
    if(!choices.some(o=>o.value===output.deviceId))choices.push(new Option(output.label||'音频输出 '+choices.length,output.deviceId));
  }
  box.replaceChildren(...choices);
  box.disabled=choices.length===1;
  box.value=choices.find(o=>o.value===wanted||o.text===wanted)?.value||'';
  if(speaker&&speaker.state!=='closed'&&pickable&&speaker.sinkId!==box.value)void useOutput(speaker);
}
async function useOutput(ctx){
  if(!ctx||ctx.state==='closed'||typeof ctx.setSinkId!=='function'||!shell.desktop)return;
  const box=$('playbackDevice'),id=box.value;
  if(ctx.sinkId===id)return;
  try{await ctx.setSinkId(id);}
  catch{
    if(ctx!==speaker||box.value!==id)return;
    box.value='';
    try{
      await ctx.setSinkId('');
      addSystem('所选扬声器已不可用，已切换系统默认输出','WARN');
    }catch{addSystem('无法打开音频输出，请检查系统扬声器和远程桌面音频设置','WARN');}
  }
}
$('playbackDevice').addEventListener('change',()=>{
  persist();
  if(speaker)void useOutput(speaker);
  resumeSpeaker(true);
});
function wakeOutput(){
  if(connected&&dmrReady&&!document.hidden&&!capture){
    try{resumeSpeaker();}catch{addSystem('无法恢复扬声器','WARN');}
  }
}
document.addEventListener('visibilitychange',wakeOutput);
window.addEventListener('focus',wakeOutput);
async function syncMicInputs(){
  const serial=++inputSerial,box=$('captureDevice');
  const [devices,native]=await Promise.all([
    bounded(Promise.resolve().then(()=>navigator.mediaDevices.enumerateDevices()),3500).catch(()=>[]),
    shell.os==='windows'||androidDevice()?bounded(winInput('list'),3500).catch(()=>[]):[]
  ]);
  if(serial!==inputSerial)return true;
  syncOutputs(devices);
  speakerFound=devices.some(d=>d.kind==='audiooutput');
  setPermissionRow('speaker',speakerFound?'可用':'应用已允许 · 系统管理');
  const web=devices.filter(d=>d.kind==='audioinput');
  const nativeInputs=Array.isArray(native)?native.filter(d=>d.deviceId?.startsWith('wasapi:')&&d.label):[];
  if(androidDevice()){
    const choices=Array.isArray(native)?native.filter(d=>d.deviceId?.startsWith('android:')):[];
    const selected=box.value||state.captureDevice;
    // Some vendor ROMs hide all input labels until the first AudioRecord opens.
    box.replaceChildren(...(choices.length?choices.map((d,i)=>new Option('本机 · '+d.label+(i?' ('+(i+1)+')':''),d.deviceId)):
      [new Option('本机 · 系统默认麦克风','android:auto')]));
    if(choices.some(d=>d.deviceId===selected))box.value=selected;
    inputProblem='';$('inputHelp').hidden=true;
    $('deviceStatus').textContent='当前输入 · '+box.selectedOptions[0].textContent;
    paintDmr();
    if(currentPage==='permissions')void refreshAccess();
    return false;
  }
  const named=web.filter(d=>d.deviceId&&d.label&&!['communications','default'].includes(d.deviceId));
  const choices=[...named];
  // Preserve independent endpoints with identical labels, but merge WebView /
  // WASAPI representations of the same device. Keep its native ID for fallback.
  const fallback=new Map();
  for(const d of nativeInputs){
    const match=named.find(x=>!fallback.has(x.deviceId)&&nativeLabel(x.label)===nativeLabel(d.label));
    if(match)fallback.set(match.deviceId,d.deviceId);
    else choices.push(d);
  }
  const local=choices.filter(d=>!remoteAudio(d.label));
  const remote=choices.filter(d=>remoteAudio(d.label));
  if(!remote.length){
    const alias=web.find(d=>d.deviceId&&remoteAudio(d.label));
    if(alias)remote.push(alias);
  }
  if(!local.length){
    const alias=web.find(d=>d.deviceId&&d.label&&!remoteAudio(d.label));
    if(alias)local.push(alias);
  }
  if(!local.length&&!remote.length&&web.length){
    const alias=web.find(d=>d.label)||web[0];
    local.push({deviceId:alias.deviceId||'',label:alias.label||'系统默认麦克风'});
  }
  const selected=box.value||state.captureDevice,options=[];
  for(const d of [...local,...remote]){
    const redirected=remote.includes(d);
    const option=new Option((redirected?'远程桌面输入 · ':'本机 · ')+d.label,d.deviceId);
    if(redirected)option.dataset.redirected='1';
    if(fallback.has(d.deviceId))option.dataset.fallback=fallback.get(d.deviceId);
    options.push(option);
  }
  if(!local.length)options.unshift(new Option(remote.length?'请选择远程桌面输入':'未检测到输入设备',''));
  box.replaceChildren(...options);
  if(!remote.some(d=>d.deviceId===selectedRedirect))selectedRedirect='';
  if(selectedRedirect)box.value=selectedRedirect;
  else if(local.some(d=>d.deviceId===selected))box.value=selected;
  inputProblem=local.length||selectedRedirect?'':remote.length?'请在音频与设备中选择远程桌面输入':
    shell.remoteSession?'远程会话未提供可用麦克风，请检查主机声音设置和音频重定向':'未检测到麦克风，请检查声音输入';
  $('deviceStatus').textContent=inputProblem||('当前输入 · '+box.selectedOptions[0].textContent);
  $('inputHelp').hidden=!inputProblem&&!remote.length&&!shell.remoteSession;
  $('inputAdvice').textContent=(remote.length||shell.remoteSession)?
    '优先使用运行 WavePilot 的主机麦克风。若其未出现在本会话中，请检查主机的声音输入。使用控制端麦克风需在远程桌面连接 → 本地资源 → 远程音频设置中选择“从这台计算机录制”，重新连接后在此选择。':inputProblem;
  paintDmr();
  if(currentPage==='permissions')void refreshAccess();
  return !!(remote.length&&!local.length&&!selectedRedirect);
}
$('refreshInputs').onclick=()=>syncMicInputs();
window.addEventListener('focus',()=>{
  if(shell.os==='windows'&&!$('gpsGate').classList.contains('visible')&&!capture)void syncMicInputs();
});
$('soundSettings').onclick=()=>invoke('device_access',{kind:'sound-settings',request:true})
  .catch(()=>toast('请检查 Windows 设置 → 系统 → 声音 → 输入','warn'));
navigator.mediaDevices?.addEventListener?.('devicechange',()=>{
  if($('gpsGate').classList.contains('visible')||capture)return;
  if(shell.os==='windows'||androidDevice())void syncMicInputs();
  else if(shell.desktop)navigator.mediaDevices.enumerateDevices().then(syncOutputs).catch(()=>{});
  wakeOutput();
});
function measureLevel(samples,scale=1){
  let sum=0;
  for(const x of samples)sum+=x*x;
  return Math.min(1,Math.sqrt(sum/samples.length)*scale*3);
}
function paintDmr(){
  // Loaded after this file, which paints once while the page is being set up.
  const rigRunning=!!window.rigGateway?.running;
  window.rigGateway?.paint();window.modemGateway?.paint();
  $('micStatus').textContent=(capture?.stream||capture?.nativeLive)?'采音中':'未采音';
  // A virtual cable is silent unless other software plays into it.
  $('captureHint').hidden=!/\bCABLE\b|VB-Audio|Voicemeeter|Virtual Audio Cable|虚拟声卡/i.test($('captureDevice').selectedOptions[0]?.textContent||'');
  $('audioPermissionStatus').textContent=(capture?.stream||capture?.nativeLive)?'正在发射采音':rigRunning?'手台热点正在监听所选输入':'仅点击开始发射时采音';
  const b=$('pttButton'),ready=connected&&dmrReady&&!quitting;
  const active=!!capture||transmitting;
  const enabled=ready&&$('swtxToggle').checked;
  b.disabled=!active&&!enabled;
  b.querySelector('b').textContent=active?'结束发射':enabled?'开始发射':'暂未启用发射';
  b.querySelector('small').textContent=active?'STOP TX':enabled?'CLICK TO TRANSMIT':'PTT';
  if(capture?.tail)b.querySelector('b').textContent='正在送出最后一句';
  $('txReady').textContent=capture?.tail?'即将结束':transmitting?'发射中':capture?'准备中':!connected?'待机':b.disabled?'监听中':inputProblem?'检查输入':'可以发射';
  $('pttInstructionStart').textContent=active?'再次点击结束发射':!connected?'请先连接 DMR 节点':!dmrReady?'此协议仅支持监听':!enabled?'请打开高级参数中的 SWTX':'点击开始发射';
  $('pttInstructionStop').textContent=capture?.rf?'手台正在讲话':active?'收起窗口将停止发射':ready?(inputProblem||'使用所选麦克风和内置声码器'):'';
  if(ready){
    $('sessionStateLabel').textContent=transmitting?'正在发射':'已连接 · DMR';
    $('voiceStateText').textContent=transmitting?'本机发射':$('swrxToggle').checked?'DMR 语音接收':'SWRX 已关闭';
    $('vocoderStatus').textContent='内置 DMR';
  }
}
let rxNode=null,openingRx=false,resumingRx=null;
const rxQueue=[],scheduledRx=new Set();
let lastBufferGap=-Infinity;
const rxLimiter=new voiceDsp.Limiter();
function resetPlayback(){
  rxLimiter.gain=1;
  rxQueue.length=0;
  rxNode?.port.postMessage('reset');
  for(const src of scheduledRx)try{src.stop();}catch{}
  scheduledRx.clear();cursor=0;rxMeter=0;lastBufferGap=-Infinity;
}
function flushRx(){
  if(openingRx||speaker?.state!=='running')return;
  if(rxQueue.length){
    for(const packet of rxQueue.splice(0))enqueueRx(packet);
    paintDmr();
  }
}
function resumeSpeaker(gesture=false){
  if(!connected||!dmrReady||!$('swrxToggle').checked)return;
  if(speaker?.state==='closed'){
    rxNode=null;openingRx=false;resumingRx=null;speaker=null;cursor=0;
  }
  if(!speaker){
    const ctx=speaker=new (window.AudioContext||window.webkitAudioContext)();
    void useOutput(ctx);
    ctx.onstatechange=()=>{if(ctx===speaker)flushRx();};
    if(ctx.audioWorklet&&window.AudioWorkletNode){
      openingRx=true;
      let timeout;
      Promise.race([
        ctx.audioWorklet.addModule('rx-worklet.js'),
        new Promise((_,reject)=>{timeout=setTimeout(reject,1000);})
      ]).then(()=>{
        if(ctx!==speaker)return;
        const node=new AudioWorkletNode(ctx,'wp-dmr-rx',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]});
        node.onprocessorerror=()=>{
          if(rxNode!==node)return;
          node.disconnect();rxNode=null;cursor=0;
          addSystem('音频工作线程中断，已切换兼容播放','WARN');
        };
        node.connect(ctx.destination);rxNode=node;
      }).catch(()=>{if(ctx===speaker)addSystem('音频工作线程不可用，启用兼容播放','WARN');})
        .finally(()=>{
          clearTimeout(timeout);
          if(ctx!==speaker)return;
          openingRx=false;
          flushRx();
        });
    }
  }
  if(['suspended','interrupted'].includes(speaker.state)){
    const ctx=speaker;
    if(resumingRx===ctx&&!gesture)return;
    resumingRx=ctx;
    ctx.resume().then(()=>{if(ctx===speaker)flushRx();}).catch(()=>{})
      .finally(()=>{if(resumingRx===ctx)resumingRx=null;});
  }else if(rxQueue.length)flushRx();
}
function enqueueRx(packet){
  if(!speaker)return;
  if(openingRx||speaker.state!=='running'){
    if(rxQueue.length>=25)rxQueue.shift();
    rxQueue.push(packet);return;
  }
  if(rxNode){rxNode.port.postMessage(packet);return;}
  if(packet==='end'){lastBufferGap=-Infinity;return;}
  const t=speaker.currentTime;
  if(!cursor||t-cursor>0.4){cursor=t+0.24;lastBufferGap=-Infinity;}
  else if(cursor<t+0.005){
    // One small gap needs little latency. Repeated gaps need a fresh reserve.
    cursor=t+(t-lastBufferGap<3?0.18:0.025);
    lastBufferGap=t;
  }
  if(cursor>t+1.5)return;
  const src=speaker.createBufferSource();
  src.buffer=speaker.createBuffer(1,480,8000);
  src.buffer.getChannelData(0).set(packet);
  src.connect(speaker.destination);
  scheduledRx.add(src);
  src.onended=()=>scheduledRx.delete(src);
  src.start(cursor);cursor+=0.06;
}
function playDmr(data){
  if(capture||!$('swrxToggle').checked||data.samples?.length!==480)return;
  try{resumeSpeaker();}catch{
    $('voiceStateText').textContent='无法打开系统音频输出';
    return;
  }
  if(!speaker)return;
  if(speaker.state!=='running')$('voiceStateText').textContent='点击界面启用声音';
  const volume=Number($('outputVolume').value)/100;
  const dest=rxLimiter.process(Float32Array.from(data.samples,v=>v*volume*2/32768));
  rxMeter=measureLevel(dest);rxTime=performance.now();wakeWave();
  enqueueRx(dest);
}
async function finishTx(args,rest){
  try{for(const pcm of rest)await bounded(invoke('dmr_pcm',{...args,pcm}),1500);}catch{}
  invoke('dmr_pcm',{...args,pcm:[]}).catch(()=>{});
}
function endCapture(){
  const c=capture;capture=null;txMeter=0;wakeWave();
  c?.ai?.close();
  if(shell.os==='ios'&&navigator.audioSession)try{navigator.audioSession.type='playback';}catch{}
  if(!c)return;
  if(c.chain?.changer)rememberVoice();
  if(c.rf&&c.closed){paintDmr();return;}
  if(c.modem)invoke('modem_interrupt').catch(()=>{});
  else if(c.rf)invoke('rig_action',{op:'interrupt'}).catch(()=>{});
  const rest=c.ai?[]:c.frames?.splice(0)||[];
  // The voice changer answers a tenth of a second late. Let it finish the word.
  if(c.frames&&c.chain?.changer)for(let i=0;i<2;i++)rest.push(c.chain.process(new Float32Array(480)));
  closeTap(c.proc);
  c.source?.disconnect();c.stream?.getTracks().forEach(t=>t.stop());
  if(c.nativeId)winInput('stop',c).catch(()=>{});
  c.context?.close().catch(()=>{});
  void finishTx(c.args,rest);
  paintDmr();
}
function closeDmr(){
  dmrReady=relayReady=false;endCapture();resetPlayback();rxNode=null;openingRx=false;resumingRx=null;speaker?.close().catch(()=>{});speaker=null;cursor=0;
}
// A desktop rarely moves, and Windows may keep returning the same fix for minutes.
const positionLifetime=()=>shell.desktop?600000:120000;
// Why the next transmission cannot carry a position. Empty means it will.
function positionBlock(){
  if(!$('locationBroadcastToggle').checked)return '位置共享已关闭';
  if(hostStatus)return '等待主机定位';
  if(waitingForFix||!state.gpsMode||![state.gpsLat,state.gpsLon].every(Number.isFinite)||
    Math.abs(state.gpsLat)>90||Math.abs(state.gpsLon)>180)return '尚未取得定位';
  if(coarseFix()){
    if(!$('shareCoarseToggle').checked)return '仅有大致位置，未开启共享';
    if(state.gpsMode==='ip')return '';
  }
  if(!(gpsAccuracy>0))return '尚未取得定位';
  const age=fixAge();
  return age>=-5000&&age<=positionLifetime()?'':'定位已过期，正在重新获取';
}
function txPosition(){
  if(positionBlock())return null;
  // An IP lookup has no error radius. Report the city-size class.
  const radius=state.gpsMode==='ip'?50000:gpsAccuracy;
  return [state.gpsLat,state.gpsLon,Math.min(200000,coarseFix()?Math.max(501,radius):radius)];
}
let lastPositionBlock='';
function paintTxPosition(){
  const reason=positionBlock();
  $('txPositionState').textContent=reason?'发射时不会附带位置 · '+reason:'发射时附带'+(coarseFix()?'大致':'本机')+'位置 · '+fixQuality();
  $('txPositionState').dataset.blocked=String(!!reason);
}
function notePositionBlock(){
  const reason=positionBlock();
  if(reason&&reason!==lastPositionBlock)addSystem('本次发射未附带位置 · '+reason,'WARN');
  lastPositionBlock=reason;
}
// The air interface carries 27 bytes. A Chinese character takes three.
const aliasLimit=27,aliasBytes=text=>new TextEncoder().encode(text).length;
function cutAlias(text){
  let out='';
  for(const c of text.trim()){if(aliasBytes(out+c)>aliasLimit)break;out+=c;}
  return out.trim();
}
// What goes on air: callsign, optional note and registered name, or own text.
// The callsign and note come first, a name that does not fit loses whole words.
function buildAlias(){
  const style=$('aliasStyle').value;
  if(style==='custom')return cutAlias($('aliasText').value);
  const head=[$('accountCallsign').value.trim().toUpperCase(),style==='note'&&$('aliasNote').value.trim()].filter(Boolean).join(' ');
  const name=String(state.identityName||'').trim().split(/\s+/).filter(Boolean);
  while(name.length&&aliasBytes([head,...name].join(' '))>aliasLimit)name.pop();
  return cutAlias([head,...name].filter(Boolean).join(' '));
}
function txAlias(){return $('aliasToggle').checked?buildAlias():'';}
function paintAlias(){
  const style=$('aliasStyle').value,on=$('aliasToggle').checked,text=buildAlias();
  $('aliasNoteField').hidden=style!=='note';$('aliasTextField').hidden=style!=='custom';
  for(const id of ['aliasStyle','aliasNote','aliasText'])$(id).disabled=!on;
  const full=style==='custom'?$('aliasText').value.trim():
    [$('accountCallsign').value.trim().toUpperCase(),style==='note'&&$('aliasNote').value.trim(),state.identityName].filter(Boolean).join(' ').trim();
  $('aliasPreview').textContent=!on?'不发送空中别名':!text?'没有可发送的内容':'对方将看到：'+text;
  $('aliasCount').textContent=on&&text?`${aliasBytes(text)} / ${aliasLimit} 字节`+(full.replace(/\s+/g,' ')!==text?' · 超出部分不发送':''):'';
}
// One IPC call in flight. A short WebView pause can deliver several 60 ms
// frames together, even though the server and the selected CC are fine.
function sendTx(c,pcm){
  if(c!==capture||document.hidden||linkToken!==c.args.token){if(c===capture)stopTransmit();return;}
  if(c.frames.length>=(c.ai?120:16)){
    c.frames.shift();
    if(!c.lastDrop||Date.now()-c.lastDrop>5000){
      c.lastDrop=Date.now();
      addSystem('本机发射音频处理延迟，已丢弃过期帧 · '+qsoTargetLabel(),'WARN');
    }
  }
  c.frames.push(pcm);
  if(!c.sending)void drainTx(c);
}
async function drainTx(c){
  c.sending=true;
  try{
    while(c===capture&&c.args.token===linkToken&&c.frames.length){
      if(document.hidden){stopTransmit();return;}
      if(c.ai){
        // Converted sound comes half a second at a time. It is passed on evenly.
        const at=performance.now(),early=(c.clock=Math.max(c.clock||0,at))-at-420;
        if(early>0){await pause(early);continue;}
        c.clock+=60;
      }
      await bounded(invoke('dmr_pcm',{...c.args,pcm:c.frames.shift(),position:txPosition()}),1500);
    }
  }catch(e){
    if(c===capture){
      const detail=errorText(e);
      const msg=detail==='检查超时'?'本机音频处理超时，发射已停止':detail;
      stopTransmit();addSystem(msg,'WARN');toast(msg,'error');
    }
  }finally{c.sending=false;}
}
// Delivers 60 ms frames at 8 kHz or `rate`, and the untouched input for the level meter.
async function tapMic(context,source,receive,rate=8000){
  const decimator=new voiceDsp.Decimator(context.sampleRate,rate),size=rate*.06;
  let pcm=[],node=null;
  const take=raw=>{
    receive(null,raw);
    pcm=pcm.concat(decimator.push(raw));
    while(pcm.length>=size)receive(pcm.splice(0,size),null);
  };
  if(context.audioWorklet&&window.AudioWorkletNode)try{
    await bounded(context.audioWorklet.addModule('rx-worklet.js'),1000);
    if(context.state==='closed')return null;
    node=new AudioWorkletNode(context,'wp-mic',{numberOfInputs:1,numberOfOutputs:1,channelCount:1,channelCountMode:'explicit'});
    node.port.onmessage=e=>take(e.data);
  }catch{node=null;}
  if(context.state==='closed')return null;
  if(!node){
    // Runs in the window itself, for systems without audio worklets.
    node=context.createScriptProcessor(1024,1,1);
    node.onaudioprocess=e=>take(e.inputBuffer.getChannelData(0));
  }
  source.connect(node);node.connect(context.destination);
  return node;
}
// Ends the capture nodes. Later messages go nowhere.
function closeTap(node){
  if(!node)return;
  node.onaudioprocess=null;if(node.port)node.port.onmessage=null;
  node.disconnect();
}
async function captureNative(c,device){
  c.nativeId=makeHistoryId('mic');c.device=device;
  let op='start';
  while(c===capture){
    const samples=await winInput(op,c);
    if(c!==capture||c.tail){winInput('stop',c).catch(()=>{});return;}
    if(!Array.isArray(samples)||samples.length!==480)throw Error('主机输入设备未返回有效音频');
    if(op==='start'){c.nativeLive=true;paintDmr();op='read';}
    txMeter=measureLevel(samples,1/32768);wakeWave();
    const gain=Number($('micGain').value)/50;
    if(c.ai)c.ai.push((c.up??=new voiceDsp.Decimator(8000,16000)).push(samples),gain/32768);
    else sendTx(c,c.chain.process(samples,gain/32768));
  }
}
// The microphone stops at once, the transmission after the last converted word.
async function finishAi(c){
  c.tail=true;c.ai.end();
  closeTap(c.proc);c.proc=null;c.source?.disconnect();c.stream?.getTracks().forEach(t=>t.stop());
  txMeter=0;paintDmr();
  try{
    await c.ai.finished;
    while(c===capture&&(c.frames.length||c.sending))await pause(20);
  }catch{return;} // reported where the line was opened
  if(c===capture)stopTransmit();
}
async function toggleDmr(){
  if(capture?.ai&&!capture.tail){finishAi(capture);return;}
  if(capture||transmitting){stopTransmit();return;}
  if(document.hidden||$('gpsGate').classList.contains('visible')||!connected||!dmrReady||!$('swtxToggle').checked)return;
  // Never the operator's own voice instead of the chosen one.
  if(aiName()&&!aiReady()){toast('AI 音色还没有准备好 · '+$('voiceAiState').textContent,'warn');return;}
  let c;
  try{
    stopPreview();
    c={frames:[],sending:false,chain:new voiceDsp.Chain(aiName()?null:currentEffect()),args:{token:linkToken,slot:+$('slotSelect').value,private:$('privateCall').checked}};
    resetPlayback();capture=c;paintDmr();freshenFix();
    if(aiName()){
      c.ai=new AiVoice(pcm=>sendTx(c,pcm));
      c.ai.finished.catch(e=>{
        if(c!==capture)return;
        const msg='AI 变声中断，发射已停止 · '+errorText(e);
        stopTransmit();addSystem(msg,'WARN');toast(msg,'error');void checkAi();
      });
    }
    if(androidDevice()){
      const status=await readMicrophoneStatus();
      if(c!==capture)return;
      if(!micAllowed(status)){endCapture();showMicStatus(status);revokeMic();return;}
      if(!$('captureDevice').value.startsWith('android:'))await syncMicInputs();
      if(c!==capture||document.hidden){if(c===capture)endCapture();return;}
      try{await captureNative(c,$('captureDevice').value);return;}
      catch(e){
        if(c!==capture)return;
        if(c.nativeLive||document.hidden||!navigator.mediaDevices?.getUserMedia)throw e;
        await winInput('stop',c).catch(()=>{});
        c.nativeId='';
        if(c!==capture||document.hidden){if(c===capture)endCapture();return;}
        addSystem('系统音频输入启动失败，改用 WebView 默认麦克风 · '+errorText(e),'WARN');
      }
    }
    c.context=new (window.AudioContext||window.webkitAudioContext)();
    await c.context.resume();
    if(c!==capture)return;
    if(shell.os==='harmony'){await captureNative(c,'system');return;}
    let id='';
    if(shell.os==='windows'){
      const status=await readMicrophoneStatus();
      if(c!==capture)return;
      if(!micAllowed(status)){
        endCapture();showMicStatus(status);
        if(status==='已拒绝'||status==='WebView2 未授权')denyAccess('系统已拒绝麦克风访问');
        else revokeMic();
        return;
      }
      if(await syncMicInputs())throw Error(inputProblem);
      if(c!==capture||document.hidden){if(c===capture)endCapture();return;}
      id=$('captureDevice').value;
    }
    const allowRemote=!!id&&id===selectedRedirect;
    if(id.startsWith('wasapi:')){await captureNative(c,id);return;}
    let fallback=$('captureDevice').selectedOptions[0]?.dataset.fallback;
    let stream;
    if(shell.os==='ios'&&navigator.audioSession)try{navigator.audioSession.type='play-and-record';}catch{}
    try{stream=await navigator.mediaDevices.getUserMedia({audio:{...(id?{deviceId:{exact:id}}:{}),channelCount:1,autoGainControl:$('agcToggle').checked,
      noiseSuppression:$('noiseSuppression').checked,echoCancellation:$('echoCancellation').checked}});}
    catch(e){
      if(shell.os==='windows'&&e.name==='NotAllowedError'){
        // Windows judges the WebView2 process separately from WavePilot.
        // Record from WavePilot itself before calling this a refusal.
        if(!fallback){
          const inputs=await bounded(winInput('list'),3500).catch(()=>[]);
          fallback=(Array.isArray(inputs)?inputs:[]).find(d=>d.deviceId?.startsWith('wasapi:')&&!remoteAudio(d.label))?.deviceId;
        }
        if(c!==capture)return;
        if(fallback)addSystem('WebView2 未能录音，改用 Windows 录音接口','WARN');
      }
      if(c===capture&&fallback&&['NotAllowedError','NotReadableError','NotFoundError','OverconstrainedError'].includes(e.name)){
        await captureNative(c,fallback);return;
      }
      throw e;
    }
    if(c!==capture||linkToken!==c.args.token){stream.getTracks().forEach(t=>t.stop());return;}
    c.stream=stream;
    const audioTrack=stream.getAudioTracks()[0];
    if(!audioTrack||audioTrack.readyState==='ended')throw Error('没有可用的麦克风音轨');
    if(shell.os==='windows'&&remoteAudio(audioTrack.label)&&!allowRemote)throw Error('请在音频与设备中明确选择远程桌面输入');
    if(document.hidden){endCapture();return;}
    paintDmr();
    stream.getAudioTracks()[0].onended=()=>{if(c===capture)stopTransmit();};
    c.source=c.context.createMediaStreamSource(stream);
    const tap=await tapMic(c.context,c.source,(frame,raw)=>{
      if(c!==capture)return;
      if(raw){txMeter=measureLevel(raw);wakeWave();}
      const gain=Number($('micGain').value)/50;
      if(frame&&c.ai)c.ai.push(frame,gain);else if(frame)sendTx(c,c.chain.process(frame,gain));
    },c.ai?16000:8000);
    if(c===capture)c.proc=tap;else closeTap(tap);
  }catch(e){
    if(c!==capture)return;
    endCapture();
    const msg=({NotAllowedError:'录音访问被拒绝，请检查系统和应用权限',NotFoundError:'找不到输入设备，请检查麦克风连接及远程桌面声音设置',
      NotReadableError:'无法打开输入设备，请检查设备占用或远程会话限制',OverconstrainedError:'所选麦克风不可用，请刷新音频设备'})[e.name]||
      (/0x80070005/i.test(errorText(e))?'Windows 拒绝了本程序的录音请求，请在 设置 → 隐私和安全性 → 麦克风 中允许桌面应用访问':errorText(e));
    addSystem('无法启动麦克风 · '+msg,'WARN');toast('无法启动麦克风 · '+msg,'error');
    // Stay connected. Reception still works, and sending the operator back to a
    // permission page that already reads "allowed" cannot resolve this.
  }
}
$('pttButton').onclick=toggleDmr;
$('swtxToggle').addEventListener('change',()=>{if(!$('swtxToggle').checked)stopTransmit();paintDmr();});
$('swrxToggle').addEventListener('change',()=>{if(!$('swrxToggle').checked)resetPlayback();paintDmr();});
document.addEventListener('pointerdown',()=>{if(dmrReady)resumeSpeaker(true);});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&capture&&!capture.rf)stopTransmit();});
window.addEventListener('pagehide',endCapture);
const seenDmr=new Map();
function hearDmr(event,data){
  if(!connected||$('modeSelect').value!=='DMR'||String(data.destinationId)!==$('tgidInput').value||
     data.callType==='Private'||!data.sourceId)return;
  const id=String(data.sourceId),prev=seenDmr.get(id);
  if(event==='frame'&&prev&&prev.state==='active'){
    const t=Date.now();
    if(Math.floor(t/1000)!==Math.floor(prev.timestampMs/1000))prev.time=now();
    prev.timestampMs=t;
    if(data.callsign&&data.callsign!==prev.callsign)prev.callsign=data.callsign;
    return;
  }
  seenDmr.set(id,{sourceId:id,callsign:data.callsign||prev?.callsign||'ID '+id,destinationId:data.destinationId,
    timestampMs:Date.now(),time:now(),state:event==='end'?'ended':'active'});
  if(event!=='frame'||!prev)renderTgActivity();
}
function refreshHeard(){
  const t=Date.now();
  for(const [id,row] of seenDmr){
    if(transmitting&&id===String(state.dmrid)){row.timestampMs=t;row.time=now();}
    else if(t-row.timestampMs>300000)seenDmr.delete(id);
    else if(t-row.timestampMs>1800)row.state='ended';
  }
  applyTgActivitySnapshot([...seenDmr.values()],'当前节点收发记录');
}
setInterval(()=>{
  if(connected&&$('modeSelect').value==='DMR'&&!document.hidden&&currentPage==='radio')renderTgActivity();
},1000);

// Voice effect for this computer's microphone.
function currentEffect(){
  return voiceDsp.effect($('voiceEffect').value,readTweaks());
}
// Every voice keeps its own adjustments, made by ear on the operator's own voice.
const voiceTweaks={pitch:['voicePitch',' 半音'],tone:['voiceTone','%'],melody:['voiceMelody','%'],bright:['voiceBright',' dB'],body:['voiceBody',' dB'],air:['voiceAir','%']};
const readTweaks=()=>Object.fromEntries(Object.entries(voiceTweaks).map(([k,[id]])=>[k,Number($(id).value)||0]));
function showTweaks(){
  const saved=state.voiceTweaks?.[$('voiceEffect').value]||{};
  for(const [k,[id]] of Object.entries(voiceTweaks))$(id).value=Number(saved[k])||0;
}
function keepTweaks(){
  const name=$('voiceEffect').value,now=readTweaks(),all={...state.voiceTweaks};
  if(Object.values(now).some(Boolean))all[name]=now;else delete all[name];
  state.voiceTweaks=all;
}
// Up to now there were two values for whatever voice was chosen.
function restoreVoice(){
  if(state.voicePitch||state.voiceTone){
    state.voiceTweaks={...state.voiceTweaks,[state.voiceEffect]:{pitch:Number(state.voicePitch)||0,tone:Number(state.voiceTone)||0}};
    state.voicePitch=state.voiceTone=0;
  }
  showTweaks();paintVoice();
}
let preview=null,previewSample=null,previewRate=8000;
const previewAt=rate=>rate===previewRate?previewSample:Float32Array.from(new voiceDsp.Decimator(previewRate,rate).push(previewSample));
// The usual pitch of the operator, so that the next transmission is right at once.
function rememberVoice(){
  const usual=Math.round(voiceDsp.usual*10)/10;
  const colour=voiceDsp.tone,far=colour&&(!state.voiceColour||colour.some((v,i)=>Math.abs(v-state.voiceColour[i])>.3));
  if(Math.abs(usual-state.voiceUsual)>1||far){state.voiceUsual=usual;if(colour)state.voiceColour=colour;persist();}
  // Machine voices learn no colour. Keep what is known for the next one.
  if(!colour&&state.voiceColour)voiceDsp.forget(state.voiceUsual,state.voiceColour);
}
function paintVoice(){
  const name=$('voiceEffect').value;
  const machine=aiName();
  paintAi();
  $('voiceBuiltin').hidden=$('voiceHelp').hidden=!!machine;$('voiceCustom').hidden=!!machine||name==='off';
  for(const [id,unit] of Object.values(voiceTweaks))$(id+'Value').textContent=(+$(id).value>0?'+':'')+$(id).value+unit;
  for(const row of $all('[data-voice-fine]'))row.hidden=!voiceDsp.presets[name]?.colour;
  $('voiceHint').textContent=previewSample?'松开滑块自动重放':'先录 4 秒，再拖动滑块边听边调';
  $('voiceConsole').hidden=!machine&&name==='off';$('voiceConsoleText').textContent=machine?'AI · '+aiLabel():voiceDsp.presets[name]?.label||'自定义';
  $('voiceTest').textContent=preview?.recording?'正在录音，请讲话…':preview?.working?'正在转换…':preview?'■ 停止':'● 录 4 秒试听';
  $('voiceReplay').disabled=!previewSample||!!preview||!!machine&&!aiReady();
}
function stopPreview(){
  const p=preview;preview=null;
  if(p){
    closeTap(p.proc);
    p.stream?.getTracks().forEach(t=>t.stop());
    if(p.nativeId)winInput('stop',p).catch(()=>{});
    p.context?.close().catch(()=>{});
  }
  paintVoice();
}
async function replayPreview(p=preview={}){
  paintVoice();
  p.context??=new (window.AudioContext||window.webkitAudioContext)();
  await p.context.resume();
  if(p!==preview)return;
  const gain=Number($('micGain').value)/50,fx=currentEffect();let out;
  if(aiName()){
    if(!aiReady())throw Error('AI 音色还没有准备好');
    p.working=true;paintVoice();
    out=await aiConvert(previewAt(16000),gain);
    if(p!==preview)return;
    p.working=false;paintVoice();
  }else out=previewChain(fx,gain);
  if($('voiceCodec').checked){
    out=await bounded(invoke('codec_preview',{pcm:out}),15000);
    if(p!==preview)return;
    if(!Array.isArray(out)||!out.length)throw Error('声码器没有返回声音');
  }
  const buffer=p.context.createBuffer(1,out.length,8000),src=p.context.createBufferSource();
  buffer.getChannelData(0).set(out.map(v=>v/32768));
  src.buffer=buffer;src.connect(p.context.destination);
  src.onended=()=>{if(p===preview)stopPreview();};
  src.start();
}
function previewChain(fx,gain){
  const sample=previewAt(8000);let out;
  // The first pass learns the usual pitch from the whole recording. It starts
  // afresh, so that another person can try as well.
  voiceDsp.forget();
  for(let pass=fx?0:1;pass<2;pass++){
    const chain=new voiceDsp.Chain(fx);out=[];
    for(let i=0;i<sample.length;i+=480)out.push(...chain.process(sample.slice(i,i+480),gain));
  }
  if(fx)rememberVoice();else voiceDsp.forget(state.voiceUsual,state.voiceColour);
  return out;
}
async function recordPreview(){
  if(preview){stopPreview();return;}
  if(capture||transmitting){toast('请先结束发射','warn');return;}
  const p=preview={recording:true,args:{token:linkToken}},samples=[];
  let rate=8000,wanted=32160;
  paintVoice();
  try{
    let id=$('captureDevice').value;
    if(androidDevice()||shell.os==='harmony'||id.startsWith('wasapi:')){
      p.nativeId=makeHistoryId('mic');p.device=shell.os==='harmony'?'system':id;
      for(let op='start';samples.length<wanted;op='read'){
        const part=await winInput(op,p);
        if(p!==preview){winInput('stop',p).catch(()=>{});return;}
        if(!Array.isArray(part)||!part.length)throw Error('麦克风未返回声音');
        samples.push(...part.map(v=>v/32768));
      }
      winInput('stop',p).catch(()=>{});p.nativeId='';
    }else{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{...(id?{deviceId:{exact:id}}:{}),channelCount:1,autoGainControl:$('agcToggle').checked,
        noiseSuppression:$('noiseSuppression').checked,echoCancellation:$('echoCancellation').checked}});
      if(p!==preview){stream.getTracks().forEach(t=>t.stop());return;}
      if(aiName()){rate=16000;wanted*=2;} // the engine hears more than the radio
      p.stream=stream;p.context=new (window.AudioContext||window.webkitAudioContext)();
      await p.context.resume();
      await bounded(new Promise((done,fail)=>{
        tapMic(p.context,p.context.createMediaStreamSource(stream),frame=>{
          if(!frame||samples.length>=wanted)return;
          samples.push(...frame);
          if(samples.length>=wanted)done();
        },rate).then(tap=>{if(p===preview&&samples.length<wanted)p.proc=tap;else closeTap(tap);},fail);
      }),9000);
      if(p!==preview)return;
      closeTap(p.proc);p.proc=null;stream.getTracks().forEach(t=>t.stop());
    }
    previewSample=samples;previewRate=rate;p.recording=false;
    await replayPreview(p);
  }catch(e){
    if(p!==preview)return;
    stopPreview();toast('无法试听 · '+errorText(e),'error');
  }
}
const replayAgain=()=>{
  if(!previewSample||capture||transmitting||preview?.recording||aiName()||$('voiceEffect').value==='off')return;
  stopPreview();
  replayPreview().catch(e=>{stopPreview();toast('无法试听 · '+errorText(e),'error');});
};
const applyVoice=()=>{if(capture?.chain)capture.chain=new voiceDsp.Chain(currentEffect());persist();paintVoice();};
$('voiceEffect').addEventListener('input',()=>{showTweaks();applyVoice();});
for(const [id] of Object.values(voiceTweaks)){
  $(id).addEventListener('input',applyVoice);
  $(id).addEventListener('change',replayAgain); // once the slider is let go
}
$('voiceReset').onclick=()=>{for(const [id] of Object.values(voiceTweaks))$(id).value=0;applyVoice();replayAgain();};
$('voiceCodec').onchange=()=>{persist();replayAgain();};
$('voiceTest').onclick=recordPreview;
$('voiceReplay').onclick=()=>replayPreview().catch(e=>{stopPreview();toast('无法试听 · '+errorText(e),'error');});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPreview();});
