import {readFile,writeFile,appendFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const file=name=>fileURLToPath(new URL('../'+name,import.meta.url));
const local=file(process.argv.includes('--harmony')?
  'harmony/entry/src/main/resources/rawfile/ui/map-config.local.js':'ui/map-config.local.js');
const actions=process.argv.includes('--from-actions');
if(actions&&process.env.GITHUB_ACTIONS!=='true')throw Error('Requires Actions');
const policyOnly=process.argv.includes('--policy');
if(!policyOnly)await rm(local,{force:true});
const {provider,satellite}=JSON.parse(await readFile(file('map-build.json'),'utf8'));
const names=['amap','tianditu','both'];
if(!names.includes(provider)||![...names,'none'].includes(satellite))throw Error('Invalid map-build.json');
const has=k=>provider==='both'||provider===k;
const sat=k=>has(k)&&(satellite==='both'||satellite===k);
if(policyOnly){
  await appendFile(process.env.GITHUB_OUTPUT,'amap='+has('amap')+'\ntdt='+has('tianditu')+'\namapSat='+sat('amap')+'\n');
  process.exit(0);
}
let secrets={};
if(actions)secrets=process.env;
else try{secrets=JSON.parse(await readFile(file('map-keys.local.json'),'utf8'));}
catch(e){if(e.code!=='ENOENT')throw Error('Check map-keys.local.json');}
function key(name){
  const value=(secrets[name]||'').trim();
  if(value&&!/^[A-Za-z0-9_-]{1,256}$/.test(value))throw Error('Invalid '+name);
  return value;
}
const cfg={provider,satellite};
if(has('amap')){
  const standard=key('AMAP_KEY'),code=key('AMAP_SECURITY_CODE');
  const js=sat('amap')?key('AMAP_JS_KEY'):'';
  cfg.amapKey=js||standard;
  cfg.amapSecurityCode=cfg.amapKey?code:'';
  const service=js&&standard&&standard!==js?standard:key('AMAP_WEB_SERVICE_KEY');
  if(service&&service!==cfg.amapKey)cfg.amapServiceKey=service;
  if(js)cfg.amapJs=true;
  if(actions&&sat('amap')&&(!cfg.amapKey||(!js&&!code)))
    throw Error('AMap satellite requires a JS API key. Set AMAP_JS_KEY and its AMAP_SECURITY_CODE.');
  if(!cfg.amapKey)console.warn('AMAP_KEY missing');
}
if(has('tianditu')){
  cfg.tdtKey=key('TIANDITU_KEY');
  const service=key('TIANDITU_SERVICE_KEY');
  if(service&&service!==cfg.tdtKey)cfg.tdtServiceKey=service;
  if(actions&&!cfg.tdtKey)throw Error('Set TIANDITU_KEY in Actions Secrets');
}
await writeFile(local,'window.WAVEPILOT_MAP_CONFIG = Object.freeze('+JSON.stringify(cfg)+');\n',{mode:0o600,flag:'wx'});
console.log('Map build:',provider,'satellite:',satellite);
