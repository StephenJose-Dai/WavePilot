'use strict';
// Only the native DMR worker can acknowledge a transmission.
let dmrReady=false, capture=null, speaker=null, cursor=0;
let inputProblem='',inputSerial=0,speakerFound=false,selectedRedirect='';
$('captureDevice').addEventListener('change',()=>{
  selectedRedirect=$('captureDevice').selectedOptions[0]?.dataset.redirected==='1'?$('captureDevice').value:'';
  if(shell.os==='windows')void syncMicInputs();
});
const remoteAudio=label=>/remote audio|remote desktop|远程音频|遠端音訊|遠端音效|远程桌面|\brdp\b/i.test(label||'');
async function syncMicInputs(){
  const serial=++inputSerial,box=$('captureDevice');
  let inputs,outputs=false;
  try{
    const devices=await bounded(navigator.mediaDevices.enumerateDevices(),3500);
    outputs=devices.some(d=>d.kind==='audiooutput');
    inputs=devices.filter(d=>d.kind==='audioinput');
  }catch{inputs=null;}
  if(serial!==inputSerial)return true;
  speakerFound=outputs;
  setPermissionRow('speaker',outputs?'可用':'应用已允许 · 系统管理');
  const choices=(inputs||[]).filter(d=>d.deviceId&&!['communications','default'].includes(d.deviceId));
  const local=choices.filter(d=>!remoteAudio(d.label));
  const remote=choices.filter(d=>remoteAudio(d.label));
  const redirected=inputs?.some(d=>remoteAudio(d.label));
  // Some RDP hosts expose the recording endpoint only under a role alias.
  if(redirected&&!remote.length){
    const alias=inputs.find(d=>d.deviceId&&remoteAudio(d.label));
    if(alias)remote.push(alias);
  }
  const selected=box.value||state.captureDevice;
  const options=local.map((d,i)=>new Option(d.label||('麦克风 '+(i+1)),d.deviceId));
  if(!redirected&&inputs?.length)options.unshift(new Option('系统默认麦克风',''));
  if(!options.length)options.push(new Option(remote.length?'请选择远程桌面输入':'未检测到输入设备',''));
  for(const d of remote){
    const option=new Option('远程桌面输入 · '+d.label,d.deviceId);
    option.dataset.redirected='1';options.push(option);
  }
  box.replaceChildren(...options);
  if(!remote.some(d=>d.deviceId===selectedRedirect))selectedRedirect='';
  if(selectedRedirect)box.value=selectedRedirect;
  else if(local.some(d=>d.deviceId===selected))box.value=selected;
  inputProblem=!inputs?'暂时无法枚举输入设备':!inputs.length?
    (shell.remoteSession?'远程桌面未提供录音输入，请检查音频重定向':'未检测到麦克风，请检查声音输入'):
    redirected&&!box.value?(remote.length?'请在音频与设备中选择远程桌面输入':'远程桌面未提供可选择的输入'):'';
  $('deviceStatus').textContent=inputProblem||('当前输入 · '+box.selectedOptions[0].textContent);
  $('inputHelp').hidden=!inputProblem&&!redirected;
  $('inputAdvice').textContent=(redirected||shell.remoteSession)?
    '优先使用主机输入。要使用控制端麦克风，请在远程桌面连接 → 本地资源 → 远程音频设置中选择“从这台计算机录制”，重新连接后在此选择远程桌面输入。':inputProblem;
  paintDmr();
  if(currentPage==='permissions')void refreshAccess();
  return !!(redirected&&!box.value);
}
window.addEventListener('focus',()=>{
  if(shell.os==='windows'&&!$('gpsGate').classList.contains('visible')&&!capture)void syncMicInputs();
});
$('soundSettings').onclick=()=>invoke('device_access',{kind:'sound-settings',request:true})
  .catch(()=>toast('请检查 Windows 设置 → 系统 → 声音 → 输入','warn'));
