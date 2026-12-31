"""Voice effects from the microphone to the native frame, preview, and wrong registrations."""
import os
from ui import client, check, issues, sync_playwright, wait_ui

MIC="""()=>{
  window.sent=[];window.opened=0;
  const base=window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke=async(name,a={})=>{if(name==='codec_preview'){(window.heard??=[]).push(a.pcm.length);return a.pcm;}if(name==='dmr_pcm'){if(a.pcm.length)sent.push(a.pcm);return null;}return base(name,a);};
  navigator.mediaDevices.getUserMedia=async()=>{
    opened++;
    // A 120 Hz voice-like tone.
    const c=new AudioContext(),o=c.createOscillator(),d=c.createMediaStreamDestination(),g=c.createGain();
    o.type='sawtooth';o.frequency.value=120;g.gain.value=.3;o.connect(g);g.connect(d);o.start();await c.resume();
    return d.stream;
  };
  window.pitchOf=x=>{let best=0,lag=0,score=[];const at=Math.floor(x.length/2);
    for(let k=20;k<170;k++){let c=0,a=0,b=0;for(let i=0;i<900;i++){c+=x[at+i]*x[at+i+k];a+=x[at+i]**2;b+=x[at+i+k]**2;}score[k]=c/Math.sqrt(a*b+1);if(score[k]>best){best=score[k];lag=k;}}
    for(let k=21;k<lag*.75;k++)if(score[k]>best*.92&&score[k]>=score[k-1]&&score[k]>=score[k+1]){lag=k;break;}
    return 8000/lag;};
  linkToken='voice';connected=true;dmrReady=true;$('swtxToggle').checked=true;paintDmr();
}"""
# Stands for the native engine: half-second blocks, a fifth of a second to convert each.
ENGINE="""(own)=>{
  const e=window.engine={card:'NVIDIA GeForce RTX 4060',voice:'',ready:null,parts:0,error:'',own,lines:{},ops:[],live:true,slow:200};
  const status=()=>({show:!e.none,preferred:e.preferred,card:e.card,index:1,parts:e.parts,ready:e.ready,voice:e.voice,error:e.error,own:e.own});
  const release=(l,n)=>{const pcm=l.in.splice(0,n);l.at=Math.max(l.at,performance.now())+e.slow;const at=l.at;setTimeout(()=>l.out.push(...pcm),at-performance.now());};
  const base=window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke=async(name,a={})=>{
    if(name!=='voice_ai')return base(name,a);
    e.ops.push(a.op+(a.name?' '+a.name+(a.own?' own':''):''));
    if(a.op==='status')return status();
    if(a.op==='off'){Object.assign(e,{voice:'',ready:null,parts:0,error:''});return status();}
    if(a.op==='voice'){e.voice='';e.parts=2;setTimeout(()=>{e.parts=5;e.ready={block:500,ms:e.slow,steps:6,live:e.live};e.voice=a.name;},300);return status();}
    if(a.op==='import'){e.saved=a;e.own=[...new Set([...e.own,a.name])];return status();}
    if(a.op==='remove'){e.own=e.own.filter(n=>n!==a.name);return status();}
    if(e.dead)throw 'AI 变声引擎意外退出';
    if(a.op==='begin'){if(!e.voice)throw '还没有准备好';e.lines[a.id]={in:[],out:[],at:0,total:0};return status();}
    const l=e.lines[a.id];
    if(a.op==='sound'){l.total+=a.pcm.length;l.in.push(...a.pcm);while(l.in.length>=8000)release(l,8000);}
    if(a.op==='end'){l.in.push(...Array(1120).fill(0));release(l,1e9);l.closing=true;}
    const pcm=l.out.splice(0);
    return {pcm,done:!!l.closing&&performance.now()>l.at+20&&!l.out.length};
  };
}"""
def voice_ai(b,shots):
    p=client(b);p.evaluate(MIC)
    p.evaluate("navigate('audio')")
    check(p.evaluate("$('voiceAiBox').hidden&&$('voiceBuiltin').offsetHeight>0"),'no NVIDIA card: no AI entry, built-in voices as before')
    p.evaluate(ENGINE,['阿姨 1'])
    for system in ('android','ios','macos','linux','harmony'):
        p.evaluate("os=>{window.wasOs??=shell.os;shell.os=os;return findAi()}",system)
        assert p.evaluate("$('voiceAiBox').hidden&&!engine.ops.length"),system
    check(True,'phones, tablets, macOS and Linux are not even asked')
    # A discrete card that is not from NVIDIA: preferred, but no AI entry. Told once.
    p.evaluate("()=>{shell.os='windows';engine.none=true;engine.preferred={name:'Radeon RX 7600',set:true};window.lines=[];const say=addSystem;addSystem=(...a)=>{lines.push(a[0]);say(...a);};return findAi()}")
    check(p.evaluate("$('voiceAiBox').hidden&&lines.length===1&&lines[0].includes('Radeon RX 7600 · 已在 Windows 图形设置中设为优先使用')"),'preferring the discrete card is told in the log')
    p.evaluate("()=>{engine.none=false;engine.preferred.set=false;engine.ops.length=0}")
    # Someone who used the built-in voice gets it by AI.
    p.evaluate("()=>{shell.os='windows';state.voiceAi=null;state.voiceEffect='yujie';$('voiceEffect').value='yujie';window.job=findAi()}")
    wait_ui(p,"!$('voiceAiBox').hidden&&$('voiceAiState').textContent.includes('正在载入')")
    p.evaluate("toggleDmr()")
    check(p.evaluate("!capture&&state.voiceAi==='yujie'"),'nothing is sent in the own voice while the model loads')
    wait_ui(p,'aiReady()')
    check(p.evaluate("$('voiceAiState').textContent.includes('0.8 秒')&&$('voiceAiCard').textContent.includes('RTX 4060')&&$('voiceBuiltin').hidden&&$('voiceCustom').hidden&&$('voiceConsoleText').textContent==='AI · 御姐音'"),'found and chosen by itself, delay is told')
    if shots:p.locator('#voiceCard').screenshot(path=shots+'/voice-ai.png')
    p.evaluate("()=>{shell.os=wasOs}") # the microphone of these tests
    p.evaluate("()=>{sent.length=0;window.times=[];const push=sent.push.bind(sent);sent.push=x=>{times.push(performance.now());return push(x);};window.t0=performance.now();return toggleDmr()}")
    wait_ui(p,'sent.length>25')
    f=p.evaluate("pitchOf(sent.slice(10,20).flat())")
    check(114<f<126 and p.evaluate("sent.every(x=>x.length===480&&x.every(Number.isInteger))"),'converted sound goes on air · %d Hz'%f)
    first=p.evaluate("times[0]-t0");late=p.evaluate("Math.max(...times.map((t,i)=>t-times[0]-i*60))")
    ahead=p.evaluate("Math.max(...times.map((t,i)=>i*60-(t-times[0])))")
    check(first>600 and late<250 and ahead<560,'first after %d ms, then in time for the radio: at most %d ms late, %d ms ahead'%(first,late,ahead))
    # Letting go: the microphone stops, the last words are still sent.
    p.evaluate("()=>{transmitting=true;const l=Object.values(engine.lines).pop();toggleDmr();window.told=l;window.n0=sent.length}")
    check(p.evaluate("!!capture?.tail&&$('pttButton').textContent.includes('正在送出最后一句')"),'the end is announced')
    wait_ui(p,'!capture')
    n=p.evaluate("sent.length*480-(told.total+1120)/2")
    check(-10<n<=480 and p.evaluate("sent.length>n0+3&&!transmitting"),'nothing that was said is lost')
    # Pressed twice: stops at once.
    p.evaluate("()=>{sent.length=0;return toggleDmr()}");wait_ui(p,'sent.length>3')
    p.evaluate("()=>{toggleDmr();toggleDmr()}")
    check(p.evaluate('!capture'),'a second press cuts it off')
    p.wait_for_timeout(700);n=p.evaluate('sent.length');p.wait_for_timeout(300)
    check(p.evaluate('sent.length')==n,'and nothing follows')
    p.evaluate("()=>toggleDmr()");wait_ui(p,'sent.length>%d'%(n+3))
    p.evaluate("()=>{engine.dead=true;engine.ready=null;engine.voice='';engine.ops.length=0}")
    wait_ui(p,'!capture&&engine.ops.some(o=>o.startsWith("voice"))')
    p.evaluate('()=>{engine.dead=false}');wait_ui(p,'aiReady()')
    check(True,'an engine that dies ends the transmission and is started again')
    p.click('#voiceTest');wait_ui(p,"!!previewSample&&preview?.working")
    check(p.evaluate("previewRate===16000&&previewSample.length>=64000"),'preview records in full quality')
    wait_ui(p,'!!preview&&!preview.working&&heard.length');p.evaluate('stopPreview()')
    check(p.evaluate("heard.at(-1)>=32000&&heard.at(-1)%480===0"),'and is converted and compressed')
    # A voice of one's own: the best three seconds.
    wav=make_wav(24000,[(2,0),(4,.4),(2,0)])
    p.set_input_files('#voiceAiFile',{'name':'我的 御姐(1).wav','mimeType':'audio/wav','buffer':wav})
    wait_ui(p,"aiName()==='own:我的 御姐 1'&&aiReady()")
    check(p.evaluate("""engine.saved.rate===22050&&engine.saved.pcm.length>=66150&&engine.saved.pcm.length<67000&&engine.saved.pcm.slice(4000,66000).every((v,i,a)=>i%200||a.slice(i,i+200).some(x=>Math.abs(x)>3000))
      &&$('voiceConsoleText').textContent==='AI · 我的 御姐 1'&&engine.ops.at(-1)!=='import'"""),'an imported voice is cut to its speech and used')
    p.set_input_files('#voiceAiFile',{'name':'x.wav','mimeType':'audio/wav','buffer':make_wav(24000,[(2,.4)])})
    p.wait_for_timeout(300);check(p.evaluate("aiName()==='own:我的 御姐 1'"),'one that is too short is refused')
    p.click('#voiceAiRemove');wait_ui(p,"!aiName()&&!engine.own.includes('我的 御姐 1')")
    check(p.evaluate("!$('voiceBuiltin').hidden&&$('voiceConsoleText').textContent==='御姐音'"),'without AI the built-in voice returns')
    p.evaluate("()=>{engine.live=false}");p.select_option('#voiceAi','yuma')
    wait_ui(p,"!aiName()&&$('voiceAiState').textContent.includes('转换 1 秒语音要 0.4 秒')")
    check(p.evaluate("state.voiceAi===''&&$('voiceAi').value===''&&!$('voiceBuiltin').hidden"),'a card that is too slow falls back and says so')
    p.evaluate("()=>{const box=$('captureDevice');box.replaceChildren(new Option('本机 · 麦克风 (Realtek Audio)','a'),new Option('本机 · CABLE Output (VB-Audio Virtual Cable)','b'));paintDmr()}")
    check(p.evaluate("$('captureHint').hidden"),'a real microphone needs no explanation')
    p.evaluate("()=>{$('captureDevice').value='b';paintDmr()}")
    check(p.evaluate("$('captureHint').offsetHeight>0&&$('captureHint').textContent.includes('真实麦克风')"),'a virtual cable is explained')
    p.set_viewport_size({'width':360,'height':780})
    check(p.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),'fits a narrow window')
    p.close()
