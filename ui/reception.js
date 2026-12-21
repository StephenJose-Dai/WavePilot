'use strict';
// DMR network identity depends on ESSID. Saved node credentials are scoped
// to the original identity and never moved to a new suffix automatically.
const reception=(()=>{
  let saved=false,preferred='02',peer='',tg='',subscriber='',profile=null;
  let received=0,decoded=0,lastUpdate=-Infinity,watch=null,reason='',lastDest='';
  const option=$('accountEssid');
  for(let n=16;n<=99;n++)option.add(new Option(String(n),String(n)));
  function remember(){
    const old=JSON.parse(storage.getItem('wavepilot-app-full')||'{}');
    saved=old?.essid==='None'||/^\d{2}$/.test(old?.essid||'');
  }
  function identity(){
    const id=$('accountDmrId').value.trim();
    return id?id+(option.value==='None'?'':option.value):'—';
  }
  function present(){
    const lock=connecting||connected,button=$('applyEssid');
    button.hidden=preferred===option.value;button.disabled=lock;
    button.textContent='使用本机建议值 '+preferred;
    $('essidAdvice').textContent='当前热点 ID '+identity()+'。同一 DMR ID 多端同时在线时，每端需选不同的 ESSID，并分别配置接收话组。更改 CC 无法区分登录。'+
      (button.hidden?'':lock?' 请断开后修改。':' 切换后请核对该热点的密码和话组。');
  }
  function init(){
    const pad=/iPad|Tablet|AndroidPad/i.test(navigator.userAgent)||
      (!shell.desktop&&Math.min(screen.width,screen.height)>=700);
    preferred=({windows:'02',linux:'06',macos:'07',android:pad?'11':'01',
      ios:pad?'13':'03',harmony:pad?'14':'04'})[shell.os]||(shell.desktop?'02':'01');
    if(!saved){
      option.value=state.essid=preferred;
      updateOperatorCards();persist();
    }
    present();
  }
  $('applyEssid').addEventListener('click',()=>{
    if(connected||connecting)return;
    option.value=preferred;
    option.dispatchEvent(new Event('input',{bubbles:true}));
    option.dispatchEvent(new Event('change',{bubbles:true}));
    toast('已选择 ESSID '+preferred+'，请确认该热点的密码和话组');
  });
  option.addEventListener('change',()=>{profile=null;present();updateOperatorCards();});
  function showStatus(){
    if(!peer)return;
    const el=$('rxPeerState');
    el.hidden=false;
    const text=!received&&!decoded?'尚未收到语音帧':!decoded?'已收下行，等待目标话组语音':'已解码 '+(decoded*.06).toFixed(1)+' 秒';
    el.textContent='热点 '+peer+' · TG '+tg+' · '+text+(reason?' · '+reason:'');
  }
  function profileLoaded(data){
    profile=data.profileLoaded?{id:String(data.hotspotId),groups:new Set(
      [...(data.staticTalkgroups||[]),...(data.dynamicTalkgroups||[])].map(String))}:null;
    if(profile&&profile.id===identity()){
      const group=$('tgidInput').value.trim();
      $('bmTalkgroupSummary').textContent+=' · TG '+group+(profile.groups.has(group)?' 已列出':' 未列出');
    }
  }
  function reset(){
    clearTimeout(watch);peer=tg=subscriber=lastDest=reason='';received=decoded=0;lastUpdate=-Infinity;
    $('rxPeerState').hidden=true;
  }
  function online(){
    reset();
    if($('modeSelect').value!=='DMR')return;
    peer=identity();subscriber=$('accountDmrId').value.trim();tg=$('tgidInput').value.trim();
    const bm=networkAuth()==='bm';
    addServerLog('DMR 登录热点 '+peer+' · ESSID '+option.value+' · CC'+$('ccSelect').value+' · 接收 TG '+tg);
    if(bm&&option.value!==preferred)addServerLog('多端同时登录请使用不同 ESSID，本机建议 '+preferred+'。保留已保存的 '+option.value+'。','INFO');
    if(bm&&profile?.id===peer&&!profile.groups.has(tg))addServerLog('热点 '+peer+' 最近一次同步的静态及动态话组中未列出 TG '+tg+'，请核对该热点的话组设置','WARN');
    showStatus();
    watch=setTimeout(()=>{
      if(!connected||decoded||!peer)return;
      const check=bm?'请核对两端 ESSID 是否不同、各自是否已订阅该 TG':'请核对该节点的话组设置';
      reason=!received?'等待节点下发。如另一端有声，'+check:
        lastDest!==tg?'收到目标 '+lastDest+'，与监听 TG 不同':'已收到目标帧，尚无解码音频';
      addServerLog('DMR 热点 '+peer+' · TG '+tg+' · '+reason,'INFO');showStatus();
    },30000);
  }
  function incoming(meta){
    if(!peer)return;
    received++;lastDest=String(meta.destinationId??'');
    if(lastDest&&lastDest!==tg&&!(meta.callType==='Private'&&lastDest===subscriber)){
      reason='最近下行目标 '+lastDest+' 与监听 TG 不同';
    }else reason='';
    showStatus();
  }
  function audio(data){
    if(!peer||data.samples?.length!==480)return;
    decoded++;
    if(decoded===1)addServerLog('热点 '+peer+' 已解码首个接收音频块 · '+(data.nativePlayback?'系统音频':'客户端音频'));
    if(performance.now()-lastUpdate<1000&&decoded>1)return;
    lastUpdate=performance.now();
    reason=!$('swrxToggle').checked?'SWRX 已关闭':!+$('outputVolume').value?'输出音量为零':
      capture?'本机正在发射':data.nativePlayback?'系统播放':speaker?.state==='running'?'音频输出运行中':'点击界面恢复音频';
    showStatus();
  }
  return {remember,init,present,online,incoming,audio,reset,profileLoaded};
})();