navigator.mediaDevices?.addEventListener?.('devicechange',()=>{
  if(shell.os==='windows'&&!$('gpsGate').classList.contains('visible'))void syncMicInputs();
});
function measureLevel(samples){
  let sum=0;
  for(const x of samples)sum+=x*x;
  return Math.min(1,Math.sqrt(sum/samples.length)*3);
}
function paintDmr(){
  $('micStatus').textContent=capture?.stream?'采音中':'未采音';
  $('audioPermissionStatus').textContent=capture?.stream?'正在发射采音':'仅点击开始发射时采音';
  const b=$('pttButton'),ready=connected&&dmrReady&&!quitting;
  const active=!!capture||transmitting;
  const enabled=ready&&$('swtxToggle').checked;
  b.disabled=!active&&!enabled;
  b.querySelector('b').textContent=active?'结束发射':enabled?'开始发射':'暂未启用发射';
  b.querySelector('small').textContent=active?'STOP TX':enabled?'CLICK TO TRANSMIT':'PTT';
  $('txReady').textContent=transmitting?'发射中':capture?'准备中':!connected?'待机':b.disabled?'监听中':inputProblem?'检查输入':'可以发射';
  $('pttInstructionStart').textContent=active?'再次点击结束发射':!connected?'请先连接 DMR 节点':!dmrReady?'此协议仅支持监听':!enabled?'请打开高级参数中的 SWTX':'点击开始发射';
  $('pttInstructionStop').textContent=active?'收起窗口将停止发射':ready?(inputProblem||'使用所选麦克风和内置声码器'):'';
  if(ready){
    $('sessionStateLabel').textContent=transmitting?'正在发射':'已连接 · DMR';
    $('voiceStateText').textContent=transmitting?'本机发射':$('swrxToggle').checked?'DMR 语音接收':'SWRX 已关闭';
    $('vocoderStatus').textContent='内置 DMR';
  }
}
let rxNode=null,openingRx=false;
const rxQueue=[],scheduledRx=new Set();
function resetPlayback(){
  rxQueue.length=0;
  rxNode?.port.postMessage('reset');
  for(const src of scheduledRx)try{src.stop();}catch{}
  scheduledRx.clear();cursor=0;rxMeter=0;
}
function resumeSpeaker(){
  if(!connected||!dmrReady||!$('swrxToggle').checked)return;
  if(!speaker){
    const ctx=speaker=new (window.AudioContext||window.webkitAudioContext)();
    if(ctx.audioWorklet&&window.AudioWorkletNode){
      openingRx=true;
      ctx.audioWorklet.addModule('rx-worklet.js').then(()=>{
        if(ctx!==speaker)return;
        const node=new AudioWorkletNode(ctx,'wp-dmr-rx',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]});
        node.connect(ctx.destination);rxNode=node;
      }).catch(()=>{if(ctx===speaker)addSystem('音频工作线程不可用，启用兼容播放','WARN');})
        .finally(()=>{
          if(ctx!==speaker)return;
          openingRx=false;
          for(const packet of rxQueue.splice(0))enqueueRx(packet);
        });
    }
  }
  if(speaker.state==='suspended')speaker.resume().catch(()=>{});
}
function enqueueRx(packet){
  if(!speaker)return;
  if(openingRx){
    if(rxQueue.length>=25)rxQueue.shift();
    rxQueue.push(packet);return;
  }
  if(rxNode){rxNode.port.postMessage(packet);return;}
  if(packet==='end')return;
  const t=speaker.currentTime;
  if(cursor<t||cursor===0)cursor=t+0.18;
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
  resumeSpeaker();
  if(!speaker||speaker.state!=='running'){$('voiceStateText').textContent='点击界面启用声音';return;}
  const dest=new Float32Array(480),volume=Number($('outputVolume').value)/100;
  for(let i=0;i<480;i++)dest[i]=Math.tanh(data.samples[i]*volume*2/32768);
  rxMeter=measureLevel(dest);rxTime=performance.now();
  enqueueRx(dest);
}
function endCapture(){
  const c=capture;capture=null;txMeter=0;
  if(!c)return;
  if(c.proc){c.proc.onaudioprocess=null;c.proc.disconnect();}
  c.source?.disconnect();c.stream?.getTracks().forEach(t=>t.stop());
  c.context.close().catch(()=>{});
  invoke('dmr_pcm',{...c.args,pcm:[]}).catch(()=>{});
  paintDmr();
}
function closeDmr(){
  dmrReady=false;endCapture();resetPlayback();rxNode=null;openingRx=false;speaker?.close().catch(()=>{});speaker=null;cursor=0;
}
async function toggleDmr(){
  if(capture||transmitting){stopTransmit();return;}
  if(document.hidden||$('gpsGate').classList.contains('visible')||!connected||!dmrReady||!$('swtxToggle').checked)return;
  let c;
  try{
    c={context:new (window.AudioContext||window.webkitAudioContext)(),args:{token:linkToken,slot:+$('slotSelect').value,private:$('privateCall').checked}};
    resetPlayback();capture=c;paintDmr();
    await c.context.resume();
    if(c!==capture)return;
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
    const stream=await navigator.mediaDevices.getUserMedia({audio:{...(id?{deviceId:{exact:id}}:{}),channelCount:1,autoGainControl:$('agcToggle').checked,
      noiseSuppression:$('noiseSuppression').checked,echoCancellation:$('echoCancellation').checked}});
    if(c!==capture||linkToken!==c.args.token){stream.getTracks().forEach(t=>t.stop());return;}
    c.stream=stream;
    const audioTrack=stream.getAudioTracks()[0];
    if(!audioTrack||audioTrack.readyState==='ended')throw Error('没有可用的麦克风音轨');
    if(shell.os==='windows'&&remoteAudio(audioTrack.label)&&!allowRemote)throw Error('请在音频与设备中明确选择远程桌面输入');
    if(document.hidden){endCapture();return;}
    paintDmr();
    stream.getAudioTracks()[0].onended=()=>{if(c===capture)stopTransmit();};
    c.source=c.context.createMediaStreamSource(stream);
    const proc=c.proc=c.context.createScriptProcessor(1024,1,1);
    let phase=0,sum=0,count=0,pcm=[],pending=0;
    proc.onaudioprocess=e=>{
      if(c!==capture)return;
      txMeter=measureLevel(e.inputBuffer.getChannelData(0));
      const gain=Number($('micGain').value)/50;
      for(const sample of e.inputBuffer.getChannelData(0)){
        sum+=sample;count++;phase+=8000;
        if(phase<c.context.sampleRate)continue;
        phase-=c.context.sampleRate;
        pcm.push(Math.max(-32768,Math.min(32767,Math.round(sum/count*32767*gain))));
        count=0;sum=0;
        if(pcm.length===480){
          if(pending>4){stopTransmit();toast('音频队列拥堵，发射已停止','error');return;}
          pending++;
          invoke('dmr_pcm',{...c.args,pcm,position:$('locationBroadcastToggle').checked&&state.gpsMode==='system'&&gpsAccuracy>0&&!coarseFix()&&Date.now()-fixTimestamp<=30000?[state.gpsLat,state.gpsLon,gpsAccuracy]:null}).catch(e=>{
            if(c===capture){stopTransmit();toast(errorText(e),'error');}
          }).finally(()=>pending--);
          pcm=[];
        }
      }
    };
    c.source.connect(proc);proc.connect(c.context.destination);
  }catch(e){
    if(c!==capture)return;
    endCapture();
    const msg=({NotAllowedError:'录音访问被拒绝，请检查系统和应用权限',NotFoundError:'找不到输入设备，请检查麦克风连接及远程桌面声音设置',
      NotReadableError:'无法打开输入设备，请检查设备占用或远程会话限制',OverconstrainedError:'所选麦克风不可用，请刷新音频设备'})[e.name]||errorText(e);
    addSystem('无法启动麦克风 · '+msg,'WARN');toast('无法启动麦克风 · '+msg,'error');
    if(e.name==='NotAllowedError'&&shell.os==='windows'){
      await storage.removeItem('wp-mic-consent').catch(()=>{});
      showMicStatus('待授权');revokeMic();
    }
  }
}
$('pttButton').onclick=toggleDmr;
$('swtxToggle').addEventListener('change',()=>{if(!$('swtxToggle').checked)stopTransmit();paintDmr();});
$('swrxToggle').addEventListener('change',()=>{if(!$('swrxToggle').checked)resetPlayback();paintDmr();});
document.addEventListener('pointerdown',()=>{if(dmrReady)resumeSpeaker();});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&capture)stopTransmit();});
window.addEventListener('pagehide',endCapture);
const seenDmr=new Map();
function hearDmr(event,data){
  if(!connected||$('modeSelect').value!=='DMR'||String(data.destinationId)!==$('tgidInput').value||
     data.callType==='Private'||!data.sourceId)return;
  const id=String(data.sourceId),prev=seenDmr.get(id);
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
setInterval(()=>{if(connected&&$('modeSelect').value==='DMR')renderTgActivity();},1000);
