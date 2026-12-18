import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../ui/rx-worklet.js',import.meta.url),'utf8');
function receiver(sampleRate=48000){
  let node;
  vm.runInNewContext(source,{
    sampleRate,
    AudioWorkletProcessor:class{port={}},
    registerProcessor(name,Processor){assert.equal(name,'wp-dmr-rx');node=new Processor();}
  });
  const send=data=>node.port.onmessage({data});
  const push=v=>send(new Float32Array(480).fill(v));
  const play=n=>{
    const out=new Float32Array(n);
    assert.ok(node.process([],[[out]]));
    return out;
  };
  return {node,send,push,play};
}
test('DMR speech buffers jitter, plays short tails and resets without leaking audio',()=>{
  const {node,send,push,play}=receiver();
  push(0.5);push(0.5);
  assert.ok(play(128).every(v=>v===0));
  push(0.5);
  assert.ok(play(8000).every(v=>v===0.5));
  play(1000);
  assert.ok(node.target>1440);
  send('reset');push(-0.5);send('end');
  assert.ok(play(128).every(v=>v===-0.5));
  send('reset');
  assert.ok(play(128).every(v=>v===0));
});
test('queued speech beyond 450ms is retained and the live queue is bounded',()=>{
  const {node,push,play}=receiver(44100);
  for(let i=0;i<12;i++)push(0.25);
  assert.equal(node.count,5760);
  assert.ok(play(23000).every(v=>v===0.25));
  for(let i=0;i<240;i++)push(0.25);
  assert.ok(node.count<=12000);
  assert.ok(play(1000).every(Number.isFinite));
});
