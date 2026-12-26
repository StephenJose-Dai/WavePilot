"""Database updates, local caller lookup, own alias/position report and portable microphone fallback."""
import os
from ui import new, stub, app_url, wait_ui, check, receive_first, sync_playwright, issues

NATIVE="""
  window.calls=[];window.fail={};window.bookStatus={dmr:{count:0,updatedAt:0},nxdn:{count:0,updatedAt:0}};
  const original=window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke=async(name,a={})=>{
    if(name==='shell_state')return {...await original(name,a),os:window.testOs||'linux'};
    if(name==='callbook_status')return bookStatus;
    if(name==='sync_hosts'){
      calls.push([name,a.mode]);
      if(fail[a.mode])throw Error('offline');
      return {hosts:[{name:'NEW_'+a.mode,address:'radio.example.org',port:62031}]};
    }
    if(name==='callbook_update'){
      calls.push([name,a.kind,a.customUrl,a.source]);
      if(window.holdBook)await new Promise((ok,no)=>{window.finishBook=ok;window.stopBook=no;});
      if(fail[a.kind])throw Error('HTTP 503');
      return bookStatus[a.kind]={count:a.kind==='dmr'?300123:11035,updatedAt:Date.now(),source:'x',sourceName:'RadioID.net',added:12,changed:3,removed:0,unchanged:false};
    }
    if(name==='callbook_cancel'){calls.push([name]);stopBook('已取消');return null;}
    if(name==='callbook_lookup'){
      calls.push([name,a.mode,a.query]);
      return {'4615910':{callsign:'BG5WLW',dmrId:'4615910',name:'Stephen',qth:'Zhangzhou · Fujian · China'},
        '1200':{callsign:'BH1TYG',dmrId:'1200',name:'Li',qth:'Beijing · China'},
        'BD4RQ':{callsign:'BD4RQ',dmrId:'4604000',name:'Wang',qth:'Nanjing · Jiangsu · China'}}[a.query]||null;
    }
    if(name==='lookup_radioid_user'&&window.apiDown)throw Error('offline');
    return original(name,a);
  };
"""
def page(b,width=1440,height=960,extra=''):
    p=new(b,width,height)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true});'+NATIVE+extra)
    p.goto(app_url)
    receive_first(p)
    return p

