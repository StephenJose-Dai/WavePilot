import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const ui=new URL('../ui/',import.meta.url);
const read=file=>fs.readFileSync(new URL(file,ui),'utf8');

test('every indexed country is packaged once, with valid points and names',()=>{
  const countries=new Set();
  let current,count=0;
  const ctx=vm.createContext({worldPlaces:{install(id,block){
    assert.equal(id,current);
    for(const [code,regions] of Object.entries(block)){
      assert.equal(ids[code],id);
      assert(!countries.has(code));
      countries.add(code);
      for(const [,records] of Object.values(regions)){
        for(const line of records.split(';')){
          const [lon,lat,label,keys,kind,...extra]=line.split('|');
          assert(label&&keys&&!extra.length);
          assert(Math.abs(+lon)<=180&&Math.abs(+lat)<=90);
          assert(['0','1'].includes(kind));
          count++;
        }
      }
    }
  }}});
  const ids=vm.runInContext(read('place-names.js')+'\ngazetteerBlocks',ctx);
  for(current of new Set(Object.values(ids)))vm.runInContext(read('gazetteer/'+current+'.js'),ctx);
  assert.equal(countries.size,Object.keys(ids).length);
  assert(countries.size>=240&&count>=230000);
  console.log(countries.size,'country and territory codes,',count,'place records');
});
