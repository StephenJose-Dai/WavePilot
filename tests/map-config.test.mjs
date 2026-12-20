// Only synthetic credentials are used. No network access or change to the developer's config.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {randomBytes} from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
const key = randomBytes(16).toString('hex');
const code = randomBytes(16).toString('hex');
const policy={provider:'amap',satellite:'none'};
const empty = {...policy,amapKey:'', amapSecurityCode:''};

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wavepilot-test-'));
  t.after(()=>rmSync(dir,{force:true, recursive:true}));
  function copy(name) {
    mkdirSync(path.dirname(path.join(dir,name)),{recursive:true});
    cpSync(path.join(root,name),path.join(dir,name),{recursive:true});
  }
  writeFileSync(path.join(dir,'map-build.json'),JSON.stringify(policy));
  copy('scripts/prepare-map-config.mjs');
  copy('ui/map-config.example.js');
  const local = path.join(dir,'ui/map-config.local.js');
  function run(args, values={}, ok=true) {
    const result = spawnSync(process.execPath,['scripts/prepare-map-config.mjs',...args],{
      cwd:dir,encoding:'utf8',env:{...process.env,GITHUB_ACTIONS:'true',AMAP_WEB_SERVICE_KEY:'',AMAP_KEY:'',AMAP_SECURITY_CODE:'',...values}
    });
    assert.equal(result.status,ok?0:1);
    for (const secret of [key,code]) assert.ok(!(result.stdout+result.stderr).includes(secret));
  }
  function read() {
    const sandbox = {window:{}};
    vm.runInNewContext(readFileSync(local,'utf8'),sandbox);
    assert.ok(Object.isFrozen(sandbox.window.WAVEPILOT_MAP_CONFIG));
    return {...sandbox.window.WAVEPILOT_MAP_CONFIG};
  }
  const actions = (values, ok=true)=>run(['--from-actions'],values,ok);
  return {dir,copy,local,run,read,actions};
}

test('local bootstrap is empty and a repeat build regenerates only allowed credentials', t=>{
  const f=fixture(t);
  f.run([],{AMAP_KEY:key}); assert.deepEqual(f.read(),empty);
  writeFileSync(path.join(f.dir,'map-keys.local.json'),JSON.stringify({AMAP_KEY:key}));
  f.run([]); assert.deepEqual(f.read(),{...empty,amapKey:key});
  f.actions({GITHUB_ACTIONS:'false',AMAP_KEY:key},false);
  assert.deepEqual(f.read(),{...empty,amapKey:key});
});
test('key only, key plus JS security code, blank and orphan security code', t=>{
  const f=fixture(t);
  f.actions({AMAP_KEY:' '+key+'\n'});
  assert.deepEqual(f.read(),{...empty,amapKey:key});
  f.actions({AMAP_KEY:key,AMAP_SECURITY_CODE:code});
  assert.deepEqual(f.read(),{...policy,amapKey:key,amapSecurityCode:code});
  f.actions({AMAP_KEY:' '}); assert.deepEqual(f.read(),empty);
  f.actions({AMAP_SECURITY_CODE:code}); assert.deepEqual(f.read(),empty);
});
test('invalid credentials fail without echo or stale output', t=>{
  const f=fixture(t);
  f.actions({AMAP_KEY:key});
  f.actions({AMAP_KEY:key+'";alert(1)'},false);
  assert.ok(!existsSync(f.local));
  f.actions({AMAP_KEY:key,AMAP_SECURITY_CODE:code+'\nINVALID'},false);
  assert.ok(!existsSync(f.local));
});
test('injecting the key only changes the ignored client file', t=>{
  const f=fixture(t);
  const files=['ui/map-config.example.js','ui/index.html','ui/build-info.json',
    'docs/index.html','docs/manual.html','docs/web/download.js','docs/web/manual.js','docs/web/site.js'];
  for(const file of files.slice(1)) f.copy(file);
  f.actions({AMAP_KEY:key,AMAP_SECURITY_CODE:code});
  assert.deepEqual(f.read(),{...policy,amapKey:key,amapSecurityCode:code});
  for(const file of files){
    const data=readFileSync(path.join(f.dir,file));
    assert.ok(data.equals(readFileSync(path.join(root,file))));
    assert.ok(!data.includes(key) && !data.includes(code));
    if(file.startsWith('docs/'))assert.ok(!data.includes('map-config.local.js'));
  }
});

test('optional reverse geocoder uses its own service key',t=>{
  const f=fixture(t);
  f.actions({AMAP_KEY:key,AMAP_WEB_SERVICE_KEY:key});
  assert.deepEqual(f.read(),{...empty,amapKey:key});
  f.actions({AMAP_KEY:key,AMAP_SECURITY_CODE:code,AMAP_WEB_SERVICE_KEY:' '+key+' '});
  assert.deepEqual(f.read(),{...policy,amapKey:key,amapSecurityCode:code});
  f.actions({AMAP_KEY:key,AMAP_WEB_SERVICE_KEY:code});
  assert.equal(f.read().amapServiceKey,code);
});

for(const provider of ['amap','tianditu','both']){
  for(const satellite of ['none','amap','tianditu','both']){
    test(provider+' / '+satellite+' isolates credentials',t=>{
      const f=fixture(t);
      writeFileSync(path.join(f.dir,'map-build.json'),JSON.stringify({provider,satellite}));
      f.actions({AMAP_KEY:key,AMAP_JS_KEY:'js-only',AMAP_SECURITY_CODE:'js-code',TIANDITU_KEY:code,TIANDITU_SERVICE_KEY:'tdt-geo'});
      const obj=f.read();
      assert.equal(obj.provider,provider);
      assert.equal(obj.tdtServiceKey,provider==='amap'?undefined:'tdt-geo');
      assert.equal(obj.satellite,satellite);
      assert.equal(JSON.stringify(obj).includes(key),provider!=='tianditu');
      assert.equal(JSON.stringify(obj).includes(code),provider!=='amap');
      assert.equal(JSON.stringify(obj).includes('js-only'),provider!=='tianditu'&&['both','amap'].includes(satellite));
      if(provider==='tianditu')assert.ok(!Object.keys(obj).some(k=>k.startsWith('amap')));
    });
  }
}
test('no missing token fallback or stale config',t=>{
  const f=fixture(t);
  f.actions({AMAP_KEY:key});
  writeFileSync(path.join(f.dir,'map-build.json'),JSON.stringify({provider:'tianditu',satellite:'both'}));
  f.actions({AMAP_KEY:key,TIANDITU_KEY:''},false);
  assert.ok(!existsSync(f.local));
  f.actions({AMAP_KEY:'invalid?code',TIANDITU_KEY:code});
  assert.equal(f.read().tdtKey,code);
});

test('dedicated JS key preserves the primary Web Service key over stale aliases',t=>{
  const f=fixture(t);
  writeFileSync(path.join(f.dir,'map-build.json'),JSON.stringify({provider:'amap',satellite:'amap'}));
  f.actions({AMAP_KEY:key,AMAP_JS_KEY:'js-only',AMAP_WEB_SERVICE_KEY:'js-only',AMAP_SECURITY_CODE:code});
  assert.equal(f.read().amapServiceKey,key);
  assert.equal(f.read().amapKey,'js-only');
});