def updates(b,shots):
    p=page(b)
    p.evaluate("navigate('servers')")
    p.wait_for_timeout(300)
    p.evaluate("calls.length=0")
    check('尚未下载' in p.locator('#db-dmr small').inner_text() and p.evaluate("!$('dbAuto').checked&&$('dbEvery').disabled"),'automatic updates are opt-in')
    p.click('#dbUpdateAll')
    wait_ui(p,"!$('dbUpdateAll').disabled&&databases.status.nxdn.count===11035")
    check(p.evaluate("calls.filter(c=>c[0]==='sync_hosts').map(c=>c[1]).join()==='DMR,M17,YSF,FCS,P25,NXDN,REF,XRF,DCS'&&calls.filter(c=>c[0]==='callbook_update').map(c=>c[1]).join()==='dmr,nxdn'"),'one button updates all protocols and both callsign books')
    check('300,123' in p.locator('#db-dmr small').inner_text() and '9 / 9' in p.locator('#db-hosts small').inner_text() and p.evaluate("allHosts('YSF').some(h=>h.name==='NEW_YSF')"),'counts and update times shown')
    if shots:p.locator('#databaseCard').screenshot(path=shots+'/database.png')
    p.evaluate("fail={nxdn:true,P25:true};calls.length=0;databases.updateAll()")
    wait_ui(p,"!$('dbUpdateAll').disabled&&calls.length===11")
    check('11,035' in p.locator('#db-nxdn small').inner_text() and '保留原有' in p.locator('#db-nxdn small').inner_text() and 'P25' in p.locator('#db-hosts small').inner_text() and p.evaluate("allHosts('P25').some(h=>h.name==='NEW_P25')"),'failures are named and keep the previous data')
    p.evaluate("fail={};calls.length=0;databases.updateHosts().then(()=>databases.updateBook('nxdn'))")
    wait_ui(p,"!$('dbUpdateAll').disabled&&calls.length===10")
    # Automatic: nothing is due yet, then each part follows the chosen interval.
    p.evaluate("calls.length=0")
    p.locator('label:has(#dbAuto)').click()
    p.select_option('#dbUnit','hour');p.fill('#dbEvery','6');p.locator('#dbEvery').blur()
    p.wait_for_timeout(200)
    check(p.evaluate("!calls.length&&state.dbAuto&&state.dbEvery===6&&state.dbUnit==='hour'") and '每 6 小时' in p.locator('#dbAutoHint').inner_text(),'interval saved, no request before it is due')
    p.evaluate("""()=>{
      const old=Date.now()-7*3600000;
      for(const m of MODES.filter(m=>m!=='IAX'))directoryRecord(m).at=m==='M17'?Date.now():old;
      databases.status.dmr.updatedAt=databases.status.nxdn.updatedAt=old;return databases.tick();
    }""")
    check(p.evaluate("calls.length===8&&!calls.some(c=>c[1]==='M17'||c[0]==='callbook_update')"),'only overdue lists are refreshed, books at most once a day')
    p.evaluate("calls.length=0;databases.status.dmr.updatedAt=Date.now()-25*3600000;fail={dmr:true};databases.tick()")
    wait_ui(p,"calls.length===1&&!databases.status.dmr.busy&&!$('dbUpdateAll').disabled")
    p.evaluate("databases.tick()");p.wait_for_timeout(100)
    check(p.evaluate("calls.length===1"),'automatic retry waits after a failure')
    p.fill('#dbEvery','9999');p.locator('#dbEvery').blur()
    check(p.input_value('#dbEvery')=='720','interval is limited')
    check('自动' in p.locator('#dbSourceSelect option:checked').inner_text() and not p.locator('#dbSource').is_visible(),'several built-in sources, automatic by default')
    p.evaluate("fail={};window.holdBook=true;void databases.updateBook('dmr')")
    wait_ui(p,"!!window.finishBook")
    send=lambda v:p.evaluate("v=>events['callbook-progress']({payload:{kind:'dmr',...v}})",v)
    send({'stage':'connect','source':'jsDelivr 镜像','failed':'RadioID.net 速度过慢'})
    check('RadioID.net 速度过慢' in p.locator('#db-dmr small').inner_text() and p.evaluate("$('db-dmr').querySelector('.database-progress').classList.contains('unknown')"),'a change of source is explained')
    send({'stage':'download','source':'jsDelivr 镜像','bytes':8700000,'totalBytes':17400000,'speed':870000,'rows':160000,'totalRows':320000})
    line=p.locator('#db-dmr small').inner_text()
    check(all(x in line for x in ['8.7 MB / 17.4 MB','870 KB/s','160,000 / 约 320,000 条','约 10 秒']) and p.evaluate("$('db-dmr').querySelector('.database-progress i').style.width.startsWith('50')"),'progress, speed and totals · '+line)
    if shots:p.locator('#databaseCard').screenshot(path=shots+'/database-progress.png')
    p.evaluate("window.holdBook=false;finishBook()")
    wait_ui(p,"!$('dbUpdateAll').disabled")
    check('新增 12 · 修改 3' in p.locator('#db-dmr small').inner_text(),'result names what changed')
    p.evaluate("window.finishBook=null;window.holdBook=true;calls.length=0;void databases.updateAll()")
    wait_ui(p,"!!window.finishBook")
    check('2 / 3' in p.locator('#dbUpdateAll').inner_text(),'overall step')
    p.locator('#db-dmr button').click()
    wait_ui(p,"!$('dbUpdateAll').disabled")
    check(p.evaluate("calls.some(c=>c[0]==='callbook_cancel')&&!calls.some(c=>c[1]==='nxdn')") and '已取消' in p.locator('#db-dmr small').inner_text(),'cancelling stops the rest and keeps the data')
    p.evaluate("window.holdBook=false")
    p.select_option('#dbSourceSelect','custom')
    p.fill('#dbSource','ftp://bad');p.locator('#dbSource').blur()
    check(p.input_value('#dbSource')=='','invalid source rejected')
    p.fill('#dbSource','https://example.org/ids');p.locator('#dbSource').blur()
    p.evaluate("calls.length=0;fail={}");p.locator('#db-dmr button').click()
    wait_ui(p,"calls.some(c=>c[0]==='callbook_update'&&c[2]==='https://example.org/ids')")
    p.set_viewport_size({'width':360,'height':780})
    check(p.evaluate("document.documentElement.scrollWidth<=innerWidth+1&&[...$('databaseCard').querySelectorAll('button,input,select')].every(e=>e.getBoundingClientRect().right<=innerWidth)"),'database card fits a phone')
    if shots:p.locator('#databaseCard').screenshot(path=shots+'/database-phone.png')
    wait_ui(p,'pendingWrites.size===0')
    p.reload();receive_first(p)
    check(p.evaluate("$('dbAuto').checked&&$('dbEvery').value==='720'&&$('dbUnit').value==='hour'&&$('dbSource').value==='https://example.org/ids'"),'schedule survives a restart')
    p.close()