def make_wav(rate,parts):
    import io,math,struct,wave
    out=io.BytesIO();x=[]
    for seconds,level in parts:x+=[int(32767*level*math.sin(i*.05)) for i in range(int(rate*seconds))]
    with wave.open(out,'wb') as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(rate);w.writeframes(struct.pack('<%dh'%len(x),*x))
    return out.getvalue()
def voice(b,shots):
    p=client(b)
    p.evaluate(MIC)
    check(p.evaluate("$('voiceEffect').value==='off'&&$('voiceConsole').hidden&&$('voiceReplay').disabled"),'off by default')
    p.evaluate("navigate('audio')")
    p.select_option('#voiceEffect','yujie')
    check(p.evaluate("state.voiceEffect==='yujie'&&!$('voiceConsole').hidden&&$('voiceConsoleText').textContent==='御姐音'"),'choice is kept and shown on the console')
    p.evaluate("toggleDmr()")
    wait_ui(p,'sent.length>14')
    f=p.evaluate("pitchOf(sent.slice(6,14).flat())")
    check(186<f<214 and p.evaluate("sent.every(x=>x.length===480&&x.every(Number.isInteger))"),'transmitted voice is raised · %d Hz'%f)
    p.evaluate("()=>{$('voiceEffect').value='off';$('voiceEffect').dispatchEvent(new Event('input'));sent.length=0}")
    wait_ui(p,'sent.length>14')
    f=p.evaluate("pitchOf(sent.slice(6,14).flat())")
    check(114<f<126,'can be switched off while talking · %d Hz'%f)
    p.evaluate("()=>{stopTransmit();endCapture()}")
    n=p.evaluate('sent.length')
    p.select_option('#voiceEffect','hacker');p.click('#voiceTest')
    wait_ui(p,"$('voiceTest').textContent.includes('正在录音')")
    wait_ui(p,"!!previewSample&&preview&&!preview.recording")
    check(p.evaluate('previewSample.length>=32000')and p.evaluate('sent.length')==n,'preview plays locally and never reaches the radio')
    p.click('#voiceTest');wait_ui(p,'!preview')
    p.select_option('#voiceEffect','robot');p.click('#voiceReplay')
    wait_ui(p,'!!preview');opened=p.evaluate('opened')
    p.evaluate("toggleDmr()");wait_ui(p,'!preview&&!!capture')
    check(p.evaluate('opened')==opened+1,'transmitting ends the preview, replay needs no new recording')
    p.evaluate("()=>{stopTransmit();endCapture()}")
    check(p.evaluate("heard.length>=2&&heard[0]>=32000&&heard[0]%480===0&&state.voiceUsual>60&&state.voiceUsual<73"),'preview goes through the DMR codec, usual pitch is kept')
    n=p.evaluate('heard.length');p.locator('#voiceCodec').evaluate('e=>e.click()');wait_ui(p,'!!preview');p.wait_for_timeout(600)
    check(p.evaluate("!!preview&&!state.voiceCodec&&heard.length===%d"%n),'compression can be switched off')
    p.click('#voiceTest');wait_ui(p,'!preview');p.locator('#voiceCodec').evaluate('e=>e.click()');wait_ui(p,'!!preview');p.evaluate('stopPreview()')
    names=p.evaluate("[...$('voiceEffect').options].map(o=>o.value).filter(v=>!['off','custom'].includes(v))")
    check(len(names)==25 and p.evaluate("n=>n.every(v=>voiceDsp.presets[v]&&[...$('voiceEffect').options].find(o=>o.value===v).text===voiceDsp.presets[v].label)&&Object.keys(voiceDsp.presets).length===26",names),'14 female, 9 male voices and 2 effects match the menu')
    p.select_option('#voiceEffect','custom');p.fill('#voicePitch','-5');p.fill('#voiceTone','-12')
    check(p.evaluate("$('voiceCustom').offsetHeight>0&&state.voiceTweaks.custom.pitch===-5&&$('voicePitchValue').textContent==='-5 半音'&&$('voiceToneValue').textContent==='-12%'&&$('voiceAir').offsetHeight===0"),'custom pitch and tone')
    p.select_option('#voiceEffect','yujie');n=p.evaluate('heard.length')
    check(p.evaluate("$('voicePitch').value==='0'&&$('voiceAir').offsetHeight>0"),'a voice starts from its own values')
    p.evaluate("()=>{const e=$('voiceBright');e.value=5;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))}")
    wait_ui(p,'!!preview');check(p.evaluate("state.voiceTweaks.yujie.bright===5"),'letting go of a slider plays the recording again')
    p.evaluate("stopPreview()");p.select_option('#voiceEffect','custom');check(p.evaluate("$('voicePitch').value==='-5'"),'each voice keeps its adjustments')
    p.select_option('#voiceEffect','yujie');check(p.evaluate("$('voiceBright').value==='5'"),'and gets them back')
    p.evaluate("()=>{state.voicePitch=3;state.voiceTone=-4;state.voiceEffect='queen';$('voiceEffect').value='queen';restoreVoice()}")
    check(p.evaluate("state.voiceTweaks.queen.pitch===3&&state.voiceTweaks.queen.tone===-4&&!state.voicePitch&&state.voiceTweaks.yujie.bright===5"),'older settings are carried over')
    p.click('#voiceReset');wait_ui(p,'!!preview');p.evaluate('stopPreview()');check(p.evaluate("!state.voiceTweaks.queen"),'defaults can be restored')
    p.select_option('#voiceEffect','yujie')
    if shots:p.locator('#voiceCard').screenshot(path=shots+'/voice.png')
    p.set_viewport_size({'width':360,'height':780})
    check(p.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),'fits a phone')
    p.close()

