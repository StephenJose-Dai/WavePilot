"""First installation, mandatory grants, transport recovery and map regressions.
All sensors, echo servers and native invocations are fixtures. No microphone opens.
"""
from ui import new, stub, check, wait_ui, app_url, sync_playwright, issues
import os


def install(browser, desktop=True, denied=False):
    p = new(browser, 1366 if desktop else 390, 830)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:false,desktop:'+str(desktop).lower()+'});'+"""
      window.firstInstall=true;window.inputsOpened=0;window.web='prompt';window.probes=[];
      window.sysDenied="""+str(denied).lower()+""";
      window.isDesktop="""+str(desktop).lower()+""";
      window.directOnly=false;window.ip6=false;window.webGrants=0;
      navigator.mediaDevices.getUserMedia=()=>{inputsOpened++;throw Error('capture before TX')};
      navigator.permissions.query=async({name})=>({state:name==='microphone'&&isDesktop?web:'granted'});
      const original=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async (n,a)=>{
        if(n==='shell_state')return {desktop:isDesktop,os:isDesktop?'windows':'ios'};
        if(n==='device_access'){
          if(a.kind==='mic')return sysDenied?'denied':'granted';
          if(a.kind==='web-mic'){webGrants++;web='granted';return web;}
          if(a.kind==='location')return {source:'Windows Wi-Fi',timestamp:Date.now(),coords:{latitude:25,longitude:118,accuracy:10}};
        }
        if(n==='get_public_ip'){
          probes.push(a);
          return !a.ipv6?'1.1.1.1':(a.direct||ip6&&!directOnly)?'2400:3200::1':null;
        }
        return original(n,a);
      }
    """)
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body="window.WAVEPILOT_MAP_CONFIG={provider:'amap',amapServiceKey:'fixture-service',amapKey:'fixture-js'}"))
    p.goto(app_url)
    return p


def prompts(p, desktop=True, refused=None):
    titles=['系统定位','麦克风','扬声器','应用数据存储','录音目录','网络连接','局域网访问']
    if desktop:
        titles.append('IP 区域估算')
    for i, title in enumerate(titles):
        p.wait_for_selector('#deviceConsent[open]')
        assert title in p.inner_text('#deviceTitle'), title
        assert p.evaluate("""!inputsOpened&&!webGrants&&!probes.length&&!launchAttempted&&document.querySelector('.app-shell').inert&&
            !ops.some(([n])=>['start_link','lookup_radioid_user','sync_hosts'].includes(n))""")
        if i==refused:
            p.click('#deviceConsent button[value=cancel]')
            return
        p.click('#deviceConsent button[value=allow]')


def denied_access(b):
    for os_denial in (False,True):
        p=install(b,denied=os_denial)
        prompts(p,refused=None if os_denial else 2)
        wait_ui(p,"accessRefused&&$('allowGps').disabled&&$('permissionErrorDetail').textContent.includes('退出')")
        wait_ui(p,"ops.some(([n,a])=>n==='shell_action'&&a.action==='quit')")
        check(p.evaluate("!launchAttempted&&!inputsOpened&&!probes.length"),'denial exits without network or capture '+('system' if os_denial else 'speaker'))
        p.close()


def startup(b):
    for desktop in (False,True):
        p=install(b,desktop)
        prompts(p,desktop)
        wait_ui(p,"launchAttempted&&!inputsOpened&&approvedDevice()&&storageProof.recording&&!$('gpsGate').classList.contains('visible')")
        check(p.evaluate("!isDesktop||webGrants===1&&$('ipFallbackConsent').checked"),'first launch verifies grants after individual prompts '+str(desktop))
        if not desktop:
            p.close()
            continue
        wait_ui(p,"!addressQuery&&probes.length===2&&!$('directIPv6').hidden")
        p.evaluate("""async()=>{nextIpCheck[1]=0;ip6=true;await refreshPublicIp()}""")
        check(p.evaluate("probes.length===3&&probes[2].ipv6&&probes.every(a=>!a.direct)&&localIpText().includes('IPv6')"),'IPv4 cache does not block IPv6 recovery')
        p.evaluate("async()=>{directOnly=true;await refreshPublicIp(true)}")
        check(p.evaluate("!networkInfo.publicIpv6&&!!networkInfo.publicIpv4&&!$('ipNote').hidden"),'missing address not retained or invented')
        p.evaluate("$('directIPv6').click()")
        wait_ui(p,"!addressQuery&&networkInfo.publicIpv6")
        check(p.evaluate("probes.filter(a=>a.direct).length===1&&probes.at(-1).ipv6"),'direct IPv6 only on explicit action')
        wait_ui(p,"mapOwnPosition.region.includes('泉州市')")
        p.evaluate("""()=>{
          window.initialAddress=addressId(mapOwnPosition);
          window.queryCount=ops.filter(([n])=>n==='amap_region').length;
          applyFix({timestamp:Date.now()+1,coords:{latitude:25.00008,longitude:118.00002,accuracy:10}});
          mapMessage({type:'geocode-failed',id:initialAddress,reason:'timeout'});
        }""")
        check(p.evaluate("""mapOwnPosition.lat===25.00008&&addressId(mapOwnPosition)===initialAddress&&
          sdkView().own.area.includes('泉州市')&&ops.filter(([n])=>n==='amap_region').length===queryCount"""),'jitter updates marker while keeping the address')
        p.evaluate("""()=>{
          applyFix({timestamp:Date.now()+10,coords:{latitude:25.005,longitude:118,accuracy:12}});
          mapMessage({type:'region',id:initialAddress,parts:['过期地址']});
        }""")
        wait_ui(p,"addressId(mapOwnPosition)!==initialAddress&&mapOwnPosition.region.includes('泉州市')")
        check(p.evaluate("ops.filter(([n])=>n==='amap_region').length>queryCount"),'movement refreshes region and discards stale response')
        p.evaluate("""()=>{$('bmPassword').value='temporary-value';$('rememberSecret').checked=false;return saveNetworkSecret()}""")
        check(p.evaluate("""$('keyringStatus').textContent.includes('本次')&&!ops.some(([n])=>n==='store_secret')"""),'temporary secret never saved without consent')
        p.evaluate("""()=>{$('iaxUser').value='unrelated';syncCredentialVisibility()}""")
        assert p.evaluate("$('bmPassword').value==='temporary-value'")
        p.evaluate("""()=>{$('accountEssid').value='03';syncCredentialVisibility()}""")
        check(p.evaluate("!$('bmPassword').value&&!$('rememberSecret').checked"),'changing DMR identity clears the previous scope')
        p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        startup(b)
        denied_access(b)
        assert not issues,issues
        b.close()
