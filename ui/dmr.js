'use strict';
// Only the native DMR worker can acknowledge a transmission.
let dmrReady=false, capture=null, speaker=null, cursor=0;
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
  $('txReady').textContent=transmitting?'发射中':capture?'准备中':!connected?'待机':b.disabled?'监听中':'可以发射';
  $('pttInstructionStart').textContent=active?'再次点击结束发射':!connected?'请先连接 DMR 节点':!dmrReady?'此协议仅支持监听':!enabled?'请打开高级参数中的 SWTX':'点击开始发射';
  $('pttInstructionStop').textContent=active?'收起窗口将停止发射':ready?'使用系统麦克风和内置声码器':'';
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
    const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,autoGainControl:$('agcToggle').checked,
      noiseSuppression:$('noiseSuppression').checked,echoCancellation:$('echoCancellation').checked}});
    if(c!==capture||linkToken!==c.args.token){stream.getTracks().forEach(t=>t.stop());return;}
    c.stream=stream;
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
  }catch(e){if(c===capture)endCapture();toast('无法启动麦克风 · '+errorText(e),'error');}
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
