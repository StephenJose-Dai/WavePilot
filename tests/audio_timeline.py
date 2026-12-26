"""Isolated console, metadata, Windows and PTT regression fixtures. No live devices."""
import os
from ui import check, client, wait_ui, issues, sync_playwright

def timeline(b,width,height):
    p=client(b,width,height)
    p.evaluate("""()=>{
      const s=activeQsoSegment;
      for(let i=2;i<=80;i++)qsoSegments.push({...s,id:'t'+i,sequence:i,callsign:'CALL'+i,
         time:'2026/12/18 13:00:00',duration:'00:00:05',direction:i%3?'RX':'TX',
         startAtMs:s.startAtMs+i*10000,endTime:'13:00:05'});
      showQsoDetail(activeQsoSession);
    }""")
    wait_ui(p,"$('qsoTalkTimeline').scrollHeight>$('qsoTalkTimeline').clientHeight")
    check(p.evaluate("""$('qsoTalkTimeline').clientHeight>=innerHeight*.4&&
      !$('talkScroll').disabled&&$('talkScroll').getBoundingClientRect().height>=innerHeight*.4&&
      $('qsoTalkTimeline').scrollWidth<=$('qsoTalkTimeline').clientWidth"""),'visible scrollbar and compact rows '+str(width))
    bar=p.locator('#talkScroll').bounding_box()
    p.mouse.click(bar['x']+bar['width']/2,bar['y']+bar['height']/2)
    wait_ui(p,"$('qsoTalkTimeline').scrollTop>100")
    p.click('#talkFirst')
    wait_ui(p,"$('qsoTalkTimeline').scrollTop===0")
    p.click('#talkNext')
    wait_ui(p,"$('qsoTalkTimeline').scrollTop>50")
    p.click('#talkLast')
    wait_ui(p,"$('talkLast').disabled")
    p.click('#qsoTalkTimeline details:last-child summary')
    wait_ui(p,"$('qsoTalkTimeline').lastElementChild.open")
    p.evaluate('refreshQsoViews()')
    check(p.evaluate("""$('qsoTalkTimeline').lastElementChild.open&&$('qsoTalkTimeline').scrollTop>50&&
      $('qsoDetailSegmentCount').textContent.endsWith('/ 80 段')"""),'active session retains reading position and row state')
    p.click('#talkFirst')
    wait_ui(p,"$('qsoTalkTimeline').scrollTop===0")
    p.click('#talkExpand')
    wait_ui(p,"$('talkExpand').disabled&&document.querySelectorAll('#qsoTalkTimeline details[open]').length===80")
    p.evaluate("qsoSegments.push({...qsoSegments.at(-1),id:'t81',sequence:81});refreshQsoViews()")
    wait_ui(p,"document.querySelectorAll('#qsoTalkTimeline details[open]').length===81")
    p.click('#talkCollapse')
    wait_ui(p,"$('talkCollapse').disabled&&!document.querySelector('#qsoTalkTimeline details[open]')")
    check(p.evaluate("$('talkExpand').getBoundingClientRect().right<=innerWidth"),'expand and collapse all with live refresh')
    p.close()

def checks(b):
    p=client(b)
    check(p.evaluate("""state.fontScale===100&&$('fontValue').textContent==='100%'&&
      $('locationBroadcastToggle').checked&&!$('txGps')&&txPosition()?.length===3"""),'100% and GPS sharing default')
    p.evaluate("$('locationBroadcastToggle').click()")
    check(p.evaluate("!$('locationBroadcastToggle').checked&&!txPosition()"),'single-click location opt out')
    p.evaluate("$('locationBroadcastToggle').click();fixTimestamp=Date.now()-120000")
    check(p.evaluate("txPosition()?.length===3"),'stationary desktop keeps sharing its last verified fix')
    p.evaluate("fixTimestamp=Date.now()-601000")
    check(p.evaluate("$('locationBroadcastToggle').checked&&!txPosition()"),'stale fix excluded')
    p.evaluate("fixTimestamp=Date.now();fixProvider='Windows IP'")
    check(p.evaluate("!txPosition()&&positionBlock().includes('大致位置')"),'Windows IP excluded by default, with a reason')
    p.evaluate("$('shareCoarseToggle').click()")
    check(p.evaluate("state.shareCoarse&&txPosition()?.[2]>500"),'explicit choice shares a coarse position as coarse')
    p.evaluate("$('shareCoarseToggle').click()")
    p.evaluate("""async()=>{
      window.sends=[];window.writes=[];window.micOps=[];window.inputs=[];window.web=0;
      await storage.setItem('wp-mic-consent','1');
      shell.os='windows';shell.remoteSession=true;
      navigator.mediaDevices.enumerateDevices=async()=>inputs;
      navigator.mediaDevices.getUserMedia=async()=>{web++;throw Error('unexpected web input')};
      const old=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='check_storage')return {data:true,recording:true,directory:'D:/WavePilot/Recordings'};
        if(n==='record_pcm'){writes.push(a);return a.folder+'/'+a.name+'.flac';}
        if(n==='device_access'&&a.kind==='mic')return 'granted';
        if(n==='dmr_pcm'){sends.push(a);return;}
        if(n==='windows_input'){
          if(a.op==='list')return [{deviceId:'wasapi:remote',label:'Remote Audio'},{deviceId:'wasapi:real',label:'Microphone Array'}];
          micOps.push(a);
          if(a.op==='stop')return;
          await new Promise(resolve=>setTimeout(resolve,60));return Array(480).fill(1500);
        }
        return old(n,a);
      };
      await syncMicInputs();await probeStorage();
      $('recordFormat').value='flac';$('recordToggle').checked=true;persist();
      recordAudio('RX',[1,2,3]);flushTrack(true);await writing;
    }""")
    check(p.evaluate("""$('recordFormat').options.length===4&&$('recordPath').value==='D:/WavePilot/Recordings'&&
      writes[0].format==='flac'&&writes[0].folder===$('recordPath').value&&
      state.recordPath==='Recordings/'&&state.recordFormat==='flac'"""),'verified absolute recording folder, portable preference and format passed to writer')
    check(p.evaluate("""$('captureDevice').value==='wasapi:real'&&$('captureDevice').options.length===2&&
      !web&&!micOps.length"""),'native host endpoint before RDP with empty WebView2, no launch capture')
    p.evaluate("""()=>{dmrReady=true;fixProvider='Windows Wi-Fi';fixTimestamp=Date.now();paintDmr();void toggleDmr();}""")
    wait_ui(p,'sends.length>0')
    check(p.evaluate("""micOps[0].op==='start'&&micOps[0].device==='wasapi:real'&&
       !web&&sends[0].pcm.length===480&&sends[0].position?.length===3"""),'only PTT starts native PCM and shares valid position')
    p.evaluate("$('locationBroadcastToggle').click()")
    wait_ui(p,'sends.some(a=>a.pcm.length===480&&a.position===null)')
    p.evaluate("endCapture()")
    p.wait_for_timeout(130)
    check(p.evaluate("micOps.at(-1).op==='stop'&&!capture&&!sends.at(-1).pcm.length"),'stopped native stream and no late buffer')
    p.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,executable_path=os.environ.get('CHROMIUM'))
        try:
            checks(b)
            timeline(b,1366,768)
            timeline(b,390,844)
            assert not issues,issues
        finally:
            b.close()
