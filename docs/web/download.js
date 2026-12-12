'use strict';
(()=>{
 const repo='StephenJose-Dai/WavePilot',releases='https://github.com/'+repo+'/releases';
 const $=id=>document.getElementById(id);
 const android=[['universal','通用版 · 全部架构'],['arm64-v8a','ARM64 · arm64-v8a'],['armeabi-v7a','ARM 32 位 · armeabi-v7a'],['x86_64','x86_64 · 64 位'],['x86','x86 · 32 位']];
 const platforms={
  Windows:['Windows','Windows 10 / 11','EXE',[['x64','x64 · Intel / AMD'],['arm64','ARM64 · Windows on ARM'],['x86','x86 · Windows 10 32 位']],'windows','Windows 10 的 32 位系统请选择 x86。若系统提示未知发布者，请先核对来源和校验值。'],
  macOS:['macOS','Intel 和 Apple Silicon','DMG',[['universal','Universal · 双架构']],'mac','将应用拖入“应用程序”。未公证的应用可能被系统拦截，请按手册核验后再打开。'],
  iPhone:['iPhone','iOS 15 及以上','IPA',[['arm64','ARM64 · iPhone']],'apple','Unsigned IPA 需要个人重签。下载后无法直接安装，请先查看安装步骤。'],
  iPad:['iPad','iPadOS 15 及以上','IPA',[['arm64','ARM64 · iPad']],'apple','Unsigned IPA 需要个人重签。下载后无法直接安装，请先查看安装步骤。'],
  Android:['Android 手机','Android 7.0 及以上','APK',android,'android','不确定架构请选择通用版。升级时请保持手机系列和签名一致。'],
  AndroidPad:['Android 平板','Android 7.0 及以上','APK',android,'android','平板版与手机版使用不同包名，本地记录互相独立。请选择与旧版相同的系列。']
 };
 const ua=navigator.userAgent;
 const detect=()=>/iPhone|iPod/.test(ua)?'iPhone':/iPad/.test(ua)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1?'iPad':/Android/.test(ua)?(/Mobile/.test(ua)?'Android':'AndroidPad'):/Macintosh/.test(ua)?'macOS':'Windows';
 const initial=new URLSearchParams(location.search).get('device');
 let current=Object.keys(platforms).includes(initial)?initial:detect(),version='',tag='',assets=new Map(),status='';
 const size=n=>n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
 function bind(el,asset){
   if(!asset){el.removeAttribute('href');el.hidden=true;return;}
   el.hidden=false;
   el.href=releases+'/download/'+tag+'/'+asset.name;
 }
 function offer(){
   const [name,requirement,ext,options,guide,note]=platforms[current];
   const abi=$('arch').value;
   const stem='WavePilot-'+current+'-'+abi;
   let pkg=assets.get(stem+'-'+version+'.'+ext.toLowerCase());
   const unsigned=ext==='IPA'?assets.get(stem+'-Unsigned-'+version+'.ipa'):null;
   if(unsigned)pkg=unsigned;
   $('system').textContent=name;
   $('requires').textContent=requirement+' · '+ext+(ext==='IPA'&&pkg?(unsigned?' · 需重签':' · Ad Hoc'):'');
   $('caution').textContent=ext==='IPA'&&pkg&&!unsigned?'此 Ad Hoc 包只能安装到描述文件已登记的设备。':note;
   $('howto').href='manual.html#'+guide;
   $('version').hidden=!version;$('version').textContent=tag;
   const link=$('download');
   bind(link,pkg);link.hidden=false;
   link.setAttribute('aria-disabled',String(!pkg));
   link.querySelector('span').textContent='下载 '+ext+(pkg?' · '+size(pkg.size):'');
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
    if(res.status===404){status='暂未找到公开正式版。可先在线体验，或前往 GitHub 查看。';return;}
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
    bind($('source'),assets.get('WavePilot-Source-'+version+'.zip'));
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
