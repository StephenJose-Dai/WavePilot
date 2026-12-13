'use strict';
const panelChannel=(()=>{try{return new BroadcastChannel('wp-tray-v1')}catch{return null}})();
const go=name=>document.querySelector('[data-go="'+name+'"]');
const act=target=>window.__TAURI__.core.invoke('shell_action',{action:'tray-'+target});
document.addEventListener('click',e=>{if(e.target.dataset.go)act(e.target.dataset.go);});
document.addEventListener('keydown',e=>{if(e.key==='Escape')act('dismiss');});
const render=data=>{
  if(data?.type!=='status')return;
  document.getElementById('mode').textContent=data.mode+' · 电台状态';
  document.getElementById('node').textContent=data.node||'未选择服务器';
  const badge=document.getElementById('state');
  badge.textContent=data.connecting?'连接中':data.connected?'已连接':'未连接';
  badge.classList.toggle('up',data.connected);
  go('link').disabled=data.connecting||!data.ready;
  go('link').textContent=data.connected?'断开连接':'连接服务器';
  go('pin').textContent=data.pinned?'取消置顶':'窗口置顶';
  go('pin').classList.toggle('on',data.pinned);
};
if(panelChannel)panelChannel.onmessage=e=>render(e.data);
async function sync(){
  panelChannel?.postMessage({type:'query'});
  try{render(await window.__TAURI__.core.invoke('tray_status',{status:null}));}catch{}
}
window.addEventListener('pageshow',sync);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
setInterval(()=>{if(document.hasFocus())sync()},1500);
window.addEventListener('focus',sync);
sync();