def callers(b):
    p=page(b,extra="window.apiDown=true;bookStatus={dmr:{count:3,updatedAt:1},nxdn:{count:3,updatedAt:1}};")
    p.evaluate("handleLink({token:linkToken,event:'rx',data:{sourceId:4615910,destinationId:46001,streamId:'a',gatewayId:461591002}})")
    wait_ui(p,"$('remoteCallsignDisplay').textContent==='BG5WLW Stephen'")
    check(p.evaluate("activeQsoSegment.registeredQth.includes('Zhangzhou')"),'DMR caller named from the local book while RadioID is unreachable')
    for mode,data,name in [('NXDN','{sourceId:1200,destinationId:10}','BH1TYG Li'),('YSF',"{callsign:'BD4RQ',destinationId:'ALL'}",'BD4RQ Wang')]:
        p.evaluate("([mode])=>{$('modeSelect').value=mode;activeQsoSession.mode=mode}",[mode])
        p.evaluate("handleLink({token:linkToken,event:'rx',data:"+data+"})")
        wait_ui(p,"$('remoteCallsignDisplay').textContent==='"+name+"'")
        check(True,mode+' caller named from the local book')
    p.close()

def unlocated_stations(b):
    p=page(b)
    p.evaluate('''()=>{
      const base=window.__TAURI__.core.invoke;window.tries=0;
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='lookup_radioid_user'){
          if(a.query==='4600001'){if(++tries<3)throw Error('timeout');return {callsign:'BD4RQ',dmrId:a.query,name:'W',qth:'Nanjing · Jiangsu · China'};}
          if(a.query==='4600002')return {callsign:'BH1TYG',dmrId:a.query,name:'L',qth:'Gulou · Jiangsu · China'};
          if(a.query==='4600003')return {callsign:'BA4VZY',dmrId:a.query,name:'Z',qth:''};
          if(a.query==='4600004'){window.dead=(window.dead||0)+1;throw Error('timeout');}
        }
        return base(n,a);
      };
      for(const id of [4600001,4600002,4600003,4600004]){
        handleLink({token:linkToken,event:'rx',data:{sourceId:id,destinationId:46001,streamId:'s'+id}});
        handleLink({token:linkToken,event:'end',data:{sourceId:id,streamId:'s'+id}});
      }
      window.round=()=>{for(const r of recentStations.values())if(!r.lastDirectory)r.checkDirectoryAt=0;for(const c of callerCache.values())if(c.failed)c.until=0;expireStations();};
    }''')
    wait_ui(p,"tries===1&&recentStations.get('4600002').point&&dead===1")
    for _ in range(8):
        p.evaluate('round()');p.wait_for_timeout(60)
    wait_ui(p,"recentStations.get('4600001').point")
    roster=p.evaluate("$('stationRoster').textContent")
    check('BD4RQ · 登记地' in roster and p.evaluate('tries===3'),'lookup is finished after the speaker has stopped')
    check('BH1TYG · 仅省级位置' in roster and p.evaluate("(()=>{const r=recentStations.get('4600002');return r.point.broad&&!qsoSegments.find(s=>s.sourceId==='4600002').remoteFix})()"),'ambiguous city falls back to the province without a logged fix')
    check('BA4VZY · 仅省级位置 · 江苏省（按呼号归属）' in roster and 'ID 4600004' in roster and p.evaluate('dead===5'),'missing registration falls back to the callsign province and retries are limited')
    check(p.evaluate("Object.keys({Anhui:1,Fujian:1,Gansu:1,Guangdong:1,Guangxi:1,Guizhou:1,Hainan:1,Hebei:1,Heilongjiang:1,Henan:1,Hubei:1,Hunan:1,'Inner Mongolia':1,Jiangsu:1,Jiangxi:1,Jilin:1,Liaoning:1,Ningxia:1,Qinghai:1,Shaanxi:1,Shandong:1,Shanxi:1,Sichuan:1,Tibet:1,Xinjiang:1,Yunnan:1,Zhejiang:1,Beijing:1,Shanghai:1,Tianjin:1,Chongqing:1}).filter(n=>!stationPlaces.province(n+' · China')).join()")=='','every province has a reference point')
    check(p.evaluate("!stationPlaces.province('Georgia · United States')&&!stationPlaces.province('China')"),'no guess without a Chinese province')
    p.evaluate('''()=>{const t=Date.now();state.gpsMode='system';state.gpsLat=25;state.gpsLon=118;gpsAccuracy=20;fixProvider='Windows Wi-Fi';fixTimestamp=t-59000;fixConfirmedAt=0;
      applyFix({coords:{latitude:25.0005,longitude:118,accuracy:150},timestamp:t});}''')
    check(p.evaluate("gpsAccuracy===20&&fixAge()<2000"),'an agreeing reading keeps the precise fix current')
    p.evaluate("fixConfirmedAt=0;applyFix({coords:{latitude:25.5,longitude:118,accuracy:150},timestamp:Date.now()})")
    check(p.evaluate("fixAge()>50000"),'a reading elsewhere does not')
    p.close()

