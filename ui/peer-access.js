'use strict';
// How the current speaker reaches the network: repeater, hotspot or software.
// DMR voice carries neither a radio model nor an address, so this shows only
// what the network itself publishes.
const peerAccess=(()=>{
  const devices=new Map();
  let job=null;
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
  async function poll(current){
    const {seg}=current;
    // Keep asking for a moment after the call. The final report often comes last.
    for(let after=0;current===job&&connected&&after<4;after+=seg===activeQsoSegment?0:1){
      const found=await bounded(invoke('bm_access',{sourceId:Number(seg.sourceId),destinationId:Number(seg.destinationId)}),5000).catch(()=>null);
      if(found?.contextId){
        save(seg,describe(found));
        const device=await details(found.contextId);
        if(device)save(seg,describe(found,device));
        return;
      }
      await new Promise(done=>setTimeout(done,1500));
    }
    if(!seg.access&&shown(seg)&&current===job)setText('未查到');
  }
  function begin(seg){
    job=null;
    if(!seg)return;
    if(seg.direction!=='RX'){setText('本机');return;}
    const gateway=fromGateway(seg),before=qsoParticipantMap.get(seg.participantKey)?.access;
    if(gateway)save(seg,gateway);
    if(activeQsoSession?.mode==='DMR'&&enabled()&&/^\d{6,8}$/.test(seg.sourceId)&&/^\d+$/.test(seg.destinationId||'')){
      if(!gateway)setText(before?'上次 · '+before:'正在查询…',before||'');
      job={seg};void poll(job);
    }else if(!gateway)setText('当前节点未提供');
  }
  return {begin,reset(){job=null;setText('等待接收');}};
})();
