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
    registerProcessor(name,Processor){if(name==='wp-dmr-rx')node=new Processor();else assert.equal(name,'wp-mic');}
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
  push(0.5);push(0.5);
  assert.ok(play(11000).every(v=>v===0.5));
  play(1000);
  assert.ok(node.target>1920);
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

for(const hz of [44100,48000]){
  test('repeated 200 ms UI stalls with burst delivery at '+hz+' Hz',()=>{
    const {node,push,play}=receiver(hz);
    const blocks=seconds=>{
      let remaining=Math.round(seconds*hz);
      while(remaining>0){
        const n=Math.min(128,remaining);
        assert.ok(play(n).every(v=>v>0.45));
        remaining-=n;
      }
    };
    for(let i=0;i<4;i++)push(0.5);
    for(let i=0;i<20;i++){
      blocks(.2);
      for(let j=0;j<3;j++)push(0.5);
      blocks(.04);push(0.5);
    }
    assert.equal(node.target,1920);
    play(hz/2);
    assert.ok(node.recovering);
    push(0.5);push(0.5);
    assert.ok(play(512).at(-1)>0.45);
  });
}

test('suspended device keeps ordered PCM, resumes once and bridges a short compatibility underrun',async()=>{
  const dmr=readFileSync(new URL('../ui/dmr.js',import.meta.url),'utf8');
  const code=dmr.slice(dmr.indexOf('let rxNode='),dmr.indexOf('function endCapture'));
  const starts=[];
  let wake,attempts=0;
  const speaker={
    state:'suspended',currentTime:0,
    resume(){attempts++;return new Promise(done=>{wake=()=>{speaker.state='running';done();};});},
    createBuffer(){return {getChannelData:()=>new Float32Array(480)};},
    createBufferSource(){return {connect(){},start(t){starts.push(t);},stop(){}};}
  };
  const voiceDsp=vm.runInNewContext(readFileSync(new URL('../ui/voice.js',import.meta.url),'utf8')+';voiceDsp');
  const ctx={voiceDsp,speaker,cursor:0,rxMeter:0,rxTime:0,performance,measureLevel:()=>0,paintDmr(){},wakeWave(){},
    connected:true,dmrReady:true,capture:null,$:()=>({checked:true,value:'100'})};
  vm.runInNewContext(code,ctx);
  const packet={samples:Array(480).fill(12000)};
  ctx.playDmr(packet);ctx.playDmr(packet);ctx.playDmr(packet);
  assert.equal(attempts,1);assert.equal(starts.length,0);
  wake();await Promise.resolve();
  assert.deepEqual(starts,[.24,.30,.36]);
  speaker.currentTime=.435;
  ctx.playDmr(packet);
  assert.ok(starts[3]>.435&&starts[3]<.47);
  speaker.currentTime=.54;
  ctx.playDmr(packet);
  assert.ok(starts[4]>.71&&starts[4]<.73);
  ctx.resetPlayback();assert.equal(ctx.cursor,0);
});

test('playback adds no mirror tone above the voice band',()=>{
  const {node,send,play}=receiver(48000);
  for(let b=0;b<6;b++)send(Float32Array.from({length:480},(_,i)=>.5*Math.sin(2*Math.PI*2500*(b*480+i)/8000)));
  const out=play(10000).slice(400);
  const part=f=>{let s=0,c=0;out.forEach((v,i)=>{s+=v*Math.sin(2*Math.PI*f*i/48000);c+=v*Math.cos(2*Math.PI*f*i/48000);});return Math.hypot(s,c)*2/out.length;};
  assert.ok(part(2500)>.45);assert.ok(part(5500)<.01,String(part(5500)));
});
