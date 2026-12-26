"""Handheld gateway page and single-contact export. The native side has its own tests in rig.rs."""
import os
from ui import new, stub, app_url, wait_ui, check, receive_first, sync_playwright, issues

NATIVE="""
  window.rigCalls=[];window.rigFail='';window.saved=[];
  const original=window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke=async(name,a={})=>{
    if(name==='rig_devices')return {inputs:[{id:'wasapi:in1',label:'AIOC Audio'},{id:'wasapi:in2',label:'Realtek'}],outputs:[{id:'wasapi:out1',label:'AIOC Audio'}],ports:[{id:'COM7',label:'All-In-One-Cable'}]};
    if(name==='modem_ports')return {ports:[{id:'/dev/serial/by-id/usb-OpenGD77',name:'/dev/ttyACM0',label:'OpenGD77'}]};
    if(name.startsWith('modem_')){rigCalls.push([name,a]);if(name==='modem_start'&&rigFail)throw rigFail;return null;}
    if(name.startsWith('rig_')){rigCalls.push([name,a]);if(name==='rig_start'&&rigFail)throw rigFail;return null;}
    if(name==='export_chunk'){if(a.op==='write')saved.push([a.name,new TextDecoder().decode(Uint8Array.from(atob(a.content),c=>c.charCodeAt(0)))]);return a.op==='finish'?'/tmp/'+a.name:'';}
    return original(name,a);
  };
"""
def page(b,width=1440,height=960):
    p=new(b,width,height)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true});'+NATIVE)
    p.goto(app_url);receive_first(p)
    p.evaluate("handleLink({token:linkToken,event:'end',data:{sourceId:'4613253',streamId:'stream-1'}});dmrReady=relayReady=true;paintDmr()")
    return p

def gateway(b,shots):
    p=page(b)
    wait_ui(p,'rig.listed')
    p.evaluate("navigate('audio')")
    check(p.evaluate("!rig.running&&!rigCalls.length"),'off by default, no capture without a choice')
    p.locator('#rigCard .switch').click()
    check(p.evaluate("!rig.running&&!rigCalls.length&&!$('rig-enabled').checked"),'incomplete settings do not start')
    p.select_option('#rig-input','wasapi:in1');p.select_option('#rig-output','wasapi:out1');p.select_option('#rig-port','COM7')
    p.locator('#rigCard .switch').click()
    wait_ui(p,'rig.running')
    s=p.evaluate("rigCalls.find(c=>c[0]==='rig_start')[1].setup")
    check(s['input']=='wasapi:in1' and s['port']=='COM7' and s['key']=='dtr' and set(s['params'])=={'threshold','hang','lead','tail','limit','inputGain','outputGain','slot','private','transmit','position'},'settings match the native contract')
    p.evaluate("rig.event({mode:'idle',level:-22,open:true,ptt:false})")
    check(p.evaluate("parseFloat($('rig-meter').style.width)>60"),'input level visible for setting the threshold')
    p.evaluate("rigCalls.length=0");p.fill('#rig-threshold','-28')
    check(p.evaluate("rigCalls.some(c=>c[0]==='rig_update'&&c[1].params.threshold===-28)"),'threshold applies while running')
    if shots:p.locator('#rigCard').screenshot(path=shots+'/rig.png')
    # A transmission from the handheld, with the window hidden.
    p.evaluate("""()=>{const send=(event,data={})=>handleLink({token:linkToken,event,data});window.send=send;
      rig.event({uplink:true});send('tx',{sourceId:1234567,destinationId:46001,streamId:'r1'});
      Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));}""")
    check(p.evaluate("transmitting&&capture?.rf&&activeQsoSegment.direction==='TX'&&!rigCalls.some(c=>c[1].op==='interrupt')"),'handheld transmission is logged and survives a minimised window')
    p.evaluate("()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));rig.event({uplink:false,reason:''});send('tx-end');}")
    check(p.evaluate("!transmitting&&!capture&&activeQsoSegment===null&&!rigCalls.some(c=>c[1].op==='interrupt')"),'ends cleanly')
    p.evaluate("()=>{rig.event({uplink:true});send('tx',{sourceId:1234567,destinationId:46001,streamId:'r2'});navigate('radio')}")
    check(p.locator('#rigConsole').is_visible() and '手台' in p.locator('#rigConsoleText').inner_text() and p.locator('#pttInstructionStop').inner_text()=='手台正在讲话','console shows who is transmitting')
    if shots:p.locator('.live-ptt-card').screenshot(path=shots+'/rig-console.png')
    p.click('#pttButton')
    check(p.evaluate("!transmitting&&!capture&&rigCalls.some(c=>c[1].op==='interrupt')"),'the button ends a stuck transmission')
    p.evaluate("()=>{rig.event({uplink:false,reason:''});rigCalls.length=0;capture={frames:[],args:{token:linkToken}};rig.event({uplink:true});}")
    check(p.evaluate("!capture.rf&&rigCalls.some(c=>c[1].op==='interrupt')"),'PC microphone keeps priority')
    p.evaluate("()=>{capture=null;rig.event({uplink:false,reason:''});rig.event({stopped:true,error:'音频设备已断开，请检查数据线'})}")
    check(p.evaluate("!rig.running&&state.rig.enabled&&logs.system.some(x=>x.message.includes('音频设备已断开'))"),'unplugged cable is reported')
    p.evaluate("navigate('audio')");p.set_viewport_size({'width':360,'height':780})
    check(p.evaluate("document.documentElement.scrollWidth<=innerWidth+1&&[...$('rigCard').querySelectorAll('button,input,select')].every(e=>!e.offsetWidth||e.getBoundingClientRect().right<=innerWidth)"),'card fits a phone')
    p.evaluate("rigFail='无法打开串口 COM7';rig.start()")
    wait_ui(p,"logs.system.some(x=>x.message.includes('无法打开串口'))")
    check(p.evaluate("!rig.running&&!state.rig.enabled"),'failed start is explained')
    p.close()