def wrong_state(b):
    p=client(b)
    p.evaluate("""()=>{const rx=(id,callsign,qth)=>handleLink({token:linkToken,event:'rx',data:{sourceId:id,callsign,destinationId:46001,streamId:'s'+id,registeredQth:qth}});
      window.rx=rx;rx('4608001','BI8SGG','Kunming · Macao · China');}""")
    wait_ui(p,"!!recentStations.get('4608001')?.point")
    got=p.evaluate("(()=>{const r=recentStations.get('4608001');return [r.point.region,r.point.lat,r.point.lon,$('remoteAddressDisplay').textContent]})()")
    check('昆明' in got[0] and 'Macao' not in got[0] and '有误' in got[0] and 24<got[1]<26 and 102<got[2]<104 and '昆明' in got[3],'city wins over a wrongly chosen state · '+got[0])
    p.evaluate("rx('4608002','XX9ZZ','Nowhere · Macao · China');rx('2628003','DL1ABC','Nowhere · Bavaria · Germany')")
    wait_ui(p,"!!recentStations.get('4608002')?.point&&!!recentStations.get('2628003')?.point")
    check(p.evaluate("recentStations.get('4608002').point.region.includes('澳门')&&recentStations.get('2628003').point.region.includes('德国 · Bavaria')&&recentStations.get('2628003').point.broad"),'unknown town falls back to the named region')
    check('地图未标出' not in p.locator('body').inner_text(),'nobody is left without a place')
    p.close()

with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--autoplay-policy=no-user-gesture-required'])
    try:
        voice(b,os.environ.get('SHOTS'));voice_ai(b,os.environ.get('SHOTS'));wrong_state(b)
        assert not issues,issues
    finally:b.close()
