'use strict';
(()=>{
 const repo='StephenJose-Dai/WavePilot',releases='https://github.com/'+repo+'/releases';
 const $=id=>document.getElementById(id);
 const android=[['universal','Universal · All ABIs'],['arm64-v8a','ARM64 · arm64-v8a'],['armeabi-v7a','ARM 32-bit · armeabi-v7a'],['x86_64','x86_64 · 64-bit'],['x86','x86 · 32-bit']];
 const platforms={
  Windows:['Windows','Windows 10 / 11','EXE',[['x64','x64 · Intel / AMD'],['arm64','ARM64 · Windows on ARM'],['x86','x86 · Windows 10 32-bit']],'windows','Choose x86 for 32-bit Windows 10. Check the source and checksum before running the installer.'],
  Portable:['Windows portable','Windows 10 / 11','ZIP',[['x64','x64 · Intel / AMD'],['arm64','ARM64'],['x86','x86 · 32-bit']],'windows','Extract all files before running wavepilot.exe. Requires WebView2. Settings remain in your user profile.'],
  Linux:['Linux','glibc 2.36+ · WebKitGTK 4.1','DEB',['deb','rpm','appimage','uab'].flatMap(fmt=>[['x64','x86-64'],['arm64','ARM64 / Raspberry Pi 64-bit'],['armv7','ARMv7 / Raspberry Pi 32-bit'],['x86','x86 / i686']].filter(([arch])=>fmt!=='uab'||['x64','arm64'].includes(arch)).map(([arch,title])=>[arch+'-'+fmt,({appimage:'Portable AppImage',uab:'Linglong UAB'}[fmt]||fmt.toUpperCase())+' · '+title])),'linux','Check the package manager, architecture and dependencies before choosing DEB or RPM.'],
  HarmonyNext:['HarmonyOS NEXT','HarmonyOS 5.0+ · ARM64','HAP',[['arm64','Phone and tablet']],'harmony','Developer preview. The maintainer must sign this HAP for registered devices before it can be installed.'],
  HarmonyOS:['HarmonyOS with APK support','Requires Android app support','APK',[['universal','Phone · Universal APK'],['pad','Tablet · Universal APK']],'android','Uses signed Android builds. Unsupported on native HarmonyOS NEXT.'],
  macOS:['macOS','Intel and Apple silicon','DMG',[['universal','Universal · Both architectures']],'mac','Drag to Applications. Verify the origin before opening an unnotarized app.'],
  iPhone:['iPhone','iOS 15+','IPA',[['arm64','ARM64 · iPhone']],'apple','Sign the unsigned IPA before installation. See the manual.'],
  iPad:['iPad','iPadOS 15+','IPA',[['arm64','ARM64 · iPad']],'apple','Sign the unsigned IPA before installation. See the manual.'],
  Android:['Android phone','Android 7.0+','APK',android,'android','Choose universal if unsure. Keep the same package and signature to upgrade.'],
  AndroidPad:['Android tablet','Android 7.0+','APK',android,'android','Phone and tablet editions store separate data. Update the same edition.']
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
   $('requires').textContent=(ext==='UAB'?'Linglong · x64 / ARM64':requirement)+' · '+ext+(ext==='IPA'&&pkg?(unsigned?' · Signing required':' · Ad Hoc'):'');
   $('caution').textContent=ext==='UAB'?'Requires Linglong. Verify and install with ll-cli install.':
     ext==='AppImage'?'Make executable and run. Requires GTK 3, WebKitGTK 4.1 and compatible libraries.':
     ext==='IPA'&&pkg&&!unsigned?'Ad Hoc builds require a registered device.':note;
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
         link.querySelector('span').textContent='Open install link';
         $('caution').textContent='Use the official link and follow the prompts on your device.';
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
   link.querySelector('span').textContent='Download '+ext+(pkg?' · '+size(pkg.size):'');
   if(current==='HarmonyNext'&&pkg)link.querySelector('span').textContent='Unsigned HAP · '+size(pkg.size);
   $('state').textContent=status||(pkg?pkg.name:'No matching file in this release. Check earlier releases.');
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
   status='Checking GitHub Releases…';version=tag='';assets.clear();$('retry').hidden=true;
   $('extras').hidden=true;$('release').href=releases+'/latest';offer();
   const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),10000);
   try{
    const res=await fetch('https://api.github.com/repos/'+repo+'/releases/latest',{signal:abort.signal,cache:'no-store',headers:{Accept:'application/vnd.github+json'}});
    if(res.status===404){status='No public release found. Check GitHub.';return;}
    if(res.status===403||res.status===429){status='GitHub rate limit or access restriction. Open Releases directly.';return;}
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
    status='Unable to load assets. Retry or open GitHub Releases.';
   }finally{clearTimeout(timer);$('retry').hidden=!status;offer();}
 }
 document.querySelectorAll('[data-device]').forEach(b=>b.onclick=()=>choose(b.dataset.device));
 $('arch').onchange=offer;$('retry').onclick=load;
 choose(current);load();
})();
