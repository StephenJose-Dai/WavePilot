// AI voices. Offered only where the native side reports an NVIDIA graphics card
// and the installed engine. Everywhere else the entry stays hidden and the
// built-in voices of voice.js are used.
const aiVoices=[
  ['女声',{loli:'萝莉音',girl:'少女音',youngyu:'少御音',yujie:'御姐音',shaofu:'少妇音',yuma:'御妈音',greentea:'绿茶音',neutral:'中性嗓'}],
  ['男声',{teen:'少年音',noble:'公子音',youth:'青年音',younguncle:'青叔音',uncle:'大叔音'}]];
const aiLabels=Object.assign({},...aiVoices.map(v=>v[1]));
let ai={show:false},aiWatch=0,aiNote='',aiLine=0;
const aiName=()=>ai.show&&state.voiceAi||'';
const aiLabel=(name=aiName())=>name.startsWith('own:')?name.slice(4):aiLabels[name]||name;
const aiReady=()=>!!aiName()&&!!ai.ready&&ai.voice===aiName().replace(/^own:/,'');
const pause=ms=>new Promise(done=>setTimeout(done,ms));

// One transmission or preview on its way through the engine. Takes sound at
// 16 kHz, hands out frames of 480 samples at 8 kHz.
class AiVoice{
  constructor(deliver){
    this.id=aiLine=aiLine%4e9+1;this.deliver=deliver;
    this.down=new voiceDsp.Decimator(16000);this.limiter=new voiceDsp.Limiter();
    this.waiting=[];this.ready=[];this.sent=this.got=0;this.closed=this.ended=false;
    this.finished=this.run();
    this.finished.catch(()=>{}); // whoever waits for it hears of it as well
  }
  push(samples,gain=1){if(!this.ended)for(const v of samples)this.waiting.push(Math.round(Math.max(-1,Math.min(1,v*gain))*32767));}
  end(){this.ended=true;}
  close(){this.ended=this.closed=true;}
  take(pcm){
    this.got+=pcm.length;
    this.ready.push(...this.down.push(Float32Array.from(pcm,v=>v/32768)));
    while(this.ready.length>=480)this.hand(this.ready.splice(0,480));
  }
  hand(frame){this.deliver(Array.from(this.limiter.process(Float32Array.from(frame)),v=>Math.round(v*32767)));}
  async run(){
    const call=(op,more)=>bounded(invoke('voice_ai',{op,id:this.id,...more}),8000);
    await call('begin');
    for(let told=false;!this.closed;){
      let r;
      if(this.waiting.length>=960||this.ended&&this.waiting.length){
        const pcm=this.waiting.splice(0,8000);this.sent+=pcm.length;
        r=await call('sound',{pcm});
      }else if(this.ended&&!told){told=true;r=await call('end');}
      else{await pause(told?20:15);r=await call('take');}
      if(this.closed)return;
      if(r.pcm.length)this.take(r.pcm);
      if(r.done){
        if(this.ready.length)this.hand([...this.ready,...Array(480-this.ready.length).fill(0)]);
        return;
      }
      if(this.sent-this.got>16000*12)throw Error('显卡处理不过来，AI 变声已停止');
    }
  }
}
// All of a recording at once, for the preview.
async function aiConvert(samples,gain){
  const out=[],line=new AiVoice(f=>out.push(...f));
  for(let i=0;i<samples.length;i+=16000)line.push(samples.slice(i,i+16000),gain);
  // In smaller portions, so that the engine is never said to be too slow.
  line.sent=-1e9;line.end();
  await bounded(line.finished,45000).finally(()=>line.close());
  return out;
}
function paintAi(){
  $('voiceAiBox').hidden=!ai.show;
  if(!ai.show)return;
  const name=aiName(),r=ai.ready;
  $('voiceAiCard').textContent=ai.card;
  $('voiceAiRemove').hidden=!name.startsWith('own:');
  $('voiceAiState').textContent=aiNote||(!name?'未启用，使用下方内置音色':
    ai.error?ai.error:
    aiReady()?`已就绪 · 说话后约 ${((r.block+r.ms+90)/1000).toFixed(1)} 秒发出`:
    ai.ready?'正在切换音色…':
    ai.parts>=5?'正在测试显卡速度，首次约需一分钟…':`正在载入 AI 模型 ${ai.parts||0} / 5`);
}
function fillAi(){
  const box=$('voiceAi');box.replaceChildren(new Option('关闭（使用内置音色）',''));
  const group=(label,all)=>{const g=document.createElement('optgroup');g.label=label;for(const [value,text] of all)g.append(new Option(text,value));if(all.length)box.append(g);};
  for(const [label,all] of aiVoices)group(label,Object.entries(all));
  group('我导入的声音',(ai.own||[]).map(n=>['own:'+n,n]));
  if(state.voiceAi&&![...box.options].some(o=>o.value===state.voiceAi))state.voiceAi='';
  box.value=state.voiceAi||'';
}
async function askAi(op,more){
  const next=await invoke('voice_ai',{op,...more});
  if(next&&typeof next==='object')ai=next;
  return ai;
}
// Starts the engine with the chosen voice, or stops it.
async function useAi(name){
  const mine=++aiWatch;
  state.voiceAi=name;aiNote='';persist();
  if(capture?.ai)stopTransmit();
  stopPreview();
  try{
    if(!name){await askAi('off');return;}
    ai.voice='';ai.error='';paintVoice();
    await askAi('voice',{name:name.replace(/^own:/,''),own:name.startsWith('own:')});
    for(paintVoice();mine===aiWatch&&!aiReady()&&!ai.error;paintVoice()){await pause(500);if(mine===aiWatch)await askAi('status');}
    if(mine!==aiWatch)return;
    if(ai.error)throw Error(ai.error);
    if(!ai.ready.live){
      const slow=(ai.ready.ms/ai.ready.block).toFixed(1);
      await useAi('');$('voiceAi').value='';
      aiNote=`${ai.card} 转换 1 秒语音要 ${slow} 秒，来不及实时发出。已改用内置音色`;
      throw Error(aiNote);
    }
    addSystem(`AI 变声已就绪 · ${aiLabel()} · ${ai.card}`);
  }catch(e){
    if(!ai.error)ai.error=aiNote?'':errorText(e);
    addSystem('AI 变声不可用 · '+errorText(e),'WARN');toast('AI 变声不可用 · '+errorText(e),'error');
  }finally{paintVoice();}
}
// After an accident on air. The engine is started again if it is gone.
async function checkAi(){
  try{await askAi('status');}catch{return;}
  if(aiName()&&!ai.ready)await useAi(aiName());else paintVoice();
}
// The three seconds with the most speech. The engine listens to no more.
function bestPart(x,rate){
  const step=Math.round(rate*.02),want=150,level=[];
  for(let i=0;i+step<=x.length;i+=step){let e=0;for(let j=i;j<i+step;j++)e+=x[j]*x[j];level.push(e/step);}
  if(level.length<want)throw Error('参考录音至少需要 3 秒');
  const loud=[...level].sort((a,b)=>b-a)[Math.floor(level.length*.1)],on=level.map(v=>+(v>loud*.01));
  if(loud<1e-5)throw Error('参考录音没有声音');
  let sum=on.slice(0,want).reduce((a,v)=>a+v,0),best=sum,at=0;
  for(let i=want;i<level.length;i++){sum+=on[i]-on[i-want];if(sum>best){best=sum;at=i-want+1;}}
  if(best<want*.4)throw Error('参考录音里说话的部分太少');
  const part=x.slice(at*step,at*step+Math.ceil(rate*3.02));let peak=0;
  for(const v of part)peak=Math.max(peak,Math.abs(v));
  return Array.from({length:Math.ceil(rate*3.02)},(_,i)=>Math.round((part[i]||0)*Math.min(8,.8/peak)*32767));
}
async function importAi(file){
  if(!file)return;
  try{
    if(file.size>50e6)throw Error('文件太大，请先剪出十秒左右的人声');
    const probe=new OfflineAudioContext(1,1,22050),sound=await probe.decodeAudioData(await file.arrayBuffer());
    const mix=new Float32Array(sound.length);
    for(let c=0;c<sound.numberOfChannels;c++){const x=sound.getChannelData(c);for(let i=0;i<x.length;i++)mix[i]+=x[i]/sound.numberOfChannels;}
    const name=[...file.name.replace(/\.[^.]*$/,'').replace(/[^\p{L}\p{N} _-]+/gu,' ').trim()].slice(0,24).join('').trim()||'我的声音';
    await askAi('import',{name,pcm:bestPart(mix,sound.sampleRate),rate:sound.sampleRate});
    state.voiceAi='own:'+name;fillAi();await useAi(state.voiceAi);
  }catch(e){toast('无法导入 · '+(e.name==='EncodingError'?'不支持这种音频格式':errorText(e)),'error');}
}
$('voiceAi').onchange=()=>void useAi($('voiceAi').value);
$('voiceAiImport').onclick=()=>$('voiceAiFile').click();
$('voiceAiFile').onchange=()=>{const f=$('voiceAiFile').files[0];$('voiceAiFile').value='';void importAi(f);};
$('voiceAiRemove').onclick=async()=>{
  const name=aiName().slice(4);
  try{await useAi('');await askAi('remove',{name});fillAi();paintVoice();}catch(e){toast(errorText(e),'error');}
};
// Once the settings are there. The graphics card is found and used by itself.
async function findAi(){
  if(shell.os!=='windows')return;
  try{await askAi('status');}catch{return;}
  if(ai.preferred?.set)addSystem('检测到独立显卡 · '+ai.preferred.name+' · 已在 Windows 图形设置中设为优先使用，重启频航后完全生效');
  if(!ai.show)return;
  // Whoever uses a built-in voice gets the same one by AI, once.
  if(state.voiceAi==null)state.voiceAi=aiLabels[state.voiceEffect]?state.voiceEffect:'';
  fillAi();paintVoice();
  if(state.voiceAi)await useAi(state.voiceAi);
}
paintVoice();
