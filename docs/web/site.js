'use strict';
const symbols={
 signal:'<circle cx="12" cy="9" r="2"/><path d="M8 5a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 2a10 10 0 0 0 0 14M19 2a10 10 0 0 1 0 14M12 11 8 22m4-11 4 11M10 18h4"/>',
 arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
 external:'<path d="M5 19 19 5M6 5h13v13"/>',
 download:'<path d="M12 2v13M6.5 10l5.5 5.5 5.5-5.5M3 15v5a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-5"/>',
 list:'<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M7 8h.2M10 8h7M7 12h.2M10 12h7M7 16h.2M10 16h7"/>',
 refresh:'<path d="M3 11a9 9 0 0 1 16-5l2 3m0-6v6h-6m6 4a9 9 0 0 1-16 5l-2-3m0 6v-6h6"/>',
 search:'<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
 phone:'<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 5h2M11 19h2"/>',
 tablet:'<rect x="4" y="2" width="16" height="20" rx="2.5"/><path d="M11 19h2"/>',
 pad:'<rect x="1.5" y="4" width="21" height="16" rx="2.5"/><path d="M5 11v2"/>',
 windows:'<path stroke="none" fill="currentColor" d="M2 4l8-1v8H2zm9.5-1.2L22 1.3V11H11.5zM2 12.5h8v8L2 19.4zm9.5 0H22v10.2l-10.5-1.6z"/>',
 apple:'<path stroke="none" fill="currentColor" d="M17 1c.2 2.4-1.8 5.1-4.3 5.1C12.6 3.4 14.5 1.4 17 1ZM21 17c-.6 1.7-2.5 5.6-4.8 5.6-1.4 0-2.1-.9-3.8-.9s-2.6.9-3.8.9c-2.6 0-5.6-5.7-5.6-10.1 0-3.6 2.3-6.4 5.6-6.4 1.6 0 2.7 1 3.9 1 1.1 0 2.5-1.1 4.4-1.1 1.6 0 3.2.9 4 2.2-3.7 2.5-3.4 6.8.1 8.8Z"/>',
 android:'<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M1 18a11 11 0 0 1 22 0Zm5-4a1.3 1.3 0 1 0 2.6 0A1.3 1.3 0 0 0 6 14Zm9.4 0a1.3 1.3 0 1 0 2.6 0 1.3 1.3 0 0 0-2.6 0Z"/><path d="m5 4 3 5m11-5-3 5"/>',
 github:'<path fill="currentColor" stroke="none" d="M12 1a11 11 0 0 0-3.47 21.43c.55.1.75-.24.75-.53v-2.06c-3.06.66-3.7-1.3-3.7-1.3-.5-1.26-1.22-1.6-1.22-1.6-1-.68.08-.67.08-.67 1.1.07 1.68 1.13 1.68 1.13.98 1.68 2.58 1.2 3.2.92.1-.71.38-1.2.7-1.47-2.45-.28-5.02-1.22-5.02-5.44 0-1.2.43-2.18 1.13-2.95-.11-.28-.49-1.4.11-2.91 0 0 .92-.3 3.03 1.13a10.5 10.5 0 0 1 5.5 0c2.1-1.43 3.02-1.13 3.02-1.13.6 1.51.22 2.63.11 2.91a4.26 4.26 0 0 1 1.13 2.95c0 4.23-2.58 5.15-5.03 5.43.4.34.75 1.01.75 2.04v3.02c0 .3.2.63.76.53A11 11 0 0 0 12 1Z"/>'
};
for(const el of document.querySelectorAll('[data-icon]')){
 el.setAttribute('aria-hidden','true');
 el.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+symbols[el.dataset.icon]+'</svg>';
}
const locale=document.querySelector('.locale');
if(locale){
 const lang=document.documentElement.lang;
 locale.value=lang;
 locale.addEventListener('change',()=>{
   const root=new URL(lang==='zh-CN'?'./':'../',location.href);
   const page=location.pathname.endsWith('manual.html')?'manual.html':'index.html';
   const url=new URL((locale.value==='zh-CN'?'':locale.value+'/')+page,root);
   url.hash=location.hash;url.search=location.search;
   const device=document.querySelector('#platforms [aria-pressed="true"]')?.dataset.device;
   if(device)url.searchParams.set('device',device);
   location.assign(url.href);
 });
}

// One Busuanzi script and one site-wide page view per load. The HAM
// ordinal counts visits including repeat loads, so it uses the same PV.
const siteVisits=document.querySelector('.site-visits');
if(siteVisits){
 const pv=siteVisits.querySelector('#busuanzi_value_site_pv');
 const ordinal=siteVisits.querySelector('[data-visit-number]');
 function revealVisits(){
   const count=pv.textContent.trim();
   if(!/^\d+$/.test(count))return;
   ordinal.textContent=count;
   siteVisits.hidden=false;
   changes.disconnect();
 }
 const changes=new MutationObserver(revealVisits);
 changes.observe(pv,{subtree:true,childList:true,characterData:true});
 revealVisits();
}
