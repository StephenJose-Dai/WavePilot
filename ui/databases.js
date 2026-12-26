'use strict';
// One place for every updatable data set: callsign books and server lists.
// Callsign books live in the native layer. This file schedules and paints them.
const databases=(()=>{
  const hour=3600000,day=24*hour;
  const books={dmr:'DMR / P25 呼号库',nxdn:'NXDN 呼号库'};
  const hostModes=MODES.filter(m=>m!=='IAX');
  const busy=new Set(),problem={},retryAt={},progress={},outcome={};
  let cancelled=false,step='';
  const num=n=>Number(n||0).toLocaleString('zh-CN');
  const size=n=>n>=1e6?(n/1e6).toFixed(1)+' MB':Math.round(n/1e3)+' KB';
  const remaining=s=>s>=90?'约 '+Math.ceil(s/60)+' 分钟':'约 '+Math.max(1,Math.ceil(s))+' 秒';
  // What happened in the last update of this session.
  const changes=o=>!o?'':o.unchanged||!(o.added||o.changed||o.removed)?'已是最新，没有变化':
    [o.added&&'新增 '+num(o.added),o.changed&&'修改 '+num(o.changed),o.removed&&'移除 '+num(o.removed)].filter(Boolean).join(' · ');
  function progressText(p){
    if(!p||p.stage==='queued')return '等待前一项完成…';
    if(p.stage==='connect')return (p.failed?p.failed+'，换用其他来源 · ':'')+'正在连接 '+p.source+'…';
    if(p.stage==='install')return p.source+' · 下载完成，正在整理和比对…';
    if(p.stage==='hosts')return `正在更新 ${p.mode} · ${p.done} / ${p.total} 个协议 · 已载入 ${num(p.nodes)} 个节点`+(p.added?' · 新增 '+num(p.added):'');
    const left=p.totalBytes&&p.speed>1000?(p.totalBytes-p.bytes)/p.speed:0;
    return [p.source,size(p.bytes)+(p.totalBytes?' / '+size(p.totalBytes):''),size(p.speed)+'/s',
      '已读取 '+num(p.rows)+(p.totalRows?' / 约 '+num(p.totalRows):'')+' 条',left>=1?'剩余'+remaining(left):''].filter(Boolean).join(' · ');
  }
  const fraction=p=>!p?null:p.stage==='install'?1:p.stage==='hosts'?p.done/p.total:p.stage==='download'&&p.totalBytes?p.bytes/p.totalBytes:null;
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
  const sourceHints={
    auto:'依次尝试 RadioID 官网、jsDelivr 镜像、GitHub 镜像和 Pi-Star。连不上或速度太慢时自动换下一个。',
    radioid:'数据的官方来源，最新最全。如已保存 RadioID 个人令牌会自动使用。',
    cdn:'DMR-Database 项目镜像，由 jsDelivr 加速，内容可能比官网晚一两天。',
    github:'DMR-Database 项目镜像，直接从 GitHub 下载。',
    pistar:'只有呼号和姓名，没有城市。使用后地图无法按登记地标出电台。',
    custom:'从该地址读取 user.csv 和 nxdn.csv。'
  };
  function describe(name){
    if(busy.has(name))return progressText(progress[name]);
    if(name==='hosts'){
      const done=hostModes.filter(m=>directoryRecord(m).at).length;
      const text=done?'已同步 '+done+' / '+hostModes.length+' 个协议'+(hostsAt()?' · 最早一次 '+when(hostsAt()):''):'使用内置目录，尚未联网同步';
      return [text,outcome.hosts&&'共 '+num(outcome.hosts.nodes)+' 个节点'+(outcome.hosts.added?'，新增 '+num(outcome.hosts.added):'，没有新增'),problem.hosts].filter(Boolean).join(' · ');
    }
    const book=status[name];
    const text=book.count?'共 '+num(book.count)+' 条 · 更新于 '+when(book.updatedAt)+(outcome[name]?' · '+changes(outcome[name])+'（'+outcome[name].sourceName+'）':''):'尚未下载，接收时联网逐个查询';
    return problem[name]?text+' · '+problem[name]:text;
  }
  function paint(){
    for(const name of ['dmr','nxdn','hosts']){
      const row=$('db-'+name);
      row.hidden=name!=='hosts'&&!bookReady();
      row.querySelector('small').textContent=describe(name);
      row.classList.toggle('failed',!!problem[name]&&!busy.has(name));
      const button=row.querySelector('button'),active=busy.has(name),part=active?fraction(progress[name]):null;
      button.textContent=active&&name!=='hosts'?'取消':'更新';
      button.disabled=active&&(name==='hosts'||cancelled);
      const bar=row.querySelector('.database-progress');
      bar.hidden=!active;bar.classList.toggle('unknown',part===null);
      bar.firstElementChild.style.width=part===null?'':(part*100).toFixed(1)+'%';
      if(part===null)bar.removeAttribute('aria-valuenow');else bar.setAttribute('aria-valuenow',Math.round(part*100));
    }
    $('dbUpdateAll').disabled=busy.size>0;
    $('dbUpdateAll').textContent=busy.size?'正在更新'+(step||'…'):'↻ 更新全部数据库';
    const source=$('dbSourceSelect').value;
    $('dbSourceCustom').hidden=source!=='custom';
    $('dbSourceHint').textContent=sourceHints[source];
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
    const source=$('dbSourceSelect').value;
    cancelled=false;busy.add(name);delete problem[name];delete outcome[name];
    progress[name]={stage:'queued'};paint();
    try{
      const result=await invoke('callbook_update',{kind:name,source,customUrl:source==='custom'?$('dbSource').value.trim()||null:null});
      if(!result?.count)throw Error('来源没有返回有效数据');
      status[name]={count:result.count,updatedAt:result.updatedAt};outcome[name]=result;delete retryAt[name];
      addSystem(books[name]+' 已更新 · 共 '+num(result.count)+' 条 · '+changes(result)+' · '+(result.sourceName||''));
      return true;
    }catch(e){
      const stopped=errorText(e)==='已取消';
      problem[name]=stopped?'已取消，保留原有数据':'更新失败，保留原有数据'+(updateProxy.active?'，请检查更新代理':'');retryAt[name]=Date.now()+hour;
      if(!stopped)addSystem(books[name]+' 更新失败 · '+errorText(e),'WARN');
      return false;
    }finally{busy.delete(name);delete progress[name];paint();}
  }
  async function updateHosts(modes=hostModes){
    if(busy.has('hosts')||!nativeApp)return false;
    busy.add('hosts');delete problem.hosts;delete outcome.hosts;
    const failed=[];let nodes=0,added=0;
    const names=record=>new Set((record.hosts||[]).map(h=>h.name+'|'+h.address+'|'+h.port));
    try{
      for(const [i,mode] of modes.entries()){
        progress.hosts={stage:'hosts',mode,done:i,total:modes.length,nodes,added};paint();
        const before=directoryRecord(mode),known=names(before);
        await syncServers(mode,false,true);
        const after=directoryRecord(mode);
        if(after===before||after.error)failed.push(mode);
        else if(known.size)for(const k of names(after))if(!known.has(k))added++;
        nodes+=(after.hosts||[]).length;
      }
      outcome.hosts={nodes,added};
    }finally{delete progress.hosts;busy.delete('hosts');}
    if(failed.length){problem.hosts=failed.join('、')+' 更新失败，保留原有节点';retryAt.hosts=Date.now()+hour;}
    else delete retryAt.hosts;
    paint();
    return !failed.length;
  }
  async function updateAll(){
    if(busy.size)return;
    if(!navigator.onLine){toast('设备离线，请连接网络后重试','warn');return;}
    // Small server lists first, then the large books one after another.
    const jobs=['hosts',...(bookReady()?Object.keys(books):[])],results=[];
    try{
      for(const [i,name] of jobs.entries()){
        step=' '+(i+1)+' / '+jobs.length;
        results.push(name==='hosts'?await updateHosts():await updateBook(name));
        if(cancelled){toast('已取消更新，已保留原有数据');return;}
      }
    }finally{step='';paint();}
    toast(results.every(Boolean)?'全部数据库已更新':'部分数据库更新失败，已保留原有数据',results.every(Boolean)?'':'warn');
  }
  async function manual(name){
    if(busy.has(name)){
      if(name!=='hosts'){cancelled=true;paint();invoke('callbook_cancel').catch(()=>{});}
      return;
    }
    if(!navigator.onLine){toast('设备离线，请连接网络后重试','warn');return;}
    const ok=name==='hosts'?await updateHosts():await updateBook(name);
    if(!cancelled||name==='hosts')toast((books[name]||'服务器目录')+(ok?' 已更新':' 更新失败，已保留原有数据'),ok?'':'warn');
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
    // Earlier versions had only the address field.
    $('dbSourceSelect').value=sourceHints[state.dbSourceKind]?state.dbSourceKind:state.dbSource?'custom':'auto';
    $('dbSourceSelect').onchange=()=>{for(const name of Object.keys(books))delete retryAt[name];save();};
    void window.__TAURI__?.event?.listen?.('callbook-progress',e=>{
      const p=e.payload||{};
      if(busy.has(p.kind)){progress[p.kind]=p;paint();}
    });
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
  // A new network route deserves a new attempt.
  const retry=()=>{for(const name of Object.keys(retryAt))delete retryAt[name];};
  return {init,paint,retry,refresh,tick,lookup,updateAll,updateBook,updateHosts,get status(){return status;}};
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
