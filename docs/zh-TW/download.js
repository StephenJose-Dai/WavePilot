'use strict';
(()=>{
 const repo='StephenJose-Dai/WavePilot',releases='https://github.com/'+repo+'/releases';
 const $=id=>document.getElementById(id);
 const android=[['universal','通用版 · 全部架構'],['arm64-v8a','ARM64 · arm64-v8a'],['armeabi-v7a','ARM 32 位 · armeabi-v7a'],['x86_64','x86_64 · 64 位'],['x86','x86 · 32 位']];
 const platforms={
  Windows:['Windows','Windows 10 / 11','EXE',[['x64','x64 · Intel / AMD'],['arm64','ARM64 · Windows on ARM'],['x86','x86 · Windows 10 32 位']],'windows','Windows 10 的 32 位系統請選擇 x86。若系統提示未知釋出者，請先核對來源和校驗值。'],
  Portable:['Windows 免安裝','Windows 10 / 11','ZIP',[['x64','x64 · Intel / AMD'],['arm64','ARM64'],['x86','x86 · 32 位']],'windows','完整解壓後執行 wavepilot.exe。依賴 WebView2，賬戶和日誌保留在當前系統使用者目錄。'],
  Linux:['Linux','glibc 2.36+ · WebKitGTK 4.1','DEB',['deb','rpm','appimage','uab'].flatMap(fmt=>[['x64','x86-64'],['arm64','ARM64 / 樹莓派 64 位'],['armv7','ARMv7 / 樹莓派 32 位'],['x86','x86 / i686']].filter(([arch])=>fmt!=='uab'||['x64','arm64'].includes(arch)).map(([arch,title])=>[arch+'-'+fmt,({appimage:'AppImage 免安裝',uab:'玲瓏 UAB'}[fmt]||fmt.toUpperCase())+' · '+title])),'linux','請根據系統包管理器、處理器架構和依賴選擇 DEB 或 RPM。'],
  HarmonyNext:['鴻蒙 NEXT','HarmonyOS 5.0+ · ARM64','HAP',[['arm64','手機 / 平板通用']],'harmony','開發者預覽。此 HAP 需由維護者簽署並登記裝置。點擊下載無法直接安裝。'],
  HarmonyOS:['鴻蒙 · APK 相容裝置','僅限允許安裝 Android 應用的裝置','APK',[['universal','手機 · 通用 APK'],['pad','平板 · 通用 APK']],'android','複用已簽名的 Android 安裝包。原生鴻蒙 NEXT 無法直接使用此包。'],
  macOS:['macOS','Intel 和 Apple Silicon','DMG',[['universal','Universal · 雙架構']],'mac','將應用拖入“應用程式”。未公證的應用可能被系統攔截，請按手冊核驗後再開啟。'],
  iPhone:['iPhone','iOS 15 及以上','IPA',[['arm64','ARM64 · iPhone']],'apple','Unsigned IPA 需要個人重籤。下載後無法直接安裝，請先檢視安裝步驟。'],
  iPad:['iPad','iPadOS 15 及以上','IPA',[['arm64','ARM64 · iPad']],'apple','Unsigned IPA 需要個人重籤。下載後無法直接安裝，請先檢視安裝步驟。'],
  Android:['Android 手機','Android 7.0 及以上','APK',android,'android','不確定架構請選擇通用版。升級時請保持手機系列和簽名一致。'],
  AndroidPad:['Android 平板','Android 7.0 及以上','APK',android,'android','平板版與手機版使用不同包名，本地記錄互相獨立。請選擇與舊版相同的系列。']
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
   $('requires').textContent=(ext==='UAB'?'玲瓏環境 · x64 / ARM64':requirement)+' · '+ext+(ext==='IPA'&&pkg?(unsigned?' · 需重籤':' · Ad Hoc'):'');
   $('caution').textContent=ext==='UAB'?'適用於已安裝玲瓏的 Deepin 等系統。校驗後使用 ll-cli install 安裝。':
     ext==='AppImage'?'免安裝。校驗後賦予執行許可權再執行，需要系統提供 GTK 3、WebKitGTK 4.1 等依賴。':
     ext==='IPA'&&pkg&&!unsigned?'此 Ad Hoc 包只能安裝到描述檔案已登記的裝置。':note;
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
         link.querySelector('span').textContent='開啟安裝連結';
         $('caution').textContent='透過官方連結安裝。請依平台提示完成確認。';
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
   link.querySelector('span').textContent='下載 '+ext+(pkg?' · '+size(pkg.size):'');
   if(current==='HarmonyNext'&&pkg)link.querySelector('span').textContent='待簽署 HAP · '+size(pkg.size);
   $('state').textContent=status||(pkg?pkg.name:'當前版本沒有提供該安裝包，請檢視其他版本。');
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
   status='正在讀取 GitHub 正式版…';version=tag='';assets.clear();$('retry').hidden=true;
   $('extras').hidden=true;$('release').href=releases+'/latest';offer();
   const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),10000);
   try{
    const res=await fetch('https://api.github.com/repos/'+repo+'/releases/latest',{signal:abort.signal,cache:'no-store',headers:{Accept:'application/vnd.github+json'}});
    if(res.status===404){status='暫未找到公開正式版。請前往 GitHub 檢視。';return;}
    if(res.status===403||res.status===429){status='訪問 GitHub 受限，請直接開啟發布頁。';return;}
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
    status='暫時無法獲取安裝包列表，請開啟 GitHub 釋出頁或稍後重試。';
   }finally{clearTimeout(timer);$('retry').hidden=!status;offer();}
 }
 document.querySelectorAll('[data-device]').forEach(b=>b.onclick=()=>choose(b.dataset.device));
 $('arch').onchange=offer;$('retry').onclick=load;
 choose(current);load();
})();
