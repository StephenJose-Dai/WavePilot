'use strict';
const wavePilotUpdates=(()=>{
  const period=6*60*60*1000;
  const option='wavepilot.autoAppUpdates';
  let next=0,busy=false,active=null,dismissed='',started=false;
  const status=(value,fail=false)=>{
    $('appUpdateStatus').textContent=value;
    $('appUpdateStatus').dataset.error=String(fail);
  };
  const error=e=>String(e?.message||e||'操作失败');
  const automatic=()=>check(false);
  let phase='idle',file=null,cancelled=false,stallTimer;
  function showOffer(){
    const d=$('appUpdateDialog');
    if(!d.open){if(d.showModal)d.showModal();else d.setAttribute('open','');}
  }
  function message(value,fail=false){
    $('appUpdateHint').dataset.error=String(fail);
    $('appUpdateHint').textContent=value;
  }
  function bytes(n){
    if(!Number.isFinite(n)||n<0)return '大小未知';
    const u=n<1024?0:Math.min(3,Math.floor(Math.log2(n)/10));
    return (n/1024**u).toFixed(u?2:0)+' '+['B','KB','MB','GB'][u];
  }
  function progress({payload:p}){
    if(phase!=='downloading'||!active||p?.version!==active.version||cancelled)return;
    const total=Number(p.total||active.size)||0,done=Number(p.downloaded)||0;
    const percent=total?Math.min(100,Math.floor(done/total*100)):null;
    if(total)$('transferBar').value=percent;else $('transferBar').removeAttribute('value');
    $('transferPercent').textContent=total?percent+'%':'—';
    $('transferBytes').textContent=bytes(done)+' / '+(total?bytes(total):'总大小未知');
    $('transferRate').textContent=p.phase==='verify'?'':bytes(Number(p.speed)||0)+'/s';
    const label=p.phase==='verify'?'正在校验':p.phase==='select'?'正在选择下载线路':p.phase==='retry'?'正在切换下载线路':'正在下载'+(p.route?' · '+p.route:'');
    $('transferLabel').textContent=label;
    clearTimeout(stallTimer);
    if(p.phase!=='verify')stallTimer=setTimeout(()=>{
      if(phase!=='downloading')return;
      $('transferRate').textContent='0 B/s';
      status('等待下载数据 · '+$('transferBytes').textContent+' · 0 B/s');
    },2000);
    status([label,$('transferPercent').textContent,$('transferBytes').textContent,$('transferRate').textContent].filter(Boolean).join(' · '));
  }
  function signing(item){
    if(item.platform?.startsWith('harmony-next'))return item.unsigned?'未签名 HAP 需先完成设备签名，下载后可选择保存位置。':'下载后可保存 HAP 并按系统要求安装。';
    if(/^(iphone|ipad)-/.test(item.platform))return item.appleSigning==='unsigned'?'未签名 IPA 需要重新签名后才能安装。':'Ad Hoc 安装仅适用于已登记设备。';
    return '';
  }
  function dismissedOffer(){
    if(!active||$('appUpdateDialog').open)return;
    dismissed=active.version;
    if(phase==='downloading'||phase==='installing'||phase==='ready')return;
    active=file=null;phase='idle';$('checkAppUpdate').textContent='检查更新';
  }
  function hideOffer(){
    const dialog=$('appUpdateDialog');
    if(dialog.close)dialog.close();
    else dialog.removeAttribute('open');
    // A native dialog queues its close event. Clear the dismissed offer now
    // so immediate rechecks don't reopen a failed download.
    dismissedOffer();
  }
  function init(){
    const auto=$('autoAppUpdates');
    auto.checked=storage.getItem(option)!=='off';
    if(!nativeApp){
      $('checkAppUpdate').disabled=auto.disabled=true;
      status('未检测到应用更新服务，请从安装的客户端检查更新。');
      return;
    }
    auto.onchange=async()=>{
      try{await storage.setItem(option,auto.checked?'on':'off');}
      catch{auto.checked=storage.getItem(option)!=='off';status('未能保存自动更新设置',true);return;}
      if(auto.checked){next=0;automatic();}
      else status('已关闭自动检查，仍可手动检查。');
    };
    if(!auto.checked)status('自动检查已关闭');
    $('checkAppUpdate').onclick=()=>active?showOffer():check(true);
    $('postponeUpdate').onclick=hideOffer;
    $('appUpdateDialog').oncancel=e=>{if(phase==='installing')e.preventDefault();};
    $('appUpdateDialog').onclose=dismissedOffer;
    $('acceptUpdate').onclick=()=>phase==='ready'?install():download();
    $('installMethod').onchange=describe;
    $('cancelTransfer').onclick=async()=>{
      if(phase!=='downloading'||cancelled)return;
      cancelled=true;$('cancelTransfer').disabled=true;
      try{await invoke('cancel_app_update');}
      catch(e){cancelled=false;$('cancelTransfer').disabled=false;message(error(e),true);}
    };
    window.__TAURI__.event.listen('app-update-progress',progress).catch(e=>status(error(e),true));
    window.addEventListener('online',()=>{next=0;automatic();});
    document.addEventListener('visibilitychange',automatic);
    window.addEventListener('focus',automatic);
    // Updates may run after access checks even if radio login fails.
    setTimeout(()=>{started=true;automatic();},3000);
    setInterval(automatic,60000);
  }
  async function check(manual){
    if(!nativeApp||quitting||busy||active||accessRefused||askingDevice||!approvedDevice()||$('gpsGate').classList.contains('visible'))return;
    const auto=$('autoAppUpdates');
    if(!manual&&((!launchAttempted&&!started)||!auto.checked||document.hidden||Date.now()<next||
        document.querySelector('dialog[open]')))return;
    busy=$('checkAppUpdate').disabled=true;
    status('正在检查更新');
    try{
      const item=await invoke('check_app_update');
      if(!manual&&!auto.checked)return;
      next=Date.now()+period;
      if(item?.status==='current')return status('当前已是最新版本 · '+new Date().toLocaleTimeString());
      if(item?.status==='unavailable')return status('已发布 '+item.latest+'，暂未提供当前设备的安装包。');
      if(item?.status!=='new')throw Error('更新服务未返回有效版本。');
      status('发现新版本 '+item.latest);
      if(!manual&&dismissed===item.version)return;
      if(!manual&&(document.hidden||document.querySelector('dialog[open]'))){next=0;return;}
      $('appUpdateTitle').textContent='发现新版本 '+item.latest;
      $('appUpdateVersion').textContent='当前版本 '+$('appVersion').textContent+'　→　'+item.latest;
      $('appUpdateNotes').textContent=item.notes||'此版本没有附加说明。';
      active={...item};phase='offer';file=null;
      $('appTransfer').hidden=$('installChoice').hidden=$('cancelTransfer').hidden=true;
      $('acceptUpdate').hidden=false;$('acceptUpdate').textContent=signing(item)||item.platform?.endsWith('-appimage')?'下载更新':'下载并打开安装包';
      $('postponeUpdate').textContent='稍后再说';
      message([item.file,item.size?bytes(item.size):'',signing(item)||'校验通过后自动打开安装程序。请先结束通联并保存工作。'].filter(Boolean).join(' · '));
      showOffer();
    }catch(e){
      next=Date.now()+15*60000;
      status('检查失败 · '+error(e),true);
    }finally{busy=$('checkAppUpdate').disabled=false;}
  }
  function choices(){
    const p=active.platform||'',select=$('installMethod');
    const methods=[];
    if(p.startsWith('darwin-')&&file.file.endsWith('.app.tar.gz')&&active.action==='install')methods.push(['overwrite','安装旧格式的已签名更新']);
    if(p.startsWith('android')||/^harmony-(phone|pad)$/.test(p))methods.push(['android','使用系统安装程序更新']);
    if(p.startsWith('windows-'))methods.push(['wizard','打开安装向导，自选安装路径']);
    else if(/\.(dmg|deb|rpm|uab|zip)$/i.test(file.file))methods.push(['wizard',p.startsWith('portable-')?'打开压缩包，手动解压':'打开系统安装包']);
    methods.push(['save','仅保存安装包，稍后安装']);
    select.replaceChildren(...methods.map(([k,v])=>new Option(v,k)));
    $('installChoice').hidden=methods.length<2;
    describe();
  }
  function describe(){
    if(phase!=='ready')return;
    const k=$('installMethod').value;
    $('acceptUpdate').textContent={overwrite:'确认覆盖安装',wizard:'打开安装包',save:'保存安装包',android:'继续安装'}[k];
    message({
      overwrite:'将保存通联记录，断开连接并退出当前版本，再启动更新。不会主动删除账户和录音。',
      android:'系统将请求确认更新。安装会中断通联，需要允许此应用安装软件包。',
      wizard:active.platform.startsWith('windows-')?'软件将保存记录并退出，在向导中选择安装位置。':'由系统打开本地安装包，请按提示操作。',
      save:signing(active)||(active.platform.endsWith('-appimage')?'将新版 AppImage 保存到下载目录，赋予执行权限后即可单独运行。':'保留当前版本和通联，另存已校验的安装包。')
    }[k]);
  }
  async function download(){
    if(busy||!active)return;
    busy=true;cancelled=false;phase='downloading';
    $('appUpdateTitle').textContent='正在下载 '+active.latest;
    $('checkAppUpdate').textContent='查看下载';
    $('appTransfer').hidden=$('cancelTransfer').hidden=$('cancelTransfer').disabled=false;
    $('acceptUpdate').hidden=true;
    $('postponeUpdate').textContent='后台下载';
    message(signing(active)||'正在下载，校验通过后将自动打开安装包。');
    progress({payload:{version:active.version,total:active.size}});
    try{
      file=await invoke('prepare_app_update',{version:active.version});
      if(cancelled)throw Error('已取消下载');
      if(file?.status!=='ready'||!(file.size>0))throw Error('下载未完成，请重试。');
      progress({payload:{version:active.version,phase:'verify',downloaded:file.size,total:file.size}});
      phase='ready';
      $('transferLabel').textContent=active.action==='install'?'签名验证通过':'SHA-256 校验通过';
      $('appUpdateTitle').textContent='更新包已就绪';
      $('checkAppUpdate').textContent='继续更新';
      $('postponeUpdate').textContent='稍后处理';
      status(active.latest+' 已下载并校验 · '+bytes(file.size));
      choices();
      // Do not require another confirmation after the user requested the download.
      if(['wizard','android'].includes($('installMethod').value)){
        $('installChoice').hidden=true;
        busy=false;
        await install();
        if(phase==='ready'){
          $('installChoice').hidden=false;
          showOffer();
        }
      }else showOffer();
    }catch(e){
      phase='failed';file=null;
      $('appUpdateTitle').textContent=cancelled?'已取消下载':'更新未完成';
      const msg=cancelled?'已取消下载':'更新失败 · '+error(e);
      status(msg,!cancelled);message(msg,!cancelled);
      $('transferLabel').textContent=cancelled?'已取消':'未完成';$('transferRate').textContent='';
      $('checkAppUpdate').textContent='检查更新';
      $('acceptUpdate').textContent='重新下载';$('postponeUpdate').textContent='关闭';
      if(!$('appUpdateDialog').open){dismissed=active.version;active=null;phase='idle';}
    }finally{
      clearTimeout(stallTimer);busy=false;$('cancelTransfer').hidden=true;$('acceptUpdate').hidden=false;
    }
  }
  async function install(){
    if(busy||phase!=='ready'||!file)return;
    const method=$('installMethod').value,version=active.version;
    const windows=active.platform.startsWith('windows-');
    const exit=method==='overwrite'||(windows&&method==='wizard');
    busy=true;phase='installing';
    $('installMethod').disabled=$('acceptUpdate').disabled=$('postponeUpdate').disabled=true;
    try{
      if(exit||method==='android'){message('正在保存通联记录…');await disconnectLink('软件更新');endCapture();}
      if(exit||method==='android'){await writing;await storage.flush();}
      let result;
      if(method==='android'||active.platform.startsWith('android')&&androidDevice()){
        if(!androidDevice())throw Error('设备安装服务暂不可用，请重试。');
        result=await phoneCommand('updatePackage',{method,file:file.cacheFile,name:file.file,digest:file.sha256},300000);
        if(result==='permission'){
          phase='ready';message('请在系统设置中允许安装此来源的应用，返回后再点击「继续安装」。');return;
        }
        if(result==='cancelled'){phase='ready';describe();return;}
      }else result=await invoke('install_app_update',{version,method});
      if(!result){phase='ready';describe();return;}
      status(method==='save'?'已保存 · '+result:result);
      phase='done';hideOffer();
      if(exit&&windows)await quitApp();
    }catch(e){
      phase='ready';
      if(/重新下载|已移除|安装包不可用|校验失败/.test(error(e))){
        phase='failed';file=null;
        $('installChoice').hidden=true;
        $('acceptUpdate').textContent='重新下载';
        $('postponeUpdate').textContent='关闭';
        $('transferLabel').textContent='更新包不可用';
        $('checkAppUpdate').textContent='重新下载';
        status('更新包不可用，请重新下载',true);
      }
      message('操作未完成 · '+error(e),true);
      if(phase==='ready')$('installChoice').hidden=false;
    }finally{
      busy=false;$('installMethod').disabled=$('acceptUpdate').disabled=$('postponeUpdate').disabled=false;
    }
  }
  return {init,automatic};
})();
