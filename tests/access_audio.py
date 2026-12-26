"""Synthetic platform permission events, real UI recorder and Rust WAV writer. No live mic or key."""
import os, struct, subprocess, tempfile, wave
from pathlib import Path
from ui import app_url, new, root, stub, wait_ui, sync_playwright, issues

def exercise(browser,platform,width,tmp,writer):
    p=new(browser,width,900)
    p.add_init_script('('+stub+')({ready:false,auto:false,login:false});window.variant="'+platform+'";'+"""
    window.systemMic=false;window.micAnswer='prompt';window.disk=false;window.requests=0;window.micCaptures=0;window.calls=[];
    navigator.mediaDevices.getUserMedia=()=>{micCaptures++;throw Error('unexpected capture')};
    const cmd=window.__TAURI__.core.invoke;
    if(variant.startsWith('android'))window.WaveAccess={postMessage(s){
        if(s==='mic'){systemMic=true;requests++}
        WaveAccess.onmessage({data:systemMic?'granted':'prompt'})
    }};
    if(variant.startsWith('android'))window.WaveFolders={postMessage(raw){
        const {id,cmd,path}=JSON.parse(raw);
        this.onmessage({data:JSON.stringify({id,ok:true,value:cmd==='save'?path:'primary:Documents/WavePilot'})});
    }};
    if(variant==='linux')navigator.permissions.query=async({name})=>({state:name==='geolocation'?'granted':'prompt'});
    window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='shell_state')return {desktop:['linux','windows','macos'].includes(variant),os:variant.startsWith('android')?'android':variant.startsWith('i')?'ios':variant};
        if(n==='device_access'){
          if(a.kind==='location')return {source:'Windows Wi-Fi',timestamp:Date.now(),coords:{latitude:24,longitude:119,accuracy:9}};
          if(a.request){systemMic=true;requests++}
          return systemMic?'granted':micAnswer;
        }
        if(n==='check_storage')return {data:true,recording:disk,directory:disk?'Recordings/':'',error:disk?'':'read only'};
        if(n==='record_pcm'){calls.push(a);return 'Recordings/'+a.name+'.wav'}
        return cmd(n,a);
    };
    """)
    p.goto(app_url)
    p.click('#allowGps')
    if platform=='windows':p.click('#allowTxMic')
    wait_ui(p,"$('permissionErrorDetail').textContent.includes('read only')")
    assert p.evaluate("!launchAttempted&&!micCaptures&&document.querySelector('.app-shell').inert")
    p.evaluate("disk=true")
    p.click('#allowGps')
    wait_ui(p,'launchAttempted')
    assert p.evaluate("!micCaptures&&(variant==='linux'||requests===1)")
    if platform=='windows':
        assert p.evaluate("gpsAccuracy===9&&fixQuality().includes('Windows Wi-Fi')&&state.gpsLat===24")
        assert p.evaluate("""()=>{
            $('acceptCoarse').checked=true;
            const ip={source:'Windows IP',timestamp:Date.now(),coords:{latitude:23,longitude:119,accuracy:3}};
            applyFix(ip);
            return coarseFix(ip)&&!coarseFix()&&state.gpsLat===24;
        }""")
    assert p.evaluate("""()=>{
        const el=$('accountCallsign');
        const blocked=params=>!el.dispatchEvent(new KeyboardEvent('keydown',{...params,bubbles:true,cancelable:true}));
        return !el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))&&
        ['a','x','p','z','r','f','t','s'].every(key=>blocked({key,ctrlKey:true}))&&
        ['c','v'].every(key=>!blocked({key,ctrlKey:true}))&&blocked({key:'F5'})&&blocked({key:'v',ctrlKey:true,shiftKey:true});
    }""")
    if platform in ('macos','ipad','iphone'):
        p.evaluate("""()=>{
          Object.defineProperty(navigator,'platform',{value:'MacIntel',configurable:true});
          document.execCommand=cmd=>{window.lastCommand=cmd;return true};
          const input=document.createElement('textarea');document.body.append(input);input.focus();
        }""")
        for key,command in (('c','copy'),('v','paste')):
            p.keyboard.press('Control+'+key)
            assert p.evaluate('window.lastCommand')==command
    chunks=p.evaluate("""async()=>{
        linkToken='test';connecting=true;
        const send=(event,data={})=>handleLink({token:linkToken,event,data});
        send('online',{dmrAudio:true});
        $('recordToggle').checked=true;$('recordUplink').checked=true;$('recordDownlink').checked=true;
        send('rx',{sourceId:1234567,streamId:'sample',destinationId:46001,callsign:'TEST'});
        for(let i=0;i<17;i++)send('pcm',{samples:Array(480).fill(-123)});
        send('end',{sourceId:1234567,streamId:'sample'});
        WavePilotRadioEvents.onTxStart({callsign:'LOCAL',sourceId:1234568,destinationId:46001});
        send('tx-pcm',{samples:Array(480).fill(456)});
        WavePilotRadioEvents.onTxEnd({});
        await writing;
        return calls;
    }""")
    assert len(chunks)==4 and chunks[2]['finish'] and chunks[3]['finish']
    for direction,frames,value in [('TX',480,456),('RX',8160,-123)]:
        parts=[c for c in chunks if '-'+direction+'-' in c['name']]
        assert len({c['id'] for c in parts})==1
        path=tmp/parts[0]['name']
        raw=b''.join(struct.pack('<'+'h'*len(c['pcm']),*c['pcm']) for c in parts)
        subprocess.run([str(writer),str(tmp),path.name],input=raw,check=True)
        with wave.open(str(path)+'.wav','rb') as wav:
            assert (wav.getframerate(),wav.getnchannels(),wav.getsampwidth(),wav.getnframes())==(8000,1,2,frames)
            assert wav.readframes(frames)==struct.pack('<h',value)*frames
    assert p.evaluate('!micCaptures')
    if platform=='windows':
        # A portable copy has no consent entry for its path. An undecided answer is
        # not a revocation and must not throw an approved session back to the gate.
        for answer in ('prompt','unknown'):
            p.evaluate("v=>{systemMic=false;micAnswer=v;recheckOnResume()}",answer)
            p.wait_for_timeout(250)
            assert p.evaluate("connected&&!$('gpsGate').classList.contains('visible')&&!accessRefused"),answer
        p.evaluate("micAnswer='denied';recheckOnResume()")
        wait_ui(p,"$('gpsGate').classList.contains('visible')&&!connected")
    p.close()
    print('PASS',platform,'gate, storage refusal, input policy, RX/TX PCM -> WAV',flush=True)

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as pw:
        tmp=Path(directory)
        rs=tmp/'run.rs'
        rs.write_text((root/'src-tauri/src/wav.rs').read_text()+'''
fn main(){
    use std::io::Read;
    let args:Vec<_>=std::env::args().collect();
    let mut track=Track::new(Path::new(&args[1]),"test".into(),&args[2]).unwrap();
    let mut bytes=Vec::new();std::io::stdin().read_to_end(&mut bytes).unwrap();
    let samples:Vec<_>=bytes.chunks_exact(2).map(|c|i16::from_le_bytes([c[0],c[1]])).collect();
    for c in samples.chunks(3840){track.append(c).unwrap();}
    track.finish().unwrap();
}''')
        writer=tmp/'run'
        subprocess.run(['rustc','--edition=2021','-Adead_code',str(rs),'-o',str(writer)],check=True)
        b=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        for platform,width in [('windows',1366),('macos',1366),('linux',1366),('iphone',393),('ipad',1024),('android',393),('androidpad',1024)]:
            d=tmp/platform
            d.mkdir()
            exercise(b,platform,width,d,writer)
        assert not issues,issues
        b.close()
