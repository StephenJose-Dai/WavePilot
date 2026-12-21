"""Two-device ESSID policy, saved settings and speaker routing. No public network."""
from ui import new, stub, app_url, sync_playwright, issues, wait_ui, check, os
import json


def device(browser, platform, saved=None, auto=False):
    desktop=platform=='windows'
    p=new(browser,*((1440,960) if desktop else (390,820)))
    opts=dict(ready=True,login=False,auto=auto,desktop=desktop)
    p.add_init_script('('+stub+')('+json.dumps(opts)+');'+"""
    const old=JSON.parse(localStorage.getItem('wavepilot-app-full'));
    const saved="""+json.dumps(saved)+""";
    if(saved)old.essid=saved;else delete old.essid;
    localStorage.setItem('wavepilot-app-full',JSON.stringify(old));
    const invoke0=window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke=async(name,args)=>{
      if(name==='device_access'){
        if(args.kind==='mic')return 'granted';
        return {timestamp:Date.now(),source:'Windows Wi-Fi',coords:{latitude:23,longitude:115,accuracy:25}};
      }
      const out=await invoke0(name,args);
      if(name==="vault_open"||name==="vault_finish_import")out.settings["wp-mic-consent"]="1";
      if(name==='shell_state')out.os="""+json.dumps(platform)+""";
      return out;
    };
    Object.defineProperty(AudioContext.prototype,'setSinkId',{value:async function(id){
      window.lastOutput=id;
      Object.defineProperty(this,'sinkId',{configurable:true,value:id});
    }});
    """)
    p.goto(app_url)
    wait_ui(p,"!!events['radio-link']")
    return p


def test(b):
    phone=device(b,'android')
    check(phone.evaluate("nodeConfig().essid==='01'&&state.essid==='01'"),'fresh phone uses 01')
    phone.close()
    for saved in ['02','37','None']:
        old=device(b,'android',saved)
        check(old.evaluate("nodeConfig().essid===state.essid&&JSON.parse(credentialKey()).at(-1)===state.essid&&state.essid==="+json.dumps(saved)),
              'upgrade retains saved credential scope '+saved)
        old.close()
    old=device(b,'windows','35',True)
    wait_ui(old,"connecting")
    old.evaluate("handleLink({token:linkToken,event:'online',data:{dmrAudio:true}})")
    check(old.evaluate("$('applyEssid').disabled&&nodeConfig().essid==='35'"),'cannot change identity while online')
    old.evaluate("disconnectLink()")
    old.evaluate("navigate('accounts')")
    old.click('#applyEssid')
    check(old.evaluate("nodeConfig().essid==='02'&&state.essid==='02'&&!ops.some(([n])=>n==='store_secret')"),
          'manual change does not write credentials')
    old.close()
    pc=device(b,'windows',auto=True)
    wait_ui(pc,"connecting&&ops.some(([n])=>n==='start_link')")
    pc.evaluate("handleLink({token:linkToken,event:'online',data:{dmrAudio:true}})")
    check(pc.evaluate("$('rxPeerState').textContent.includes('热点 123456702 · TG 46001 · 尚未收到语音帧')"),
          'fresh PC uses 02 and shows no downlink before frame')
    pc.evaluate("""()=>{
      window.rx=(tg)=>handleLink({token:linkToken,event:'rx',data:{callsign:'T3STB',sourceId:'4613253',
          streamId:'A'+tg,info:'Slot2 Group 33',destinationId:tg,gatewayId:123456701}});
      rx(3100);
    }""")
    check(pc.evaluate("$('rxPeerState').textContent.includes('3100 与监听 TG 不同')"),'other TG identified')
    pc.evaluate("""()=>{
      rx(46001);
      window.pcm=()=>handleLink({token:linkToken,event:'pcm',data:{samples:Array(480).fill(123)}});
      pcm();
      syncOutputs([{kind:'audiooutput',deviceId:'usb-test',label:'USB'}]);
      $('playbackDevice').value='usb-test';
      $('playbackDevice').dispatchEvent(new Event('change'));
    }""")
    wait_ui(pc,"window.lastOutput==='usb-test'")
    check(pc.evaluate("$('rxPeerState').textContent.includes('已解码')"),'decoded and output device selected')
    pc.evaluate("syncOutputs([])")
    wait_ui(pc,"window.lastOutput===''")
    pc.evaluate("speaker.close()")
    pc.evaluate("pcm()")
    check(pc.evaluate("speaker.state!=='closed'&&$('playbackDevice').value===''"),'lost device and closed speaker recover')
    pc.close()
    check(not issues,'no uncaught UI errors')


if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        test(b)
        b.close()