def speaking_card(b,shots):
    """The card must be useful while the station is still talking."""
    p=page(b)
    card=lambda:p.evaluate("['remoteCallsignDisplay','remoteAddressDisplay','remoteGpsDisplay'].map(i=>$(i).textContent)")
    p.evaluate("""()=>{
      const base=window.__TAURI__.core.invoke;window.mode='down';window.asked=0;
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n!=='lookup_radioid_user')return base(n,a);
        asked++;if(mode==='down')throw Error('timeout');
        if(mode==='none')throw Error('RadioID.net 没有返回匹配记录');
        return {callsign:'BD4RQ',dmrId:a.query,name:'W',qth:mode==='odd'?'Xyzzy Road · China':'Nanjing · Jiangsu · China'};
      };
      window.rx=(id,s)=>handleLink({token:linkToken,event:'rx',data:{sourceId:id,destinationId:46001,streamId:s}});
      rx(4600011,'a');
      window.first=['remoteCallsignDisplay','remoteAddressDisplay','remoteGpsDisplay'].map(i=>$(i).textContent);
    }""")
    first=p.evaluate('first')
    check(first[1]=='正在查询登记地…' and first[2]=='尚未收到对方 GPS','lookup progress is shown, not a missing position')
    wait_ui(p,"$('remoteAddressDisplay').textContent.includes('稍后重试')")
    p.evaluate("handleLink({token:linkToken,event:'alias',data:{sourceId:4600011,streamId:'a',talkerAlias:'BG5WLW Stephen'}})")
    wait_ui(p,"$('remoteAddressDisplay').textContent==='福建省（按呼号归属）'")
    check(card()[0].startswith('BG5WLW') and p.evaluate("!activeQsoSegment.remoteFix&&mapDistanceText()==='对方仅有省级位置'"),'alias supplies callsign and province while RadioID is down')
    if shots:p.locator('.live-remote-card').screenshot(path=shots+'/speaking.png')
    delay=p.evaluate("callerCache.get('4600011').until-Date.now()")
    check(0<delay<=5000,'first retry follows within seconds')
    p.evaluate("()=>{mode='ok';callerCache.get('4600011').until=0;recentStations.get('4600011').checkDirectoryAt=0;expireStations()}")
    wait_ui(p,"$('remoteCallsignDisplay').textContent==='BD4RQ W'&&$('remoteAddressDisplay').textContent.includes('南京市')")
    check(True,'directory result replaces the estimate during the same call')
    p.evaluate("mode='odd';rx(4600012,'b')")
    wait_ui(p,"$('remoteAddressDisplay').textContent.includes('江苏省')")
    check('未能定位' not in p.evaluate("$('stationRoster').textContent"),'unresolvable registration still names the province')
    p.evaluate("()=>{mode='down';qsoSegments.push({id:'old',direction:'RX',sessionId:'before',sourceId:'4600013',callsign:'BH1TYG',displayName:'Li',registeredQth:'Beijing · Beijing · China'});rx(4600013,'c')}")
    check(card()[0]=='BH1TYG Li' and 'Beijing' in card()[1],'a station from the log is named immediately')
    got=p.evaluate("""()=>Object.fromEntries(['BG5WLW','BD3GEC','BH2XRI','BD4RQ','BA4VZY','BR8AA','BG7YA','BD0GA','BG9MAA/7','BV2AB','BM2ABC','W1ABC','BG4Y','BT0ABC'].map(c=>[c,stationPlaces.byCallsign(c)?.label.replace('（按呼号归属）','')||'']))""")
    check(got=={'BG5WLW':'福建省','BD3GEC':'内蒙古自治区','BH2XRI':'辽宁省','BD4RQ':'江苏省','BA4VZY':'江苏省','BR8AA':'四川省','BG7YA':'海南省','BD0GA':'西藏自治区','BG9MAA/7':'宁夏回族自治区','BV2AB':'','BM2ABC':'','W1ABC':'','BG4Y':'','BT0ABC':''},'callsign areas')
    p.close()

