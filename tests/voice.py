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
        voice(b,os.environ.get('SHOTS'));wrong_state(b)
        assert not issues,issues
    finally:b.close()
