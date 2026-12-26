'use strict';
// Route for update downloads only. Direct unless the operator chooses otherwise.
const updateProxy=(()=>{
  const labels={direct:'直连',system:'跟随系统代理',http:'HTTP 代理',https:'HTTPS 代理',socks5:'SOCKS5 代理',socks4a:'SOCKS4a 代理',socks4:'SOCKS4 代理'};
  const hints={direct:'不使用任何代理，包括系统里设置的代理。',system:'使用系统设置或环境变量中的代理。手机上通常等同于直连。',
    http:'大多数代理软件都提供 HTTP 端口。',https:'与代理服务器之间也使用 TLS 加密，本机代理软件一般不用此项。',
    socks5:'域名由代理服务器解析。',socks4a:'域名由代理服务器解析，不支持密码。',socks4:'域名在本机解析，不支持密码。'};
  const scope='改好后立即生效，下一次更新就会使用，无需保存或重启。用于更新呼号库、服务器目录、声码器与插件备份、离线地名库和软件版本。通联、地图和资料查询不经过代理。';
  const available=()=>nativeApp&&shell.os!=='harmony';
  const custom=mode=>!['direct','system'].includes(mode);
  const mode=()=>labels[state.proxyMode]?state.proxyMode:'direct';
  let testing=0,typing;
  const result=(text,failed=false)=>{$('proxyResult').textContent=text;$('proxyResult').dataset.error=String(failed);};
  function paint(){
    const chosen=$('proxyMode').value,own=custom(chosen);
    $('proxyCard').hidden=!available();
    for(const b of $all('[data-proxy-open]'))b.hidden=!available();
    for(const field of $all('#proxyCard [data-proxy]'))field.hidden=!own;
    $('proxyPasswordField').hidden=!own||chosen.startsWith('socks4');
    $('proxyPassword').placeholder=storage.credentials.proxy?'已加密保存，留空沿用':'';
    $('proxyHint').textContent=hints[chosen]+scope;
    $('proxyState').textContent=labels[mode()]+(custom(mode())?' · '+state.proxyHost+':'+state.proxyPort:'');
  }
  // Pasting "socks5://127.0.0.1:7890" or "127.0.0.1:7890" fills the fields.
  function split(){
    const m=/^(?:(https?|socks5|socks5h|socks4a?):\/\/)?(\[[0-9a-f:.]+\]|[^\s:/@]+)(?::(\d{1,5}))?\/?$/i.exec($('proxyHost').value.trim());
    if(!m)return;
    if(m[1])$('proxyMode').value=m[1].toLowerCase().replace('socks5h','socks5');
    $('proxyHost').value=m[2];
    if(m[3])$('proxyPort').value=m[3];
  }
  const route=()=>custom(mode())?{mode:mode(),host:state.proxyHost,port:Number(state.proxyPort)||0,user:state.proxyUser||''}:{mode:mode(),host:'',port:0,user:''};
  // True once the route shown on the page is the one in use.
  async function apply(){
    split();
    testing++;$('proxyTest').disabled=false;
    const next={mode:$('proxyMode').value,host:$('proxyHost').value.trim(),port:Number($('proxyPort').value),user:$('proxyUser').value.trim()};
    if(custom(next.mode)&&(!next.host||!Number.isInteger(next.port)||next.port<1||next.port>65535)){
      paint();result('填写地址和端口后立即生效，目前仍为'+labels[mode()]);return false;
    }
    if(!custom(next.mode))Object.assign(next,{host:'',port:0,user:''});
    try{
      const typed=$('proxyPassword').value;
      if(custom(next.mode)&&(!next.user||typed)&&(typed||storage.credentials.proxy)){
        await storage.credential('proxy',next.user&&typed?typed:null);$('proxyPassword').value='';
      }
      await invoke('update_proxy',{route:next});
    }catch(e){paint();result(errorText(e),true);return false;}
    state.proxyMode=next.mode;
    if(custom(next.mode))Object.assign(state,{proxyHost:next.host,proxyPort:String(next.port),proxyUser:next.user});
    persist();paint();databases.retry();result('已立即生效，无需保存或重启');
    return true;
  }
  async function test(){
    if(!await apply())return;
    const own=++testing;
    $('proxyTest').disabled=true;result('正在测试…');
    try{
      const list=await bounded(invoke('update_proxy_test'),30000);
      if(own!==testing)return;
      const good=list.filter(x=>x.ms!=null).length;
      result(list.map(x=>x.name+' '+(x.error||x.ms+' 毫秒')).join(' · ')+(good?'':custom(mode())?'。请检查代理地址、端口、类型和账号':'。请检查网络，或设置代理'),!good);
    }catch(e){if(own===testing)result('测试失败 · '+errorText(e),true);}
    finally{if(own===testing)$('proxyTest').disabled=false;}
  }
  function init(){
    if(!available()){paint();return;}
    $('proxyMode').value=mode();$('proxyHost').value=state.proxyHost||'';$('proxyPort').value=state.proxyPort||'';$('proxyUser').value=state.proxyUser||'';
    // Sent before any update can start.
    invoke('update_proxy',{route:route()}).catch(e=>addSystem('更新代理设置无效 · '+errorText(e),'WARN'));
    for(const id of ['proxyMode','proxyHost','proxyPort','proxyUser','proxyPassword'])$(id).onchange=()=>{clearTimeout(typing);void apply();};
    // Also without leaving the field.
    for(const id of ['proxyHost','proxyPort','proxyUser'])$(id).oninput=()=>{clearTimeout(typing);result('正在输入…');typing=setTimeout(()=>void apply(),900);};
    $('proxyTest').onclick=()=>void test();
    for(const b of $all('[data-proxy-open]'))b.onclick=()=>{navigate('servers');$('proxyCard').scrollIntoView({block:'center'});};
    paint();
  }
  return {init,paint,get active(){return available()&&custom(mode());},get label(){return labels[mode()];}};
})();