def access_path(b,shots):
    p=page(b,extra="""
      const bmBase=window.__TAURI__.core.invoke;window.feed=null;window.link='listening';window.asked=[];
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='bm_access'){asked.push([a.sourceId,a.destinationId]);return {state:link,access:feed};}
        if(n==='bm_device')return {460501:{callsign:'BR5AA',hardware:'Hytera RD980',firmware:'A8.05',city:'Fuzhou'},
          461591002:{callsign:'BG5WLW',hardware:'MMDVM_WavePilot',firmware:'20261213',city:''}}[a.id]||{callsign:'',hardware:'',firmware:'',city:''};
        return bmBase(n,a);
      };""")
    p.evaluate("""()=>{window.rx=(id,s,gw)=>handleLink({token:linkToken,event:'rx',data:{sourceId:id,destinationId:46001,streamId:s,gatewayId:gw}});
      asked.length=0;window.auth='dmr';networkAuth=()=>auth;rx(4600021,'a',123456702);}""")
    check(p.locator('#peerAccess').inner_text()=='当前节点未提供' and p.evaluate('!asked.length'),'own gateway number is not passed off as the other side, no query outside BrandMeister')
    p.evaluate("rx(4600022,'b',460502)")
    check(p.locator('#peerAccess').inner_text()=='中继 · 460502','gateway reported by the server')
    p.evaluate("()=>{auth='bm';rx(4600023,'c',123456702)}")
    check(p.locator('#peerAccess').inner_text()=='正在查询…','lookup in progress')
    p.evaluate("feed={contextId:460501,linkName:'Hytera Multi-Site Connect',linkCall:''}")
    wait_ui(p,"$('peerAccess').textContent==='中继 BR5AA · 460501 · Hytera RD980 A8.05 · Fuzhou'")
    check(p.evaluate("activeQsoSegment.access.includes('BR5AA')&&asked.some(a=>a[0]===4600023&&a[1]===46001)&&!asked.some(a=>a[0]===4600021)"),'repeater identified and logged')
    if shots:p.locator('.live-remote-card').screenshot(path=shots+'/access.png')
    p.evaluate("()=>{feed={contextId:461591002,linkName:'MMDVM Host',linkCall:'BG5WLW'};rx(4600024,'d',123456702)}")
    wait_ui(p,"$('peerAccess').textContent==='WavePilot 直连 BG5WLW · 461591002 · MMDVM_WavePilot 20261213'")
    p.evaluate("()=>{feed={contextId:460777701,linkName:'MMDVM Host',linkCall:'BH4XX'};rx(4600025,'e',123456702)}")
    wait_ui(p,"$('peerAccess').textContent==='热点 BH4XX · 460777701 · MMDVM Host'")
    check(True,'hotspot and WavePilot client distinguished')
    # No call may leave the card searching for ever.
    p.evaluate("()=>{feed=null;rx(4600031,'x1',123456702);}");p.wait_for_timeout(100)
    p.evaluate("()=>{window.endedAt=Date.now();handleLink({token:linkToken,event:'end',data:{sourceId:4600031,streamId:'x1'}})}")
    check(p.evaluate("!activeQsoSegment"),'call is over')
    wait_ui(p,"$('peerAccess').textContent==='BrandMeister 未提供'")
    n=p.evaluate("Date.now()-endedAt<4900&&asked.filter(a=>a[0]===4600031).length");p.wait_for_timeout(1800)
    check(n and p.evaluate('asked.filter(a=>a[0]===4600031).length')==n,'lookup ends seconds after the call and stays ended')
    p.evaluate("()=>{link='connecting';rx(4600032,'x2',123456702);}")
    wait_ui(p,"$('peerAccess').textContent==='正在连接 BrandMeister…'")
    p.evaluate("link='failed'");wait_ui(p,"$('peerAccess').textContent.startsWith('查询失败')")
    check(True,'an unreachable network is named')
    # The next speaker does not cancel the answer for the one before.
    p.evaluate("()=>{link='listening';window.first=activeQsoSegment;rx(4600033,'x3',123456702);feed={contextId:460501,linkName:'',linkCall:''};}")
    wait_ui(p,"first.access?.includes('BR5AA')&&activeQsoSegment.access?.includes('BR5AA')")
    p.evaluate("()=>{feed=null;rx(4600034,'x4',123456702);showRadioFields(first);}")
    check('BR5AA' in p.locator('#peerAccess').inner_text(),'picking an earlier station shows its own result')
    p.evaluate("showRadioFields(activeQsoSegment)")
    check(p.locator('#peerAccess').inner_text()=='正在查询…','and back again')
    wait_long=p.evaluate("new Promise(done=>setTimeout(()=>done($('peerAccess').textContent),9800))")
    check(wait_long=='暂未查到','a long call without data does not claim to be searching')
    p.evaluate("()=>{const n=asked.length;$('accessToggle').click();rx(4600026,'f',123456702)}")
    p.wait_for_timeout(4800);p.evaluate("window.n=asked.length");p.wait_for_timeout(1600)
    check(p.evaluate('asked.length===n&&!asked.some(a=>a[0]===4600026)&&!state.accessLookup'),'lookup can be switched off')
    p.evaluate("""()=>{const at={sourceId:4600027,streamId:'g',lat:24.51,lon:117.65,accuracyMeters:20};
      rx(4600027,'g',1);handleLink({token:linkToken,event:'position',data:at});handleLink({token:linkToken,event:'end',data:{sourceId:4600027,streamId:'g'}});
      lastFixes.get('4600027').at-=7*60000;recentStations.delete('4600027');rx(4600027,'h',1);}""")
    check(p.locator('#remoteGpsDisplay').inner_text().startswith('上次上报 7 分钟前 · ') and '漳州' in p.locator('#remoteGpsDisplay').inner_text(),'an earlier fix is kept with its age')
    p.close()

