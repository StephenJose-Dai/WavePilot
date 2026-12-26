'use strict';
// One place for every updatable data set: callsign books and server lists.
// Callsign books live in the native layer. This file schedules and paints them.
const databases=(()=>{
  const hour=3600000,day=24*hour;
  const books={dmr:'DMR / P25 呼号库',nxdn:'NXDN 呼号库'};
  const hostModes=MODES.filter(m=>m!=='IAX');
  const busy=new Set(),problem={},retryAt={};
  let status={dmr:{count:0,updatedAt:0},nxdn:{count:0,updatedAt:0}};
  // The HarmonyOS shell has no callsign book service yet.
  const bookReady=()=>nativeApp&&shell.os!=='harmony';
  const clampEvery=()=>{
    const unit=$('dbUnit').value,limit=unit==='day'?90:720;
    const n=Math.round(Number($('dbEvery').value));
    return Number.isFinite(n)?Math.min(limit,Math.max(1,n)):1;
  };
  const interval=()=>clampEvery()*($('dbUnit').value==='day'?day:hour);
  // RadioID publishes its export about once a day. Asking more often only costs traffic.
  const bookInterval=()=>Math.max(day,interval());
  const hostsAt=()=>Math.min(...hostModes.map(m=>directoryRecord(m).at||0));
  const when=ms=>ms?new Date(ms).toLocaleString('zh-CN',{hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
  function describe(name){
    if(busy.has(name))return name==='hosts'&&problem.progress?problem.progress:'正在更新…';
    if(name==='hosts'){
      const done=hostModes.filter(m=>directoryRecord(m).at).length;
      const text=done?'已同步 '+done+' / '+hostModes.length+' 个协议'+(hostsAt()?' · 最早一次 '+when(hostsAt()):''):'使用内置目录，尚未联网同步';
      return problem.hosts?text+' · '+problem.hosts:text;
    }
    const book=status[name];
    const text=book.count?book.count.toLocaleString('zh-CN')+' 条 · 更新于 '+when(book.updatedAt):'尚未下载，接收时联网逐个查询';
    return problem[name]?text+' · '+problem[name]:text;
  }
  function paint(){
    for(const name of ['dmr','nxdn','hosts']){
      const row=$('db-'+name);
      row.hidden=name!=='hosts'&&!bookReady();
      row.querySelector('small').textContent=describe(name);
      row.classList.toggle('failed',!!problem[name]&&!busy.has(name));
      row.querySelector('button').disabled=busy.has(name);
    }
    $('dbUpdateAll').disabled=busy.size>0;
    $('dbUpdateAll').textContent=busy.size?'正在更新…':'↻ 更新全部数据库';
    const auto=$('dbAuto').checked;
    $('dbEvery').disabled=$('dbUnit').disabled=!auto;
    const unit=$('dbUnit').value==='day'?' 天':' 小时';
    $('dbAutoHint').textContent=auto?'软件运行时每 '+clampEvery()+unit+'检查一次'+
      (interval()<day&&bookReady()?'，呼号库最多每天一次':''):'关闭时仅在点击按钮后更新';
  }
  async function refresh(){
    if(!bookReady())return paint();
    try{
      const value=await invoke('callbook_status');
      for(const name of Object.keys(books))if(Number.isInteger(value?.[name]?.count))status[name]=value[name];
    }catch(e){addSystem('呼号库状态读取失败 · '+errorText(e),'WARN');}
    paint();
  }
  // Every run settles. A failure keeps the previous data and is retried later.
  async function updateBook(name){
    if(busy.has(name)||!bookReady())return false;
    busy.add(name);delete problem[name];paint();
    try{
      const result=await invoke('callbook_update',{kind:name,customUrl:$('dbSource').value.trim()||null});
      if(!result?.count)throw Error('来源没有返回有效数据');
      status[name]=result;delete retryAt[name];
      addSystem(books[name]+' 已更新 · '+result.count+' 条');
      return true;
    }catch(e){
      problem[name]='更新失败，保留原有数据';retryAt[name]=Date.now()+hour;
      addSystem(books[name]+' 更新失败 · '+errorText(e),'WARN');
      return false;
    }finally{busy.delete(name);paint();}
  }
  async function updateHosts(modes=hostModes){
    if(busy.has('hosts')||!nativeApp)return false;
    busy.add('hosts');delete problem.hosts;
    const failed=[];
    try{
      for(const [i,mode] of modes.entries()){
        problem.progress='正在更新 '+mode+' '+(i+1)+' / '+modes.length;paint();
        const before=directoryRecord(mode);
        await syncServers(mode,false,true);
        const after=directoryRecord(mode);
        if(after===before||after.error)failed.push(mode);
      }
    }finally{delete problem.progress;busy.delete('hosts');}
    if(failed.length){problem.hosts=failed.join('、')+' 更新失败，保留原有节点';retryAt.hosts=Date.now()+hour;}
    else delete retryAt.hosts;
    paint();
    return !failed.length;
  }
  async function updateAll(){
    if(busy.size)return;
    if(!navigator.onLine){toast('设备离线，请连接网络后重试','warn');return;}
    // Small server lists first, then the large books one after another.
    const results=[await updateHosts()];
    if(bookReady())for(const name of Object.keys(books))results.push(await updateBook(name));
    toast(results.every(Boolean)?'全部数据库已更新':'部分数据库更新失败，已保留原有数据',results.every(Boolean)?'':'warn');
  }
  async function manual(name){
    if(!navigator.onLine){toast('设备离线，请连接网络后重试','warn');return;}
    const ok=name==='hosts'?await updateHosts():await updateBook(name);
    toast((books[name]||'服务器目录')+(ok?' 已更新':' 更新失败，已保留原有数据'),ok?'':'warn');
  }
  let ticking=false;
  async function tick(){
    if(ticking||busy.size||!nativeApp||!launchAttempted||quitting||!navigator.onLine||!$('dbAuto').checked||
      $('gpsGate').classList.contains('visible'))return;
    ticking=true;
    try{
      const t=Date.now(),waiting=name=>t<(retryAt[name]||0);
      const due=waiting('hosts')?[]:hostModes.filter(m=>t-(directoryRecord(m).at||0)>=interval());
      if(due.length)await updateHosts(due);
      // Do not spend a mobile data plan on the large files without a tap.
      if(bookReady()&&navigator.connection?.type!=='cellular')for(const name of Object.keys(books)){
        if(!waiting(name)&&t-(status[name].updatedAt||0)>=bookInterval())await updateBook(name);
      }
    }finally{ticking=false;}
  }
  /** A promise for the local record, or null when no book could answer. */
  function lookup(mode,data){
    if(!bookReady())return null;
    const query=String(data.sourceId||data.callsign||'').trim();
    const ready=data.sourceId?status[mode==='NXDN'?'nxdn':'dmr'].count:status.dmr.count||status.nxdn.count;
    if(!query||!ready)return null;
    return bounded(invoke('callbook_lookup',{mode,query}),6000).catch(()=>null);
  }
  function init(){
    $('dbAuto').checked=state.dbAuto===true;
    $('dbEvery').value=state.dbEvery||1;$('dbUnit').value=state.dbUnit==='hour'?'hour':'day';
    $('dbSource').value=state.dbSource||'';
    const save=()=>{$('dbEvery').value=clampEvery();persist();paint();};
    $('dbAuto').onchange=()=>{save();void tick();};
    $('dbEvery').onchange=$('dbUnit').onchange=save;
    $('dbSource').onchange=()=>{
      const value=$('dbSource').value.trim();
      try{
        if(value){const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error();}
        save();
      }catch{$('dbSource').value=state.dbSource||'';toast('请填写有效的 HTTP 或 HTTPS 地址','warn');}
    };
    $('dbUpdateAll').onclick=updateAll;
    for(const name of ['dmr','nxdn','hosts'])$('db-'+name).querySelector('button').onclick=()=>manual(name);
    setInterval(tick,60000);
    window.addEventListener('online',()=>setTimeout(tick,3000));
    paint();void refresh();
  }
  return {init,paint,refresh,tick,lookup,updateAll,updateBook,updateHosts,get status(){return status;}};
})();

// Show the local record at once, then let RadioID confirm it for DMR stations.
function identifyCaller(data,token){
  const mode=$('modeSelect').value;
  const online=()=>{if(data.sourceId&&mode==='DMR'&&token===linkToken)resolveCaller(data.sourceId,token);};
  const local=databases.lookup(mode,data);
  if(!local){online();return;}
  local.then(user=>{
    const id=String(data.sourceId||''),call=String(data.callsign||'').trim();
    const rec=recentStations.get((id||call).toUpperCase());
    if(!user?.callsign||!connected||token!==linkToken||!rec||rec.lastDirectory||id&&String(user.dmrId)!==id)return;
    const qth=knownPlace(rec.person)?'':knownPlace({registeredQth:user.qth});
    if(qth)rec.directoryQth=qth;
    if(id&&seenDmr.has(id))seenDmr.get(id).callsign=user.callsign;
    updateParticipantMetadata({...(id?{sourceId:id}:{}),streamId:data.streamId,callsign:call||user.callsign,
      displayName:user.name||'',registeredQth:qth});
  }).catch(console.warn).finally(online);
}
