'use strict';
// A DMR handheld on its USB cable, or an MMDVM board. The native layer moves
// the DMR bursts. This page keeps the settings and shows what is going on.
const modem=(()=>{
  const defaults={enabled:false,port:'',baud:115200,frequency:'438.800',power:100,rxOffset:0,txOffset:0,rxLevel:50,txLevel:50,txDelay:100,txInvert:true,limit:180,locate:'auto'};
  const numbers=['power','rxOffset','txOffset','rxLevel','txLevel','txDelay','limit'];
  const box=name=>$('modem-'+name);
  let running=false,busy=false,supported=true,listed=false,ports=[],last={},device='',modes=[],unsupported='';
  const saved=()=>({...defaults,...(state.modem&&typeof state.modem==='object'?state.modem:{})});
  function save(changes={}){state.modem={...saved(),...changes};persist();}
  // The general sharing switch also covers the position a handheld sends itself.
  const live=()=>({slot:+$('slotSelect').value||2,transmit:$('swtxToggle').checked,
    locate:$('locationBroadcastToggle').checked?saved().locate:'off',position:txPosition()});
  const push=()=>{if(running)invoke('modem_update',{live:live()}).catch(()=>{});};
  async function refresh(){
    if(!nativeApp||!shell.desktop){supported=false;paint();return;}
    try{
      const found=await bounded(invoke('modem_ports'),12000);
      supported=!found?.unsupported;listed=true;ports=found?.ports||[];
    }catch(e){addSystem('串口检测失败 · '+errorText(e),'WARN');}
    const s=saved(),options=ports.map(p=>new Option(p.label?(p.name||p.id)+' · '+p.label:p.name||p.id,p.id));
    if(s.port&&!ports.some(p=>p.id===s.port))options.unshift(new Option('上次使用的设备（未连接）',s.port));
    options.unshift(new Option('请选择手台的串口',''));
    box('port').replaceChildren(...options);box('port').value=s.port;
    paint();
  }
  function describe(){
    if(!supported)return '此平台暂不支持，请使用 Windows、macOS 或 Linux 桌面版';
    if(busy)return '正在连接手台…';
    if(!running)return '未启用';
    const mode=$('modeSelect').value;
    if(connected&&unsupported)return '所接设备不支持 '+mode+'，可用 '+(modes.join('、')||'DMR');
    if(connected&&!relayReady)return '手台热点暂不支持 '+mode;
    if(last.talking)return !connected?'收到手台信号 · 尚未连接节点':
      !$('swtxToggle').checked?'收到手台信号 · SWTX 已关闭':'手台有信号 · 正在发往网络';
    if(last.transmitting)return '网络有人讲话 · 正在经手台发射';
    return connected?'待机 · '+mode+' · 等待手台或网络信号':'已就绪 · 等待连接节点';
  }
  function paint(){
    const s=saved(),text=describe();
    box('enabled').checked=running||busy;box('enabled').disabled=busy||!supported;
    box('status').textContent=text+(running&&device?' · '+device:'');
    box('status').dataset.active=String(running&&!!(last.talking||last.transmitting));
    box('fields').hidden=!supported;
    const mode=$('modeSelect').value,at=`收发频率 ${s.frequency} MHz`;
    box('hint').textContent='讲话的手台请设为：'+(['YSF','FCS'].includes(mode)?`C4FM 数字模式，${at}，DG-ID 设为 00。`:
      ['REF','XRF','DCS'].includes(mode)?`D-STAR DV 模式，${at}，UR 填 CQCQCQ，MY 填自己的呼号。`:
      `DMR 数字信道，${at}，色码 ${$('ccSelect').value||state.cc||0}，单频直通，联系人选要呼叫的 TG。`);
    const blocked=positionBlock(),own=blocked?'系统定位目前不可用（'+blocked+'）':'系统定位可用';
    box('locateHint').textContent=!$('locationBroadcastToggle').checked?'位置共享已关闭，手台自带的 GPS 也不会上报。':
      s.locate==='off'?'不上报位置，手台自带的 GPS 也会去掉。':s.locate==='handheld'?'只上报手台自己的 GPS。手台没有 GPS 时不上报。':
      s.locate==='system'?'始终使用电脑的位置。'+own+'。':'手台带 GPS 时用手台的，没有时用电脑的位置补上。'+own+'。';
    $('modemConsole').hidden=!running;$('modemConsoleText').textContent=text;
    $('modemStatus').textContent=running?(last.talking?'接收手台':last.transmitting?'手台发射':'已连接'):connected?'网络模式':'未连接';
    $('modemDetail').textContent=running&&device?device:'MMDVM / USB';
  }
  function setup(){
    const s=saved(),mhz=Number(s.frequency);
    return {port:s.port,baud:+s.baud,frequency:Math.round(mhz*1e6),rxOffset:s.rxOffset,txOffset:s.txOffset,power:s.power,rxLevel:s.rxLevel,txLevel:s.txLevel,
      txDelay:s.txDelay,txInvert:!!s.txInvert,cc:+$('ccSelect').value||0,limit:s.limit,...live()};
  }
  async function start(quiet=false){
    if(running||busy||!supported)return;
    const s=saved(),mhz=Number(s.frequency);
    const problem=!s.port?'请选择手台的串口':!(mhz>=100&&mhz<=1000)?'请填写频率，单位为 MHz，例如 438.800':'';
    if(problem){save({enabled:false});paint();if(!quiet)toast(problem,'warn');return;}
    busy=true;last={};device='';modes=[];unsupported='';paint();
    try{
      // One radio at a time, otherwise both would answer the same call.
      if(rig.running)await rig.stop();
      await invoke('modem_start',{setup:setup()});
      running=true;save({enabled:true});addSystem('数字手台热点已启用'+(device?' · '+device:''));
    }catch(e){
      const text=errorText(e);
      if(!quiet)save({enabled:false});
      addSystem('数字手台热点启动失败 · '+text,'WARN');toast(text,'error');
    }finally{busy=false;paint();paintDmr();}
  }
  async function stop(keep=false){
    if(!keep)save({enabled:false});
    if(!running)return paint();
    running=false;last={};
    try{await invoke('modem_stop');}catch(e){addSystem('数字手台热点停止异常 · '+errorText(e),'WARN');}
    addSystem('数字手台热点已停止');paint();paintDmr();
  }
  async function restart(){if(running){await stop(true);await start();}else paint();}
  function adopt(data){
    if(!data?.rf||capture)return;
    capture={rf:true,modem:true,frames:[],args:{token:linkToken,slot:+$('slotSelect').value,private:$('privateCall').checked}};
    resetPlayback();paintDmr();
  }
  function event(data){
    if(data.stopped){
      const was=running;running=false;last={};
      if(data.error&&was){addSystem('数字手台热点已停止 · '+data.error,'ERROR');toast('数字手台热点已停止 · '+data.error,'error');}
      paint();paintDmr();return;
    }
    if(data.ready){device=String(data.description||'').slice(0,60);modes=data.modes||[];}
    else if(data.unsupported){unsupported=data.unsupported;addSystem('所接设备不支持 '+unsupported+'，手台无法使用当前节点','WARN');}
    else if(data.mode)unsupported='';
    else last=data;
    paint();
  }
  function init(){
    const s=saved();
    box('baud').value=String(s.baud);box('frequency').value=s.frequency;box('txInvert').checked=!!s.txInvert;
    for(const n of numbers){
      box(n).value=s[n];
      box(n).onchange=()=>{
        const el=box(n),v=Number(el.value);
        if(el.value!==''&&Number.isFinite(v))save({[n]:Math.round(Math.min(+el.max,Math.max(+el.min,v)))});
        el.value=saved()[n];void restart();
      };
    }
    box('port').onchange=()=>{save({port:box('port').value});void restart();};
    box('baud').onchange=()=>{save({baud:+box('baud').value});void restart();};
    box('frequency').onchange=()=>{save({frequency:box('frequency').value.trim()});void restart();};
    box('locate').value=s.locate;
    box('locate').onchange=()=>{save({locate:box('locate').value});push();paint();};
    box('txInvert').onchange=()=>{save({txInvert:box('txInvert').checked});void restart();};
    box('enabled').onchange=()=>box('enabled').checked?start():stop();
    box('refresh').onclick=()=>refresh();
    // Positions age. Keep the native side current.
    setInterval(push,5000);
    for(const id of ['swtxToggle','slotSelect','locationBroadcastToggle'])$(id).addEventListener('change',()=>{push();paint();});
    $('ccSelect').addEventListener('change',()=>void restart());
    $('modeSelect').addEventListener('change',paint);
    void window.__TAURI__?.event?.listen?.('modem',e=>event(e.payload||{}));
    paint();
  }
  async function launch(){await refresh();if(supported&&saved().enabled)await start(true);}
  return {init,refresh,launch,paint,event,adopt,start,stop,get running(){return running;},get listed(){return listed;}};
})();
window.modemGateway=modem;