def dmr_handheld(b,shots):
    p=page(b)
    wait_ui(p,'modem.listed')
    p.evaluate("navigate('audio')")
    toggle=p.locator('#modemCard .switch')
    toggle.click()
    check(p.evaluate("!modem.running&&!rigCalls.length"),'no radio is opened without a port')
    p.select_option('#modem-port','/dev/serial/by-id/usb-OpenGD77')
    check('/dev/ttyACM0 · OpenGD77' in p.locator('#modem-port').inner_text(),'handheld is recognisable in the list')
    p.fill('#modem-frequency','439.5');p.locator('#modem-frequency').blur()
    toggle.click();wait_ui(p,'modem.running')
    s=p.evaluate("rigCalls.find(c=>c[0]==='modem_start')[1].setup")
    check(set(s)=={'port','baud','frequency','rxOffset','txOffset','power','rxLevel','txLevel','txDelay','txInvert','cc','limit','slot','transmit','locate','position'} and s['frequency']==439500000 and s['baud']==115200,'settings match the native contract')
    p.evaluate("modem.event({ready:true,description:'OpenGD77_HS v0.1.6',protocol:1});modem.event({talking:false,transmitting:false})")
    check('OpenGD77_HS' in p.locator('#modem-status').inner_text() and '439.5' in p.locator('#modem-hint').inner_text(),'firmware and channel settings are shown')
    p.evaluate("()=>{modem.event({mode:'DMR'});rigCalls.length=0}")
    p.select_option('#modem-locate','system')
    check(p.evaluate("rigCalls.at(-1)[1].live.locate==='system'") and '电脑的位置' in p.locator('#modem-locateHint').inner_text(),'position source applies while running')
    p.evaluate("$('locationBroadcastToggle').click()")
    check(p.evaluate("rigCalls.at(-1)[1].live.locate==='off'&&rigCalls.at(-1)[1].live.position===null"),'the sharing switch covers the handheld')
    p.evaluate("$('locationBroadcastToggle').click()");p.select_option('#modem-locate','auto')
    if shots:p.locator('#modemCard').screenshot(path=shots+'/modem.png')
    p.evaluate("""()=>{const send=(event,data={})=>handleLink({token:linkToken,event,data});window.send=send;navigate('radio');
      modem.event({talking:true,transmitting:false});send('tx',{rf:true,sourceId:+state.dmrid,destinationId:91,streamId:'m1'});
      Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));}""")
    check(p.evaluate("transmitting&&capture.modem&&activeQsoSegment.direction==='TX'&&String(activeQsoSegment.destinationId)==='91'&&!rigCalls.some(c=>c[0]==='modem_interrupt')"),'handheld call is logged with its own talkgroup, also when minimised')
    p.evaluate("()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))}")
    check(p.locator('#modemConsole').is_visible() and '正在发往网络' in p.locator('#modemConsoleText').inner_text(),'console shows the handheld')
    p.evaluate("()=>send('tx-report',{position:true,source:'handheld'})")
    check('手台 GPS' in p.locator('#remoteGpsDisplay').inner_text(),'position names its source')
    p.evaluate("()=>{modem.event({talking:false,transmitting:false});send('tx-end')}")
    check(p.evaluate("!transmitting&&!capture&&!rigCalls.some(c=>c[0]==='modem_interrupt')"),'ends cleanly')
    p.evaluate("()=>{send('tx',{rf:true,sourceId:4600031,destinationId:91,streamId:'m2'})}")
    check(p.evaluate("activeQsoSegment.callsign!==state.callsign&&String(activeQsoSegment.sourceId)==='4600031'"),'another operator is not logged under the own callsign')
    p.click('#pttButton')
    check(p.evaluate("!transmitting&&!capture&&rigCalls.some(c=>c[0]==='modem_interrupt')&&!rigCalls.some(c=>c[0]==='rig_action')"),'the button ends a stuck transmission')
    p.evaluate("()=>{send('tx-end');rigCalls.length=0;dmrReady=false;$('modeSelect').value='YSF';modem.event({talking:true,transmitting:false});send('tx',{rf:true,callsign:'BG5WLW',destinationId:'ALL',streamId:'y1',info:'YSF'})}")
    check(p.evaluate("transmitting&&activeQsoSegment.callsign==='BG5WLW'") and 'DG-ID' in p.locator('#modem-hint').text_content(),'C4FM radio is logged too')
    p.evaluate("()=>{modem.event({talking:false});send('tx-end');modem.event({unsupported:'YSF'})}")
    check('不支持 YSF' in p.locator('#modemConsoleText').inner_text(),'a DMR-only handheld says so')
    p.evaluate("()=>{modem.event({mode:'DMR'});dmrReady=true;$('modeSelect').value='DMR'}")
    p.evaluate("()=>{send('tx-end');rigCalls.length=0;state.rig={input:'wasapi:in1',output:'wasapi:out1',key:'vox',squelch:'vox'};return rig.start()}")
    check(p.evaluate("rig.running&&!modem.running&&rigCalls.findIndex(c=>c[0]==='modem_stop')<rigCalls.findIndex(c=>c[0]==='rig_start')"),'only one radio at a time')
    p.evaluate("modem.start()");wait_ui(p,'modem.running&&!rig.running')
    p.evaluate("modem.event({stopped:true,error:'设备已断开'})")
    check(p.evaluate("!modem.running&&state.modem.enabled&&logs.system.some(x=>x.message.includes('设备已断开'))"),'unplugged handheld is reported and reconnects next time')
    p.evaluate("navigate('audio')");p.set_viewport_size({'width':360,'height':780})
    check(p.evaluate("document.documentElement.scrollWidth<=innerWidth+1&&[...$('modemCard').querySelectorAll('button,input,select')].every(e=>!e.offsetWidth||e.getBoundingClientRect().right<=innerWidth)"),'card fits a phone')
    p.close()