def own_report(b,shots):
    p=page(b,extra="localStorage.setItem('wavepilot-app-full',JSON.stringify({...JSON.parse(localStorage.getItem('wavepilot-app-full')||'{}'),identityName:'Tester'}));")
    check(p.evaluate("ops.find(o=>o[0]==='start_link')[1].config.alias==='T3STE Tester'"),'own alias goes to the transmitter')
    send="(e,d={})=>handleLink({token:linkToken,event:e,data:d})"
    p.evaluate("()=>{const send="+send+";send('end',{sourceId:'4613253',streamId:'stream-1'});capture={args:{}};send('tx',{sourceId:1234567,destinationId:46001,gatewayId:123456702,info:'Slot2 Group 00',streamId:'t'});}")
    check(p.locator('#remoteGpsDisplay').inner_text()=='本机 · 等待上报' and p.locator('#remoteRoute').is_hidden(),'no claim before anything was sent')
    p.evaluate("()=>{const send="+send+";send('tx-report',{position:true});send('tx-report',{talkerAlias:'T3STE Tester'});}")
    check('已随发射上报' in p.locator('#remoteGpsDisplay').inner_text() and '空中别名 · T3STE Tester' in p.locator('#remoteRoute').inner_text(),'own alias and position shown once they are on air')
    if shots:p.locator('.live-remote-card').screenshot(path=shots+'/own-tx.png')
    p.evaluate("()=>{const send="+send+";send('tx-end');capture=null;$('locationBroadcastToggle').click();capture={args:{}};send('tx',{sourceId:1234567,destinationId:46001,streamId:'t2'});}")
    check('位置共享已关闭' in p.locator('#remoteGpsDisplay').inner_text() and p.evaluate("logs.system.some(x=>x.message.includes('未附带位置'))"),'a missing position is explained')
    p.evaluate("()=>{const send="+send+";send('tx-end');capture=null;navigate('accounts');}")
    if shots:p.locator('.account-main-card').screenshot(path=shots+'/alias.png')
    check(p.locator('#aliasPreview').inner_text()=='对方将看到：T3STE Tester' and p.locator('#aliasText').is_hidden(),'preview of the default alias')
    p.select_option('#aliasStyle','note');p.fill('#aliasNote','应急通信');p.locator('#aliasNote').blur()
    check(p.evaluate("txAlias()==='T3STE 应急通信 Tester'&&state.aliasStyle==='note'"),'callsign, note and name')
    p.evaluate("()=>{$('accountCallsign').value='BG5WLW';state.identityName='Stephen';paintAlias();}")
    check(p.evaluate("txAlias()==='BG5WLW 应急通信 Stephen'") and p.locator('#aliasCount').inner_text()=='27 / 27 字节','six letter callsign, four characters and a seven letter name just fit')
    if shots:p.locator('.account-main-card').screenshot(path=shots+'/alias.png')
    p.evaluate("()=>{state.identityName='Stephen Dai';paintAlias();}")
    check(p.evaluate("txAlias()==='BG5WLW 应急通信 Stephen'") and '超出部分不发送' in p.locator('#aliasCount').inner_text(),'a long name is shortened by whole words')
    p.evaluate("()=>{$('accountCallsign').value='T3STE';state.identityName='Tester';}")
    p.select_option('#aliasStyle','custom');p.fill('#aliasText','我的别名');p.locator('#aliasText').blur()
    check(p.evaluate("txAlias()==='我的别名'"),'custom alias')
    p.locator('#aliasToggle').click()
    check(p.evaluate("txAlias()===''&&!state.aliasEnabled"),'alias can be switched off')
    p.evaluate("navigate('location')")
    if shots:p.locator('.location-source-card').screenshot(path=shots+'/location.png')
    p.close()

