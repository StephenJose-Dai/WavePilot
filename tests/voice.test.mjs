import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const dsp=vm.runInNewContext(readFileSync(new URL('../ui/voice.js',import.meta.url),'utf8')+';voiceDsp');
const rms=x=>Math.sqrt(x.reduce((a,v)=>a+v*v,0)/x.length);
const tone=(f,rate,n=rate)=>Float32Array.from({length:n},(_,i)=>.5*Math.sin(2*Math.PI*f*i/rate));
// A vowel: pulses through two resonances.
function vowel(f0,n=16000){
  const out=new Float32Array(n),s=[[0,0],[0,0]];let phase=0;
  for(let i=0;i<n;i++){
    phase+=f0/8000;let x=0;if(phase>=1){phase--;x=1;}
    [[600,80],[1500,100]].forEach(([f,b],k)=>{
      const r=Math.exp(-Math.PI*b/8000),y=x*.12+2*r*Math.cos(2*Math.PI*f/8000)*s[k][0]-r*r*s[k][1];
      s[k][1]=s[k][0];s[k][0]=y;out[i]+=y;
    });
  }
  return out;
}
function pitch(x){
  let best=0,lag=0;const at=x.length>>1,score=[];
  for(let k=18;k<170;k++){
    let c=0,a=0,b=0;
    for(let i=0;i<1600;i++){c+=x[at+i]*x[at+i+k];a+=x[at+i]**2;b+=x[at+i+k]**2;}
    score[k]=c/Math.sqrt(a*b);if(score[k]>best){best=score[k];lag=k;}
  }
  for(let k=19;k<lag*.75;k++)if(score[k]>best*.8&&score[k]>=score[k-1]&&score[k]>=score[k+1]){lag=k;break;}
  return 8000/lag;
}
function run(fx,x){
  const chain=new dsp.Chain(fx),out=[];
  for(let i=0;i+480<=x.length;i+=480){const y=chain.process(x.slice(i,i+480));assert.equal(y.length,480);out.push(...y);}
  assert.ok(out.every(v=>Number.isInteger(v)&&Math.abs(v)<=32767));
  return out.map(v=>v/32768);
}
test('microphone resampling keeps speech and removes what would fold back',()=>{
  for(const rate of [16000,44100,48000,96000]){
    const once=new dsp.Decimator(rate).push(tone(1000,rate));
    assert.ok(Math.abs(once.length-8000)<30);
    assert.ok(Math.abs(rms(once.slice(200))-.3536)<.004);
    assert.ok(rms(new dsp.Decimator(rate).push(tone(3000,rate)).slice(200))>.33);
    for(const f of [4700,6500])assert.ok(rms(new dsp.Decimator(rate).push(tone(f,rate)).slice(200))<.002,rate+' '+f);
    // Same result in callback-sized pieces.
    const d=new dsp.Decimator(rate),x=tone(1000,rate),parts=[];
    for(let i=0;i<x.length;i+=1024)parts.push(...d.push(x.slice(i,i+1024)));
    assert.deepEqual(parts.map(v=>v.toFixed(5)),Array.from(once,v=>v.toFixed(5)));
  }
});
test('loud speech is turned down without bending the wave',()=>{
  const chain=new dsp.Chain(null),x=tone(500,8000);let last;
  for(let i=0;i<8000-480;i+=480)last=chain.process(x.slice(i,i+480),3);
  const y=last.map(v=>v/32768);
  const part=f=>{let s=0,c=0;y.forEach((v,i)=>{s+=v*Math.sin(2*Math.PI*f*i/8000);c+=v*Math.cos(2*Math.PI*f*i/8000);});return Math.hypot(s,c);};
  assert.ok(Math.max(...y)<=.96&&Math.max(...y)>.9);
  assert.ok(part(1500)<part(500)*.005);
  assert.equal(new dsp.Chain(null).process([.25,-.25]).join(),'8192,-8192');
});
test('voice effects move pitch as named and keep the level usable',()=>{
  const near=(a,b,t=.06)=>assert.ok(Math.abs(a/b-1)<t,a+' '+b);
  const go=(name,f0,semi=0)=>{dsp.forget();return pitch(run(dsp.effect(name,semi),vowel(f0)));};
  near(pitch(run(null,vowel(120))),120);
  // The same voice from a man, a woman and a child.
  for(const from of [105,130,215,280])for(const [name,p] of Object.entries(dsp.presets)){
    if(!p||p.rough||p.shake)continue;
    near(go(name,from),p.f0,.08);
  }
  near(go('yujie',120,3),196*2**(3/12));
  near(go('custom',120,5),160);
  // The melody of speech is kept, a robot has none.
  dsp.forget();const chain=new dsp.Chain(dsp.effect('robot'));for(const f of [110,150])near(pitch([...Array(20)].flatMap((_,i)=>chain.process(vowel(f,9600).slice(i*480,i*480+480)))),115);
  assert.equal(dsp.known('female'),'girl');assert.equal(dsp.known('deep'),'uncle');assert.equal(dsp.known('x'),'off');
  assert.equal(dsp.effect('off'),null);assert.equal(dsp.effect('unknown'),null);
  for(const name of Object.keys(dsp.presets)){
    const loud=rms(run(dsp.effect(name),vowel(130)).slice(2000))/rms(run(null,vowel(130)).slice(2000));
    assert.ok(loud>.6&&loud<1.5,name+' '+loud);
    assert.ok(rms(run(dsp.effect(name),new Float32Array(4800)))<1e-4,'silence stays silent');
  }
});
