'use strict';
// Settings and display of the handheld gateway. Audio, voice detection and PTT
// run in the native layer, so a minimised window does not interrupt a contact.
const rig=(()=>{
  const defaults={enabled:false,input:'',output:'',port:'',key:'dtr',squelch:'vox',threshold:-35,hang:800,lead:350,tail:250,limit:180,inputGain:100,outputGain:60};
  const selects=['input','output','port','key','squelch'],numbers=['threshold','hang','lead','tail','limit','inputGain','outputGain'];
  const box=name=>$('rig-'+name);
  let running=false,busy=false,uplink=false,supported=true,last=null,devices={inputs:[],outputs:[],ports:[]},listed=false;
  const saved=()=>({...defaults,...(state.rig&&typeof state.rig==='object'?state.rig:{})});
  function save(changes={}){state.rig={...saved(),...changes};persist();}
  function params(){
    const s=saved();
    return {threshold:s.threshold,hang:s.hang,lead:s.lead,tail:s.tail,limit:s.limit,inputGain:s.inputGain/100,outputGain:s.outputGain/100,
      slot:+$('slotSelect').value||2,private:$('privateCall').checked,transmit:$('swtxToggle').checked,position:txPosition()};
  }
  const push=()=>{if(running)invoke('rig_update',{params:params()}).catch(()=>{});};
  function fill(name,rows,empty){
    const s=saved(),el=box(name);
    const options=rows.map(d=>new Option(name==='port'&&d.label?(d.name||d.id)+' · '+d.label:d.label||d.id,d.id));
    if(s[name]&&!rows.some(d=>d.id===s[name]))options.unshift(new Option('上次使用的设备（未连接）',s[name]));
    options.unshift(new Option(empty,''));
    el.replaceChildren(...options);el.value=s[name];
  }
  async function refresh(){
    if(!nativeApp||!shell.desktop){supported=false;paint();return;}
    try{
      const found=await bounded(invoke('rig_devices'),12000);
      supported=!found?.unsupported;listed=true;
      devices={inputs:found?.inputs||[],outputs:found?.outputs||[],ports:found?.ports||[]};
    }catch(e){addSystem('手台热点设备检测失败 · '+errorText(e),'WARN');}
    fill('input',devices.inputs,'请选择手台声音进入电脑的设备');
    fill('output',devices.outputs,'请选择电脑声音送到手台的设备');
    fill('port',devices.ports,'请选择数据线的串口');
    paint();
  }
  function describe(){
    if(!supported)return '此平台暂不支持，请使用 Windows、macOS 或 Linux 桌面版';
    if(busy)return '正在打开设备…';
    if(!running)return '未启用';
    if(last?.mode==='uplink'||uplink)return '手台有信号 · 正在发往网络';
    if(last?.mode==='downlink')return '网络有人讲话 · 正在经手台发射';
    if(!connected)return '已就绪 · 等待连接 DMR 节点';
    if(!dmrReady)return '当前协议不支持发射，请使用 DMR';
    if(!$('swtxToggle').checked)return '仅转发到手台 · SWTX 已关闭';
    return last?.open?'检测到声音':'待机 · 等待手台或网络信号';
  }
  function paint(){
    const s=saved(),text=describe();
    box('enabled').checked=running||busy;box('enabled').disabled=busy||!supported;
    box('status').textContent=text;box('status').dataset.active=String(!!last&&last.mode!=='idle'&&running);
    $('rigConsole').hidden=!running;$('rigConsoleText').textContent=text;
    box('fields').hidden=!supported;
    box('test').disabled=!running||uplink;
    box('port-row').hidden=s.key==='vox'&&s.squelch==='vox';
    box('threshold-row').hidden=s.squelch!=='vox';
    for(const n of numbers){
      if(document.activeElement!==box(n))box(n).value=s[n];
      const out=$('rig-'+n+'-value');if(out)out.textContent=s[n]+(n==='threshold'?' dB':'%');
    }
    const level=running&&last?Math.max(0,Math.min(100,(last.level+70)/70*100)):0;
    box('meter').style.width=level+'%';
    box('mark').style.left=(s.threshold+70)/70*100+'%';
    box('mark').hidden=s.squelch!=='vox';
  }
  async function start(quiet=false){
    if(running||busy||!supported)return;
    const s=saved();
    const missing=!s.input?'请选择手台声音进入电脑的设备':!s.output?'请选择电脑声音送到手台的设备':
      (s.key!=='vox'||s.squelch!=='vox')&&!s.port?'请选择数据线的串口':'';
    if(missing){save({enabled:false});paint();if(!quiet)toast(missing,'warn');return;}
    busy=true;last=null;paint();
    try{
      if(modem.running)await modem.stop();
      await invoke('rig_start',{setup:{input:s.input,output:s.output,port:s.port,key:s.key,squelch:s.squelch,params:params()}});
      running=true;save({enabled:true});addSystem('手台热点已启用');
    }catch(e){
      const text=errorText(e);
      // Keep the wish after an unattended start. The cable may only be unplugged.
      if(!quiet)save({enabled:false});
      addSystem('手台热点启动失败 · '+text,'WARN');toast(text,'error');
    }finally{busy=false;paint();paintDmr();}
  }
  async function stop(keep=false){
    if(!keep)save({enabled:false});
    if(!running)return paint();
    running=false;last=null;
    try{await invoke('rig_stop');}catch(e){addSystem('手台热点停止异常 · '+errorText(e),'WARN');}
    closed('');addSystem('手台热点已停止');paint();paintDmr();
  }
  // The transmission itself is native. The page only needs to know who is talking.
  function adopt(){
    if(!uplink||capture)return;
    capture={rf:true,nativeLive:true,frames:[],args:{token:linkToken,slot:+$('slotSelect').value,private:$('privateCall').checked}};
    resetPlayback();paintDmr();
  }
  function closed(reason){
    uplink=false;
    if(reason)addSystem('手台上行结束 · '+reason,'WARN');
    const c=capture;
    if(!c?.rf)return;
    c.closed=true;
    // Normally the end of the transmission clears this. It never began here.
    setTimeout(()=>{if(capture===c&&c.closed&&!transmitting){capture=null;txMeter=0;paintDmr();}},1500);
  }
  function event(data){
    if(data.stopped){
      const was=running;running=false;last=null;closed('');
      if(data.error&&was){addSystem('手台热点已停止 · '+data.error,'ERROR');toast('手台热点已停止 · '+data.error,'error');}
      paint();paintDmr();return;
    }
    if(data.uplink===true){
      uplink=true;
      if(capture?.rf)capture.closed=false;
      else if(capture||!connected||!dmrReady){invoke('rig_action',{op:'interrupt'}).catch(()=>{});return;}
      else{adopt();freshenFix();}
      push();
    }else if(data.uplink===false)closed(data.reason);
    else{
      last=data;
      if(capture?.rf&&!capture.closed){txMeter=Math.min(1,10**(data.level/20)*3);wakeWave();}
    }
    if(currentPage==='audio'||currentPage==='radio'||data.uplink!==undefined)paint();
  }
  async function restart(){if(running){await stop(true);await start();}}
  function init(){
    for(const n of selects)box(n).onchange=()=>{save({[n]:box(n).value});paint();void restart();};
    for(const n of numbers){
      const read=()=>{
        const el=box(n),v=Number(el.value);
        if(!Number.isFinite(v)||el.value==='')return;
        save({[n]:Math.round(Math.min(+el.max,Math.max(+el.min,v)))});
      };
      box(n).oninput=()=>{if(box(n).type==='range'){read();paint();push();}};
      box(n).onchange=()=>{read();box(n).value=saved()[n];paint();push();};
    }
    const s=saved();box('key').value=s.key;box('squelch').value=s.squelch;
    box('enabled').onchange=()=>box('enabled').checked?start():stop();
    box('refresh').onclick=()=>refresh();
    box('test').onclick=()=>invoke('rig_action',{op:'test'}).then(()=>toast('手台将发射 2 秒测试音')).catch(e=>toast(errorText(e),'error'));
    for(const id of ['swtxToggle','slotSelect','privateCall','locationBroadcastToggle'])$(id).addEventListener('change',()=>{push();paint();});
    setInterval(push,5000);
    void window.__TAURI__?.event?.listen?.('rig',e=>event(e.payload||{}));
    paint();
  }
  async function launch(){
    await refresh();
    if(supported&&saved().enabled)await start(true);
  }
  return {init,refresh,launch,paint,event,adopt,start,stop,get running(){return running;},get listed(){return listed;}};
})();
window.rigGateway=rig;