def update_proxy(b,shots):
    p=page(b,extra="""
      const base=window.__TAURI__.core.invoke;window.routes=[];window.places=[];window.probe=[{name:'RadioID',ms:210,error:null},{name:'jsDelivr',ms:95,error:null},{name:'GitHub',ms:null,error:'超时'}];
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='update_proxy'){routes.push(a.route);if(a.route.host==='bad')throw '代理地址无效';return;}
        if(n==='update_proxy_test')return probe;
        if(n==='update_places'){places.push(a);throw 'offline';}
        return base(n,a);
      };""")
    check(p.evaluate("routes.length===1&&routes[0].mode==='direct'&&!updateProxy.active"),'direct by default, sent at start')
    p.evaluate("navigate('about')");p.locator('.app-update-card [data-proxy-open]').click()
    check(p.locator('#proxyCard').is_visible() and p.locator('#proxyHost').is_hidden(),'reached from the software update')
    p.select_option('#proxyMode','http')
    check(p.evaluate("routes.length===1&&state.proxyMode==='direct'") and '填写地址和端口' in p.locator('#proxyResult').inner_text(),'incomplete settings change nothing')
    p.fill('#proxyHost','socks5://127.0.0.1:7890');p.locator('#proxyHost').blur()
    wait_ui(p,"routes.length===2")
    check(p.evaluate("JSON.stringify(routes[1])==='{\"mode\":\"socks5\",\"host\":\"127.0.0.1\",\"port\":7890,\"user\":\"\"}'") and p.locator('#proxyState').inner_text()=='SOCKS5 代理 · 127.0.0.1:7890','pasted address fills the form')
    p.fill('#proxyPort','7891');wait_ui(p,"routes.length===3")
    check(p.evaluate("routes[2].port===7891&&document.activeElement.id==='proxyPort'") and '立即生效' in p.locator('#proxyResult').inner_text(),'in use while still in the field, no save or restart')
    p.fill('#proxyPort','7890');p.locator('#proxyPort').blur();wait_ui(p,"routes.at(-1).port===7890")
    p.fill('#proxyUser','me');p.locator('#proxyUser').blur();p.fill('#proxyPassword','topsecret');p.locator('#proxyPassword').blur()
    wait_ui(p,"storage.credentials.proxy&&!$('proxyPassword').value")
    check(p.evaluate("!JSON.stringify([state,logs,routes]).includes('topsecret')&&!storage.getItem('wavepilot-app-full').includes('topsecret')"),'password is stored encrypted only')
    p.locator('#proxyTest').click();wait_ui(p,"$('proxyResult').textContent.includes('GitHub 超时')")
    check('RadioID 210 毫秒' in p.locator('#proxyResult').inner_text(),'test names each server')
    if shots:p.locator('#proxyCard').screenshot(path=shots+'/proxy.png')
    p.evaluate("probe=[{name:'RadioID',ms:null,error:'连接失败'}]");p.locator('#proxyTest').click()
    wait_ui(p,"$('proxyResult').textContent.includes('请检查代理地址')&&$('proxyResult').dataset.error==='true'")
    p.locator('#updateGeoData').evaluate('e=>e.click()');wait_ui(p,"places.length>0")
    check(p.evaluate("places[0].name==='manifest.json'"),'place data uses the proxy as well')
    p.fill('#proxyHost','bad');p.locator('#proxyHost').blur();wait_ui(p,"$('proxyResult').textContent==='代理地址无效'")
    check(p.evaluate("state.proxyHost==='127.0.0.1'"),'a refused address is not kept')
    p.set_viewport_size({'width':360,'height':780})
    check(p.evaluate("document.documentElement.scrollWidth<=innerWidth+1&&[...$('proxyCard').querySelectorAll('button,input,select')].every(e=>e.getBoundingClientRect().right<=innerWidth)"),'proxy card fits a phone')
    if shots:p.locator('#proxyCard').screenshot(path=shots+'/proxy-phone.png')
    p.select_option('#proxyMode','direct');wait_ui(p,"state.proxyMode==='direct'")
    check(p.evaluate("routes.at(-1).mode==='direct'&&!updateProxy.active&&state.proxyHost==='127.0.0.1'"),'back to direct keeps the address for later')
    p.close()

