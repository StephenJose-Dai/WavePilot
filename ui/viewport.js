'use strict';
for(const name of ['gesturestart','gesturechange','gestureend','touchmove','wheel']){
  window.addEventListener(name,e=>{
    const modifier=e.ctrlKey||e.metaKey;
    if(name==='wheel'&&!modifier)return;
    if(name==='touchmove'&&e.touches.length<2)return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },{capture:true,passive:false});
}
function blockWindowShortcuts(){
  const cancel=e=>{e.preventDefault();e.stopImmediatePropagation();};
  window.addEventListener('contextmenu',cancel,true);
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey&&['c','v'].includes(e.key.toLowerCase())){
      // WKWebView normally binds these actions to Command, not Control.
      if(e.isTrusted&&/Mac|iPad|iPhone/.test(navigator.platform)){
        cancel(e);
        if(e.key.toLowerCase()==='c')document.execCommand('copy');
        else {
          const target=document.activeElement;
          if(!target?.matches('input:not([readonly]):not([disabled]),textarea:not([readonly]):not([disabled]),[contenteditable=true]'))return;
          if(!document.execCommand('paste')&&navigator.clipboard?.readText){
            navigator.clipboard.readText().then(text=>{
              if(target===document.activeElement&&text)document.execCommand('insertText',false,text);
            }).catch(()=>{});
          }
        }
      }
      return;
    }
    if(e.key==='F11'&&!e.repeat&&!e.altKey&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey)window.fullKey?.('F11');
    if(e.altKey||e.metaKey||e.ctrlKey||/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)||
       ['ContextMenu','BrowserBack','BrowserForward','BrowserRefresh','BrowserHome'].includes(e.key)||
       (e.shiftKey&&['Insert','Delete'].includes(e.key)))cancel(e);
  },true);
}
blockWindowShortcuts();
