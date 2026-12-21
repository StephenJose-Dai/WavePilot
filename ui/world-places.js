'use strict';
// Load only the country group needed by this QTH. Do not load arbitrary paths.
const worldPlaces=(()=>{
  const loaded=new Map(),loading=new Map();
  let index=gazetteerBlocks,reader=null;
  function use(groups,read){
    for(const pending of loading.values())pending.finish(null);
    loaded.clear();index=groups;reader=read;
  }
  function install(id,block){
    if(reader)return;
    loaded.set(id,block);
    if(loaded.size>3)loaded.delete(loaded.keys().next().value);
    loading.get(id)?.finish(block);
  }
  function load(code){
    const id=index[code];
    if(!Number.isInteger(id))return null;
    if(loaded.has(id))return loaded.get(id);
    if(loading.has(id))return loading.get(id).promise;
    if(reader){
      const source=reader;
      const promise=source(id).catch(()=>null).then(block=>{
        if(reader!==source)return null;
        loading.delete(id);
        if(block){
          loaded.set(id,block);
          if(loaded.size>3)loaded.delete(loaded.keys().next().value);
        }
        return block;
      });
      loading.set(id,{promise,finish:()=>loading.delete(id)});
      return promise;
    }
    const tag=document.createElement('script');
    let done;
    const promise=new Promise(resolve=>{done=resolve;});
    const timer=setTimeout(()=>finish(null),5000);
    function finish(block){
      if(loading.get(id)?.promise!==promise)return;
      clearTimeout(timer);loading.delete(id);tag.remove();done(block);
    }
    loading.set(id,{promise,finish});
    tag.onerror=()=>finish(null);
    tag.src='gazetteer/'+id+'.js';document.head.appendChild(tag);
    return promise;
  }
  const key=s=>s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  // One substitution, extra/missing character, or adjacent transposition.
  function close(a,b){
    if(a===b)return true;
    if(Math.min(a.length,b.length)<5||Math.abs(a.length-b.length)>1)return false;
    if(a.length>b.length)return close(b,a);
    let n=0;
    while(n<a.length&&a[n]===b[n])n++;
    if(a.length!==b.length)return a.slice(n)===b.slice(n+1);
    return a.slice(n+1)===b.slice(n+1)||
      (a[n]===b[n+1]&&a[n+1]===b[n]&&a.slice(n+2)===b.slice(n+2));
  }
  async function search({code,city,state,country}){
    const name=key(city);
    if(name.length<2)return null;
    const regions=(await load(code))?.[code];
    if(!regions)return null;
    const requested=key(state||'');
    const all=Object.entries(regions);
    const specific=all.filter(([abbr,[region]])=>requested&&[key(abbr),key(region)].includes(requested));
    const matches=[];
    let best=0;
    for(const [, [region,rows]] of specific.length?specific:all){
      for(const row of rows.split(';')){
        const [x,y,label,aliases,borough]=row.split('|');
        const names=aliases.split(' ');
        let score=names.includes(name)?4:0;
        if(!score&&specific.length&&name.length>=6&&names.some(s=>close(s,name)))score=1;
        if(!score)continue;
        if(key(label)===name)score++;
        if(borough==='0')score++;
        if(score<best)continue;
        if(score>best){matches.length=0;best=score;}
        matches.push({lon:+x,lat:+y,label:composeAdminRegion([country,region,label])});
      }
    }
    if(!matches.length)return null;
    if(matches.length>1)return {ambiguous:true};
    return {offline:matches[0]};
  }
  return {install,search,close,use};
})();