def single_export(b,shots):
    p=page(b)
    p.evaluate("""()=>{for(const [id,call] of [['4600031','BD4RQ'],['4600032','BH1TYG']]){
        beginRxTalkspurt({sourceId:id,callsign:call,streamId:id,destinationId:46001});endRxTalkspurt({streamId:id});}
      const other=normalizeQsoSession({...activeQsoSession,id:'other',participants:[{key:'x',callsign:'BA9ZZZ',sourceId:'4600099'}],status:'done'});
      qsoRecords.push(other);qsoSegments.push({id:'os',sessionId:'other',direction:'RX',callsign:'BA9ZZZ',sourceId:'4600099',startAtMs:Date.now(),sequence:1});
      navigate('qso');renderQso();}""")
    rows=p.locator('#qsoRows tr')
    check(rows.count()==2 and p.locator('#qsoRows button:text-is("导出")').count()==2,'each record has its own export')
    if shots:p.screenshot(path=shots+'/qso.png')
    i=p.evaluate("[...$('qsoRows').children].findIndex(r=>r.textContent.includes('BA9ZZZ'))")
    rows.nth(i).locator('button:text-is("导出")').click()
    wait_ui(p,'saved.length===1&&!exportReport.busy')
    name,text=p.evaluate('saved[0]')
    check(name.startswith('WavePilot-QSO-20') and name.endswith('-BA9ZZZ.csv') and 'BA9ZZZ' in text and 'BD4RQ' not in text and text.count('\r\n')==2,'only the chosen contact is written')
    rows.nth(1-i).locator('button:text-is("详情")').click()
    if shots:p.screenshot(path=shots+'/qso-detail.png')
    p.click('#qsoDetailExport')
    wait_ui(p,'saved.length===2&&!exportReport.busy')
    text=p.evaluate('saved[1][1]')
    check('BD4RQ' in text and 'BH1TYG' in text and 'BA9ZZZ' not in text,'export from the details')
    p.locator('.qso-talk-item',has_text='BH1TYG').locator('summary').click()
    p.locator('.qso-talk-item',has_text='BH1TYG').locator('.talk-export').click()
    wait_ui(p,'saved.length===3&&!exportReport.busy')
    name,text=p.evaluate('saved[2]')
    check(name.endswith('-RX-BH1TYG.csv') and text.count('发言明细')==1,'single transmission')
    p.click('#closeComponent');p.click('#exportQso')
    wait_ui(p,'saved.length===4&&!exportReport.busy')
    name,text=p.evaluate('saved[3]')
    check(name=='WavePilot-QSO-and-Talkspurts.csv' and 'BA9ZZZ' in text and 'BD4RQ' in text,'complete export unchanged')
    p.close()

if __name__=='__main__':
    shots=os.getenv('SHOTS')
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        gateway(b,shots);dmr_handheld(b,shots);single_export(b,shots)
        check(not issues,'no uncaught errors')
        b.close()
