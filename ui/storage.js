'use strict';
// The cache is process-local. Web storage is read only by the one-time importer.
const pendingWrites=new Set();
const storage=(()=>{
  const cache=new Map(),credentials={radioid:false,brandmeister:false};
  let tail=Promise.resolve(),ready=false;
  const pendingSettings=new Map();
  const committed=new Map();
  const legacyDb='wavepilot-history';
  const legacyKeys=['wavepilot-app-full','wp-window-pinned','wavepilot.autoAppUpdates',
    'wavepilot-ip-fallback-consent','wp-access-completed'];
  const call=(command,args={})=>window.__TAURI__.core.invoke(command,args);
  function queue(work){
    const task=tail.then(work);
    pendingWrites.add(task);
    tail=task.then(()=>pendingWrites.delete(task),()=>{
      pendingWrites.delete(task);
      toast('加密数据库操作失败，请检查磁盘空间与文件权限','error');
    });
    return task;
  }
  function openOldHistory(){
    return new Promise((resolve,reject)=>{
      if(!window.indexedDB)return resolve(null);
      let absent=false;
      const req=indexedDB.open(legacyDb);
      req.onupgradeneeded=()=>{absent=true;req.transaction.abort();};
      req.onerror=()=>absent?resolve(null):reject(req.error);
      req.onblocked=()=>reject(Error('请关闭其他旧版窗口后重试'));
      req.onsuccess=()=>resolve(req.result);
    });
  }
  function oldBatch(db,last){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('history','readonly');
      const req=tx.objectStore('history').getAll(last==null?null:IDBKeyRange.lowerBound(last,true),200);
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  async function migrate(){
    const old=window.localStorage,settings=Object.create(null);
    for(const k of Object.keys(old)){
      if(legacyKeys.includes(k)||k.startsWith('wp-dir-v1:'))settings[k]=old.getItem(k);
    }
    const db=await openOldHistory();
    if(db){
      try{
        let last;
        for(;;){
          const rows=await oldBatch(db,last);
          if(!rows.length)break;
          await call('vault_history_write',{rows,legacy:true});
          last=rows[rows.length-1].id;
          if(last==null)throw Error('旧版日志缺少编号');
          if(rows.length<200)break;
        }
      }finally{db.close();}
    }
    const fallback=JSON.parse(old.getItem('wavepilot-history-fallback-v1')||'{}');
    for(const [kind,items] of Object.entries(fallback)){
      if(!Array.isArray(items))throw Error('旧版日志格式异常');
      for(let i=0;i<items.length;i+=200){
        const rows=items.slice(i,i+200).map(row=>({...row,kind}));
        await call('vault_history_write',{rows,legacy:true});
      }
    }
    const result=await call('vault_finish_import',{settings});
    if(!result?.imported)throw Error('迁移尚未完成');
    // Never delete originals until every SQL transaction has been acknowledged.
    try{
      for(const name of [...Object.keys(settings),'wavepilot-history-fallback-v1','wavepilot-gps-temp']){
        old.removeItem(name);
      }
      if(db)await new Promise((resolve,reject)=>{
        const req=indexedDB.deleteDatabase(legacyDb);
        req.onsuccess=()=>resolve();
        req.onblocked=req.onerror=()=>reject(Error('清理被阻止'));
      });
    }catch{toast('迁移成功，部分旧版 WebView 数据未能清除','warn');}
    return result;
  }
  async function open(){
    let snapshot=await call('vault_open');
    if(snapshot?.imported===false)snapshot=await migrate();
    if(!snapshot?.imported||!snapshot.settings||!snapshot.credentials)throw Error('加密数据库未初始化');
    cache.clear();committed.clear();
    for(const [k,v] of Object.entries(snapshot.settings)){cache.set(k,v);committed.set(k,v);}
    Object.assign(credentials,snapshot.credentials);
    ready=true;
  }
  function change(key,value){
    if(!ready)throw Error('加密数据库未解锁');
    const previous=cache.get(key)??null;
    if(value===previous)return pendingSettings.get(key)||Promise.resolve();
    if(value===null)cache.delete(key);else cache.set(key,value);
    const task=queue(async()=>{
      try{
        await call('vault_setting',{key,value});
        if(value===null)committed.delete(key);else committed.set(key,value);
      }catch(error){
        if((cache.get(key)??null)===value){
          if(committed.has(key))cache.set(key,committed.get(key));else cache.delete(key);
        }
        throw error;
      }
    });
    pendingSettings.set(key,task);
    const done=()=>{if(pendingSettings.get(key)===task)pendingSettings.delete(key);};
    task.then(done,done);
    return task;
  }
  async function credential(service,value){
    await queue(()=>call('vault_credential',{service,value}));
    credentials[service]=value!==null;
  }
  function write(row){
    // Snapshot now: live QSO objects are mutated again before the native call may run.
    const rows=[JSON.parse(JSON.stringify(row))];
    return queue(()=>call('vault_history_write',{rows,legacy:false}));
  }
  function records(kind){
    return queue(async()=>{
      const all=[];
      for(;;){
        const page=await call('vault_history_list',{kind,offset:all.length});
        all.push(...page);
        if(page.length<500)return all;
      }
    });
  }
  return {open,credentials,credential,write,records,prune:cutoff=>queue(()=>call('vault_prune',{cutoff})),
    get ready(){return ready;},getItem:key=>cache.get(key)??null,
    setItem:(key,value)=>change(key,String(value)),removeItem:key=>change(key,null),
    flush:async()=>{while(pendingWrites.size)await Promise.allSettled([...pendingWrites]);}};
})();

function paintStorageActions(){
  const translations={
    'zh-CN':['已加密保存，留空沿用','保存','删除已存凭据','清屏','恢复显示','只清除当前分类的显示，保留数据库记录','凭据已保存'],
    'zh-TW':['已加密儲存，留空沿用','儲存','刪除已存憑證','清屏','恢復顯示','僅清除目前分類的顯示，保留資料庫記錄','憑證已儲存'],
    en:['Saved securely. Leave blank to reuse','Save','Delete saved credential','Clear view','Restore view','Hide entries in this tab only. Records are kept.','Credential saved']
  };
  const t=translations[getLang()]||translations['zh-CN'];
  for(const [service,id] of [['radioid','radioIdApiToken'],['brandmeister','bmApiKey']]){
    const saved=storage.credentials[service],field=$(id);
    if(!field.dataset.hint)field.dataset.hint=field.placeholder;
    field.placeholder=saved?t[0]:field.dataset.hint;
    $(service+'Save').textContent=t[1];
    $(service+'Remove').textContent=t[2];
    $(service+'Remove').hidden=!saved;
    $(service+'Saved').textContent=saved?t[6]:'';
  }
  $('clearLogView').textContent=t[3];
  $('restoreLogView').textContent=t[4];
  $('clearLogView').title=t[5];
}
async function changeCredential(service,remove=false,explicit=false){
  const id=service==='radioid'?'radioIdApiToken':'bmApiKey';
  const field=$(id),value=field.value.trim();
  if(!remove&&!value){
    if(explicit){toast('请先输入要保存的凭据','warn');field.focus();}
    return !explicit;
  }
  const save=$(service+'Save'),del=$(service+'Remove');
  save.disabled=del.disabled=true;
  try{
    await storage.credential(service,remove?null:value);
    if(field.value.trim()===value)field.value='';
    if(service==='brandmeister'){
      $('bmHotspotStatus').dataset.profile='';
      $('bmHotspotStatus').textContent=remove?bmPublicLabel():'凭据已保存';
      $('bmTalkgroupSummary').textContent='—';
    }
    paintStorageActions();
    if(explicit)toast(remove?'已删除本机保存的凭据':'已写入加密配置库');
    return true;
  }catch{toast('凭据写入失败，请重试','error');return false;}
  finally{save.disabled=del.disabled=false;}
}
function bindStorageActions(){
  $('storageLicense').onclick=async()=>{
    try{
      const r=await fetch('storage-licenses.txt');
      if(!r.ok)throw Error();
      const body=await r.text();
      showModal('<h2>存储组件许可</h2><pre class="storage-license-copy" id="storageLicenseText"></pre><div class="modal-actions"><button class="secondary-button" id="closeComponent">关闭</button></div>');
      $('storageLicenseText').textContent=body;
    }catch{toast('请查看源码中的 ui/storage-licenses.txt','warn');}
  };
  paintStorageActions();
  for(const service of ['radioid','brandmeister']){
    $(service+'Save').onclick=()=>changeCredential(service,false,true);
    $(service+'Remove').onclick=()=>{
      const label=service==='radioid'?'RadioID API Token':'BrandMeister API Key';
      showModal('<h2>删除已存凭据？</h2><p>将从本机配置库中删除 '+label+'，不会撤销服务商处的密钥。</p>'+
        '<div class="modal-actions"><button class="secondary-button" id="closeComponent">取消</button>'+
        '<button class="primary-button" id="confirmCredentialDelete">确认删除</button></div>');
      $('confirmCredentialDelete').onclick=()=>{closeModal();changeCredential(service,true,true);};
    };
  }
  $('clearLogView').onclick=()=>{
    hiddenLogs.set(activeLog,new Set(logs[activeLog].map(row=>row.id)));
    renderLogs();
  };
  $('restoreLogView').onclick=()=>{hiddenLogs.delete(activeLog);renderLogs();};
}
