'use strict';
// A local worker creates a workbook only on demand. No user data goes online.
function buildReport({rows,format,title}){
  if(format==='txt')return new TextEncoder().encode(rows);
  if(format==='csv'){
    const quote=v=>{
      let s=String(v??'');
      if(/^[\s\u0000-\u001f]*[=+@-]/.test(s))s="'"+s;
      return '"'+s.replaceAll('"','""')+'"';
    };
    return new TextEncoder().encode('\ufeff'+rows.map(r=>r.map(quote).join(',')).join('\r\n'));
  }
  if(!['xls','xlsx'].includes(format))throw Error('无效的文件类型');
  const book=XLSX.utils.book_new(),limit=format==='xls'?65535:1048575;
  // BIFF8's inline LABEL records lose data after 255 characters. Write a
  // shared string table and keep each string within a single BIFF record.
  // A continuation column also preserves unusually long multi-station notes.
  const max=format==='xls'?3800:32760;
  const split=value=>{
    const text=String(value??''),parts=[];
    let start=0;
    while(text.length-start>max){
      let end=start+max;
      if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
      parts.push(text.slice(start,end));start=end;
    }
    parts.push(text.slice(start));return parts;
  };
  const counts=rows[0].map(()=>1);
  for(let n=1;n<rows.length;n++)rows[n].forEach((v,j)=>{
    if(String(v??'').length>max)counts[j]=Math.max(counts[j],split(v).length);
  });
  const columns=rows[0].flatMap((h,j)=>Array.from({length:counts[j]},(_,i)=>i?h+' (续 '+i+')':h));
  if(columns.length>(format==='xls'?256:16384))throw Error('内容超出工作表列数限制，请选择 CSV');
  const cells=row=>row.flatMap((v,j)=>{
    if(counts[j]===1)return String(v??'');
    const parts=split(v);
    while(parts.length<counts[j])parts.push('');
    return parts;
  });
  for(let i=1,page=1;i===1||i<rows.length;i+=limit,page++){
    const tab=XLSX.utils.aoa_to_sheet([columns,...rows.slice(i,i+limit).map(cells)]);
    tab['!cols']=columns.map(h=>({wch:/内容|坐标|录音|QTH|ID$/.test(h)?36:22}));
    XLSX.utils.book_append_sheet(book,tab,title+(page>1?'-'+page:''));
  }
  return new Uint8Array(XLSX.write(book,{bookType:format==='xls'?'biff8':'xlsx',type:'array',compression:true,bookSST:format==='xls'}));
}
if(typeof document==='undefined'){
  self.onmessage=({data})=>{
    try{
      if(data.format.startsWith('xls')){
        try{importScripts('vendor/xlsx.full.min.js');}catch{self.postMessage({workerFallback:true});return;}
      }
      const bytes=buildReport(data);
      self.postMessage({bytes},[bytes.buffer]);
    }catch(e){self.postMessage({error:String(e?.message||e)});}
  };
}
async function reportBytes(data){
  const bytes=await new Promise((resolve,reject)=>{
    let w;
    try{w=new Worker('exports.js');}catch{resolve(null);return;}
    w.onerror=e=>{e.preventDefault();w.terminate();resolve(null);};
    w.onmessage=e=>{
      w.terminate();
      if(e.data.workerFallback){resolve(null);return;}
      if(e.data.error)reject(Error(e.data.error));else resolve(e.data.bytes);
    };
    w.postMessage(data);
  });
  if(bytes)return bytes;
  if(data.format.startsWith('xls')&&!window.XLSX)await new Promise((resolve,reject)=>{
    const s=document.createElement('script');s.src='vendor/xlsx.full.min.js';
    s.onload=resolve;s.onerror=()=>reject(Error('无法加载 Excel 组件'));document.head.append(s);
  });
  return buildReport(data);
}
async function saveReport(name,bytes){
  if(!bytes?.length)throw Error('文件内容为空');
  if(!nativeApp){
    const link=document.createElement('a'),url=URL.createObjectURL(new Blob([bytes]));
    link.href=url;link.download=name;document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    return '已提交浏览器下载，请在下载记录中确认';
  }
  const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
  const send=(op,offset,content='')=>invoke('export_chunk',{op,name,id,offset,content,size:bytes.length});
  try{
    for(let i=0;i<bytes.length;i+=98304){
      let raw='';
      for(let j=i;j<Math.min(bytes.length,i+98304);j+=8192)raw+=String.fromCharCode(...bytes.subarray(j,j+8192));
      await send('write',i,btoa(raw));
    }
    const receipt=await send('finish',bytes.length);
    if(receipt===false||receipt==='cancelled')return '';
    if(typeof receipt!=='string'||!receipt.trim())throw Error('未收到系统保存确认');
    if(androidTree()){
      try{
        const shared=await treeOperation('report',receipt);
        if(shared)return '已保存 · '+shared;
      }catch{}
      return '未能写入已授权目录，文件保留在应用内 · '+receipt;
    }
    return '已保存 · '+receipt;
  }finally{await send('clear',0).catch(()=>{});}
}
// Local time and callsigns make a single contact easy to find. ASCII only.
function contactName(r,segment){
  const d=new Date((segment||r).startAtMs||(segment||r).timestampMs||Date.now()),two=n=>String(n).padStart(2,'0');
  const stamp=d.getFullYear()+two(d.getMonth()+1)+two(d.getDate())+'-'+two(d.getHours())+two(d.getMinutes())+two(d.getSeconds());
  const calls=segment?[segment.direction,segment.callsign]:(r.participants||[]).map(p=>p.callsign);
  const names=[...new Set(calls)].map(c=>String(c||'').toUpperCase().replace(/[^A-Z0-9-]/g,'')).filter(Boolean).slice(0,3);
  return ('WavePilot-QSO-'+[stamp,...names].join('-')).slice(0,90);
}
async function exportReport(group,record=null,segment=null){
  if(exportReport.busy)return toast('请等待当前导出完成');
  const qso=group==='qso',result=$(group+'ExportResult'),format=$(group+'ExportFormat').value;
  const button=$(qso?'exportQso':'exportLogs');
  exportReport.busy=button.disabled=true;result.hidden=false;result.dataset.error='false';result.textContent='正在生成文件…';
  try{
    const bytes=await reportBytes({rows:qso?qsoTable(record,segment):logTable(format),format,title:qso?'通联记录':'系统日志'});
    result.textContent='正在保存文件…';
    const message=await saveReport((record?contactName(record,segment):qso?'WavePilot-QSO-and-Talkspurts':'WavePilot-system-logs')+'.'+format,bytes);
    result.textContent=message||'已取消保存';
    if(message)toast(message);
  }catch(e){
    result.dataset.error='true';result.textContent='导出失败 · '+errorText(e);toast(result.textContent,'error');
  }finally{exportReport.busy=button.disabled=false;}
}