def portable_microphone(b):
    p=page(b,extra="""
      window.testOs='windows';window.fromNative=0;window.nativeDenied=false;
      const base=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async(name,a={})=>{
        if(name==='device_access'){
          calls.push([name,a.kind]);
          if(a.kind==='mic')return 'prompt';           // no entry for this path
          if(a.kind==='mic-probe')return 'granted';
          if(a.kind==='location')return {source:'Windows Wi-Fi',timestamp:Date.now(),coords:{latitude:24,longitude:117,accuracy:90}};
          return 'granted';
        }
        if(name==='windows_input'){
          if(a.op==='list')return [{deviceId:'wasapi:mic1',label:'Microphone (USB)'}];
          if(a.op==='stop')return null;
          if(nativeDenied)throw '拒绝访问。 (0x80070005)';
          fromNative++;await new Promise(r=>setTimeout(r,40));return Array(480).fill(900);
        }
        return base(name,a);
      };
      navigator.mediaDevices.enumerateDevices=async()=>[{kind:'audioinput',deviceId:'web1',label:'Realtek Array'}];
      navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Permission denied by system','NotAllowedError')};
      sessionStorage.setItem('test.vault',JSON.stringify({settings:{...JSON.parse(sessionStorage.getItem('test.vault')||'{"settings":{}}').settings,
        'wp-mic-consent':'1','wp-access-completed':'2','wavepilot-app-full':localStorage.getItem('wavepilot-app-full')},credentials:{},rows:{},imported:true}));
    """)
    check(p.evaluate("connected&&!accessRefused"),'undecided path-based status does not block startup')
    p.evaluate("handleLink({token:linkToken,event:'end',data:{sourceId:'4613253',streamId:'stream-1'}});dmrReady=true;paintDmr();void toggleDmr()")
    wait_ui(p,"fromNative>2&&ops.some(([n,a])=>n==='dmr_pcm'&&a.pcm.length===480)")
    check(p.evaluate("!$('gpsGate').classList.contains('visible')&&storage.getItem('wp-mic-consent')==='1'"),'WebView refusal falls back to native recording')
    p.evaluate("stopTransmit();nativeDenied=true;void toggleDmr()")
    wait_ui(p,"logs.system.some(x=>x.message.includes('Windows 拒绝了本程序'))")
    check(p.evaluate("connected&&!capture&&!$('gpsGate').classList.contains('visible')&&storage.getItem('wp-mic-consent')==='1'"),'a real refusal is explained without the permission loop')
    p.close()

if __name__=='__main__':
    shots=os.getenv('SHOTS')
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        updates(b,shots);callers(b);unlocated_stations(b);speaking_card(b,shots);access_path(b,shots);own_report(b,shots);update_proxy(b,shots);portable_microphone(b)
        check(not issues,'no uncaught errors')
        b.close()
