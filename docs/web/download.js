'use strict';
(()=>{
 const repo='StephenJose-Dai/WavePilot',releases='https://github.com/'+repo+'/releases';
 const $=id=>document.getElementById(id);
 const android=[['universal','通用版 · 全部架构'],['arm64-v8a','ARM64 · arm64-v8a'],['armeabi-v7a','ARM 32 位 · armeabi-v7a'],['x86_64','x86_64 · 64 位'],['x86','x86 · 32 位']];
 const platforms={
  Windows:['Windows','Windows 10 / 11','EXE',[['x64','x64 · Intel / AMD'],['arm64','ARM64 · Windows on ARM'],['x86','x86 · Windows 10 32 位']],'windows','Windows 10 的 32 位系统请选择 x86。若系统提示未知发布者，请先核对来源和校验值。'],
  Portable:['Windows 免安装','Windows 10 / 11','ZIP',[['x64','x64 · Intel / AMD'],['arm64','ARM64'],['x86','x86 · 32 位']],'windows','完整解压后运行 wavepilot.exe。依赖 WebView2，账户和日志保留在当前系统用户目录。'],
  Linux:['Linux','glibc 2.36+ · WebKitGTK 4.1','DEB',['deb','rpm','appimage','uab'].flatMap(fmt=>[['x64','x86-64'],['arm64','ARM64 / 树莓派 64 位'],['armv7','ARMv7 / 树莓派 32 位'],['x86','x86 / i686']].filter(([arch])=>fmt!=='uab'||['x64','arm64'].includes(arch)).map(([arch,title])=>[arch+'-'+fmt,({appimage:'AppImage 免安装',uab:'玲珑 UAB'}[fmt]||fmt.toUpperCase())+' · '+title])),'linux','请根据系统包管理器、处理器架构和依赖选择 DEB 或 RPM。'],
  HarmonyNext:['鸿蒙 NEXT','HarmonyOS 5.0+ · ARM64','HAP',[['arm64','手机 / 平板通用']],'harmony','开发者预览。此 HAP 需由维护者签名并登记设备。点击下载无法直接安装。'],
  HarmonyOS:['鸿蒙 · APK 兼容设备','仅限允许安装 Android 应用的设备','APK',[['universal','手机 · 通用 APK'],['pad','平板 · 通用 APK']],'android','复用已签名的 Android 安装包。原生鸿蒙 NEXT 无法直接使用此包。'],
  macOS:['macOS','Intel 和 Apple Silicon','DMG',[['universal','Universal · 双架构']],'mac','将应用拖入“应用程序”。未公证的应用可能被系统拦截，请按手册核验后再打开。'],
  iPhone:['iPhone','iOS 15 及以上','IPA',[['arm64','ARM64 · iPhone']],'apple','Unsigned IPA 需要个人重签。下载后无法直接安装，请先查看安装步骤。'],
  iPad:['iPad','iPadOS 15 及以上','IPA',[['arm64','ARM64 · iPad']],'apple','Unsigned IPA 需要个人重签。下载后无法直接安装，请先查看安装步骤。'],
  Android:['Android 手机','Android 7.0 及以上','APK',android,'android','不确定架构请选择通用版。升级时请保持手机系列和签名一致。'],
  AndroidPad:['Android 平板','Android 7.0 及以上','APK',android,'android','平板版与手机版使用不同包名，本地记录互相独立。请选择与旧版相同的系列。']
 };
 const ua=navigator.userAgent;
 const detect=()=>/OpenHarmony|HarmonyOS\s*(?:NEXT|[5-9]\.)/i.test(ua)?'HarmonyNext':/iPhone|iPod/.test(ua)?'iPhone':/iPad/.test(ua)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1?'iPad':/Android/.test(ua)?(/Mobile/.test(ua)?'Android':'AndroidPad'):/Macintosh/.test(ua)?'macOS':/Linux/.test(ua)?'Linux':'Windows';
 const initial=new URLSearchParams(location.search).get('device');
 let current=Object.keys(platforms).includes(initial)?initial:detect(),version='',tag='',assets=new Map(),status='';
 const size=n=>n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
 function bind(el,asset){
   if(!asset){el.removeAttribute('href');el.hidden=true;return;}
   el.hidden=false;
   el.href=releases+'/download/'+tag+'/'+asset.name;
 }
 function offer(){
   const [name,requirement,format,options,guide,note]=platforms[current];
   const abi=$('arch').value;
   const ext=current==='Linux'?(abi.endsWith('-appimage')?'AppImage':abi.split('-')[1].toUpperCase()):format;
   const stem='WavePilot-'+(current==='HarmonyOS'?(abi==='pad'?'AndroidPad':'Android')+'-universal':
     current==='Linux'?'Linux-'+abi.split('-')[0]:(current==='Portable'?'Windows-Portable':current)+'-'+abi);
   let pkg=assets.get(stem+'-'+version+'.'+(ext==='AppImage'?ext:ext.toLowerCase()));
   if(current==='HarmonyNext')pkg=assets.get('WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-'+version+'.hap');
   if(current==='HarmonyOS')pkg=assets.get('WavePilot-HarmonyOS-APKCompat-'+(abi==='pad'?'Pad':'Phone')+'-'+version+'.apk')||pkg;
   const unsigned=ext==='IPA'?assets.get(stem+'-Unsigned-'+version+'.ipa'):null;
   if(unsigned)pkg=unsigned;
   $('system').textContent=name;
   $('requires').textContent=(ext==='UAB'?'玲珑环境 · x64 / ARM64':requirement)+' · '+ext+(ext==='IPA'&&pkg?(unsigned?' · 需重签':' · Ad Hoc'):'');
   $('caution').textContent=ext==='UAB'?'适用于已安装玲珑的 Deepin 等系统。校验后使用 ll-cli install 安装。':
     ext==='AppImage'?'免安装。校验后赋予执行权限再运行，需要系统提供 GTK 3、WebKitGTK 4.1 等依赖。':
     ext==='IPA'&&pkg&&!unsigned?'此 Ad Hoc 包只能安装到描述文件已登记的设备。':note;
   $('howto').href='manual.html#'+guide;
   $('version').hidden=!version;$('version').textContent=tag;
   const link=$('download');
   const href=window.WavePilotInstallLinks?.[current];
   if(href){
     try{
       const url=new URL(href);
       const approved=current==='HarmonyNext'?['appgallery.huawei.com','appgallery.cloud.huawei.com'].includes(url.hostname):
         ['iPhone','iPad'].includes(current)&&url.hostname==='apps.apple.com';
       if(approved&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port){
         bind($('checksum'),null);
         link.hidden=false;link.href=url.href;link.setAttribute('aria-disabled','false');
         link.querySelector('span').textContent='打开安装链接';
         $('caution').textContent='通过官方链接安装。请按平台提示完成确认。';
         $('requires').textContent=requirement;
         $('version').hidden=true;
         $('state').textContent=url.hostname;
         return;
       }
     }catch{}
   }
   bind($('checksum'),pkg&&assets.get(pkg.name+'.sha256'));
   bind(link,pkg);link.hidden=false;
   link.setAttribute('aria-disabled',String(!pkg));
   link.querySelector('span').textContent='下载 '+ext+(pkg?' · '+size(pkg.size):'');
   if(current==='HarmonyNext'&&pkg)link.querySelector('span').textContent='待签名 HAP · '+size(pkg.size);
   $('state').textContent=status||(pkg?pkg.name:'当前版本没有提供该安装包，请查看其他版本。');
 }
 function choose(device){
   current=device;
   for(const b of document.querySelectorAll('[data-device]'))b.setAttribute('aria-pressed',String(b.dataset.device===device));
   const opts=platforms[device][3],select=$('arch');
   select.replaceChildren(...opts.map(([v,label])=>new Option(label,v)));
   select.disabled=opts.length===1;
   offer();
 }
 async function load(){
   status='正在读取 GitHub 正式版…';version=tag='';assets.clear();$('retry').hidden=true;
   $('extras').hidden=true;$('release').href=releases+'/latest';offer();
   const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),10000);
   try{
    const res=await fetch('https://api.github.com/repos/'+repo+'/releases/latest',{signal:abort.signal,cache:'no-store',headers:{Accept:'application/vnd.github+json'}});
    if(res.status===404){status='暂未找到公开正式版。请前往 GitHub 查看。';return;}
    if(res.status===403||res.status===429){status='访问 GitHub 受限，请直接打开发布页。';return;}
    if(!res.ok)throw Error();
    const data=await res.json();
    const match=/^[vV]?([0-9]{1,2}\.[0-9]{1,4}\.[0-9]{1,4}(?:\.[0-9]{4})?)$/.exec(data.tag_name);
    if(!match||data.draft!==false||data.prerelease!==false||!Array.isArray(data.assets))throw Error();
    tag=data.tag_name;version=match[1];
    for(const a of data.assets){
     if(a.state==='uploaded'&&Number.isFinite(a.size)&&a.size>0&&/^[A-Za-z0-9._-]+$/.test(a.name))assets.set(a.name,a);
    }
    $('release').href=$('changelog').href=releases+'/tag/'+tag;
    $('extras').hidden=false;
    $('source').href='https://github.com/'+repo+'/archive/refs/tags/'+tag+'.zip';$('source').hidden=false;
    bind($('hashes'),assets.get('SHA256SUMS.txt'));
    status='';
   }catch{
    status='暂时无法获取安装包列表，请打开 GitHub 发布页或稍后重试。';
   }finally{clearTimeout(timer);$('retry').hidden=!status;offer();}
 }
 document.querySelectorAll('[data-device]').forEach(b=>b.onclick=()=>choose(b.dataset.device));
 $('arch').onchange=offer;$('retry').onclick=load;
 choose(current);load();
})();
