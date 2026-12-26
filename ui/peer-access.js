'use strict';
// How the current speaker reaches the network: repeater, hotspot or software.
// DMR voice carries neither a radio model nor an address, so this shows only
// what the network itself publishes.
const peerAccess=(()=>{
  const devices=new Map();
  // What the card says for each call. Every lookup ends in a definite answer.
  const notes=new Map();
  let epoch=0;
  const setText=(text,title='')=>{const el=$('peerAccess');el.textContent=text;el.title=title;};
  const shown=seg=>$('liveFields').dataset.segment===seg.id;
  const enabled=()=>nativeApp&&shell.os!=='harmony'&&$('accessToggle').checked&&networkAuth()==='bm'&&
    navigator.onLine&&navigator.connection?.type!=='cellular';
  // Repeaters have six digits. Personal IDs have seven, or nine with a suffix.
  const kindOf=id=>/^\d{6}$/.test(id)?'中继':/^\d{7}(\d{2})?$/.test(id)?'热点':'接入点';
  function describe(found,device){
    const id=String(found.contextId),evidence=[device?.hardware,device?.firmware].filter(Boolean).join(' ');
    const kind=/WavePilot/i.test(evidence)?'WavePilot 直连':kindOf(id);
    const call=device?.callsign||found.linkCall||'';
    const parts=[kind+(call?' '+call:''),id,evidence||found.linkName];
    if(kind==='中继'&&device?.city)parts.push(device.city);
    return parts.filter(Boolean).join(' · ');
  }
  // Without BrandMeister only the gateway field is left. Many servers replace
  // it with the receiver's own ID, which says nothing about the other side.
  function fromGateway(seg){
    const id=String(seg.gatewayId||'').trim();
    if(!id)return '';
    if(activeQsoSession?.mode!=='DMR')return '网关 '+id;
    const own=String(activeQsoSession.localDmrId||'');
    if(!/^\d{6,9}$/.test(id)||own&&id.startsWith(own))return '';
    return kindOf(id)+' · '+id;
  }
  async function details(id){
    const old=devices.get(id);
    if(old&&Date.now()<old.until)return old.promise;
    const entry={until:Infinity};
    entry.promise=bounded(invoke('bm_device',{id}),13000).catch(()=>null).then(value=>{
      entry.until=Date.now()+(value?.callsign||value?.hardware?3600000:60000);return value;
    });
    if(devices.size>=128)devices.delete(devices.keys().next().value);
    devices.set(id,entry);
    return entry.promise;
  }
  function save(seg,text){
    if(seg.access===text)return;
    seg.access=text;
    const person=qsoParticipantMap.get(seg.participantKey);
    if(person)person.access=text;
    if(shown(seg))setText(text,text);
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
    refreshQsoViews();
  }
  function note(seg,text,title=''){
    if(notes.size>=64)notes.delete(notes.keys().next().value);
    notes.set(seg.id,[text,title]);
    if(shown(seg))show(seg);
  }
  // Also called when another station is picked from the list.
  function show(seg){
    if(!seg)return setText('等待接收');
    if(seg.direction!=='RX')return setText('本机');
    if(seg.access)return setText(seg.access,seg.access);
    setText(...(notes.get(seg.id)||['未查到']));
  }
  const unreachable=['查询失败 · 连不上 BrandMeister','无法连接 BrandMeister 的实时通联服务，请检查网络'];
  const silent=['BrandMeister 未提供','BrandMeister 的公开数据中没有这次发言的接入信息'];
  async function poll(seg,before){
    const mine=epoch,begun=Date.now();
    let ended=0,last;
    // The final report comes with the end of a call, so wait a moment for it.
    while(mine===epoch){
      const answer=await bounded(invoke('bm_access',{sourceId:Number(seg.sourceId),destinationId:Number(seg.destinationId)}),2000).catch(()=>null);
      if(mine!==epoch)break;
      last=answer?.state||'failed';
      const found=answer?.access;
      if(found?.contextId){
        save(seg,describe(found));
        const device=await details(found.contextId);
        if(device)save(seg,describe(found,device));
        return;
      }
      if(seg!==activeQsoSegment||!connected)ended=ended||seg.endAtMs||Date.now();
      if(ended&&Date.now()-ended>=(last==='failed'?0:3000))break;
      if(!seg.access&&!before&&!ended){
        if(last==='failed')note(seg,...unreachable);
        else if(Date.now()-begun>=8000)note(seg,'暂未查到','BrandMeister 还没有公布这次发言的接入信息，收到后自动显示');
        else note(seg,last==='connecting'?'正在连接 BrandMeister…':'正在查询…');
      }
      await new Promise(done=>setTimeout(done,ended?700:1500));
    }
    if(!seg.access&&!before)note(seg,...(last==='failed'||last==='connecting'?unreachable:silent));
  }
  function begin(seg){
    if(!seg)return;
    if(seg.direction!=='RX')return show(seg);
    const gateway=fromGateway(seg),before=qsoParticipantMap.get(seg.participantKey)?.access;
    if(gateway)save(seg,gateway);
    if(activeQsoSession?.mode==='DMR'&&enabled()&&/^\d{6,8}$/.test(seg.sourceId)&&/^\d+$/.test(seg.destinationId||'')){
      if(!gateway)note(seg,before?'上次 · '+before:'正在查询…',before||'');
      void poll(seg,gateway||before);
    }else if(!gateway)note(seg,'当前节点未提供');
  }
  return {begin,show,reset(){epoch++;setText('等待接收');}};
})();
