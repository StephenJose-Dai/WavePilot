'use strict';
for(const name of ['gesturestart','gesturechange','gestureend','touchmove','wheel','keydown']){
  window.addEventListener(name,e=>{
    const modifier=e.ctrlKey||e.metaKey;
    if(name==='wheel'&&!modifier)return;
    if(name==='touchmove'&&e.touches.length<2)return;
    if(name==='keydown'&&(!modifier||!['+','=','-','0','_','Add','Subtract'].includes(e.key)))return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },{capture:true,passive:false});
}
