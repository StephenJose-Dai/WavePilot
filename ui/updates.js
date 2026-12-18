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
  function hideOffer(){
    const dialog=$('appUpdateDialog');
    if(dialog.close)dialog.close();
    else{dialog.removeAttribute('open');dialog.onclose();}
  }
  function init(){
    const auto=$('autoAppUpdates');
    auto.checked=storage.getItem(option)!=='off';
    if(!nativeApp){
      $('checkAppUpdate').disabled=auto.disabled=true;
      status('未检测到应用更新服务，请从安装的客户端检查更新。');
      return;
    }
    invoke('app_update_info').then(info=>{
      $('appUpdateSource').textContent=info?.repository?
        'GitHub · '+info.repository+' · 正式版'+(info.signed?' · 已启用更新验签':''):'GitHub · 此构建未绑定仓库';
    }).catch(e=>status(error(e),true));
    auto.onchange=async()=>{
      try{await storage.setItem(option,auto.checked?'on':'off');}
      catch{auto.checked=storage.getItem(option)!=='off';status('未能保存自动更新设置',true);return;}
      if(auto.checked){next=0;automatic();}
      else status('已关闭自动检查，仍可手动检查。');
    };
    if(!auto.checked)status('自动检查已关闭');
    $('checkAppUpdate').onclick=()=>check(true);
    $('postponeUpdate').onclick=()=>{if(!busy)hideOffer();};
    $('appUpdateDialog').oncancel=e=>{if(busy)e.preventDefault();};
    $('appUpdateDialog').onclose=()=>{if(active)dismissed=active.version;active=null;};
    $('acceptUpdate').onclick=accept;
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
    status('正在检查 GitHub 正式版…');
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
      $('appUpdateHint').dataset.error='false';
      $('appUpdateHint').textContent=item.action==='install'?'现在更新吗？下载并验签成功后会断开当前通联并重启软件。':
        item.action==='download'?'现在更新吗？将打开对应安装包的下载链接，请按系统提示完成安装。':
        ['ipad-arm64','iphone-arm64'].includes(item.platform)&&item.appleSigning==='unsigned'?
          '现在打开发布页吗？请下载对应设备的 Unsigned IPA，在电脑或侧载工具中用自己的 Apple 账户重新签名后安装。':
        ['ipad-arm64','iphone-arm64'].includes(item.platform)&&item.appleSigning==='ad-hoc'?
          '现在打开发布页吗？Ad Hoc 版只能安装到已登记的设备。':'现在更新吗？请在 GitHub 发布页选择安装包。';
      $('postponeUpdate').textContent='稍后再说';
      $('acceptUpdate').hidden=false;
      const dialog=$('appUpdateDialog');
      if(dialog.showModal)dialog.showModal();
      else dialog.setAttribute('open','');
      active=item;
    }catch(e){
      next=Date.now()+15*60000;
      status('检查失败 · '+error(e),true);
    }finally{busy=$('checkAppUpdate').disabled=false;}
  }
  async function accept(){
    if(busy||!active)return;
    busy=$('postponeUpdate').disabled=$('acceptUpdate').disabled=true;
    const {version,action}=active;
    const hint=$('appUpdateHint');
    hint.textContent=action==='install'?'正在下载并验证签名，请稍候…':'正在打开更新链接…';
    try{
      const result=await invoke('prepare_app_update',{version});
      if(result==='ready'&&action==='install'){
        hint.textContent='验证通过，正在保存通联记录并安装…';
        await disconnectLink('软件更新');
        endCapture();
        await storage.flush();
        await invoke('install_app_update',{version});
        status('已启动安装程序');
      }else if(result==='opened'){
        status(action==='download'?'已打开下载链接，请完成系统安装。':'已打开 GitHub 发布页。');
      }else throw Error('未能启动更新，请重新检查。');
      hideOffer();
    }catch(e){
      hint.dataset.error='true';hint.textContent='更新失败 · '+error(e);
      status(hint.textContent,true);
      $('acceptUpdate').hidden=true;$('postponeUpdate').textContent='关闭';
    }finally{busy=$('postponeUpdate').disabled=$('acceptUpdate').disabled=false;}
  }
  return {init,automatic};
})();
