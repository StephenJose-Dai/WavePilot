import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../ui/'+name,import.meta.url),'utf8');
const dsp=vm.runInNewContext(read('voice.js')+';voiceDsp');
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
  const go=(name,f0,semi=0)=>{dsp.forget();return pitch(run(dsp.effect(name,{pitch:semi}),vowel(f0)));};
  near(pitch(run(null,vowel(120))),120);
  // The same voice from a man, a woman and a child.
  for(const from of [105,130,215,280])for(const [name,p] of Object.entries(dsp.presets)){
    if(!p||p.rough||p.shake||p.sway)continue;
    near(go(name,from),p.f0,.08);
  }
  near(go('yujie',120,3),200*2**(3/12));
  near(go('custom',120,5),160);
  // The melody of speech is kept, a robot has none.
  dsp.forget();const chain=new dsp.Chain(dsp.effect('robot'));for(const f of [110,150])near(pitch([...Array(20)].flatMap((_,i)=>chain.process(vowel(f,9600).slice(i*480,i*480+480)))),105);
  // Real recordings begin with room noise, a click or a breath. A wrong first
  // impression once made every voice come out at 70 Hz.
  let seed=7;const noise=a=>{seed=seed*48271%2147483647;return a*(seed/1073741823.5-1);};
  for(const start of [i=>noise(.01),i=>.05*Math.sin(2*Math.PI*380*i/8000)+noise(.004),i=>.02*Math.sin(2*Math.PI*150*i/8000)])
    for(const [name,want] of [['yujie',200],['loli',300],['uncle',94]]){
      dsp.forget();
      const speech=vowel(115,24000),x=Float32Array.from({length:30000},(_,i)=>i<6000?start(i):speech[i-6000]+start(i));
      near(pitch(run(dsp.effect(name),x)),want,.12);
    }
  // Creak at the end of a phrase does not drop out of the voice.
  dsp.forget();run(dsp.effect('yujie'),vowel(120,16000));
  assert.ok(pitch(run(dsp.effect('yujie'),vowel(78,4800)))>115);
  // Women's voices are clearly apart from men's and from each other.
  assert.ok(['girl','yujie','shaofu','yuma','queen','youngyu','siren','greentea','madam','dama','granny','loli'].every(n=>dsp.presets[n].f0>=170&&dsp.presets[n].tract>=1.08&&dsp.presets[n].sex>0));
  assert.ok(['teen','youth','uncle','younguncle','emperor','noble','puppy','grandpa'].every(n=>dsp.presets[n].f0<=155&&dsp.presets[n].tract<1.05&&dsp.presets[n].sex===-1));
  // The resonances move as well: the same vowel has its first two peaks higher
  // for a woman and lower for a man, whoever speaks.
  // One endless vowel has no colour of its own for the model, so without it.
  const plain=vm.runInNewContext(read('voice.js')+';voiceDsp');
  const runWith=(d,fx,x)=>{const c=new d.Chain(fx),o=[];for(let i=0;i+480<=x.length;i+=480)o.push(...c.process(x.slice(i,i+480)));return o.map(v=>v/32768);};
  const centre=x=>{let a=0,b=0;for(let f=300;f<=2500;f+=50)for(let k=0;k<20;k++){let c=0,d=0;for(let i=0;i<240;i++){const v=x[6000+k*200+i]*(.5-.5*Math.cos(2*Math.PI*i/240));c+=v*Math.cos(2*Math.PI*f*i/8000);d+=v*Math.sin(2*Math.PI*f*i/8000);}a+=f*(c*c+d*d);b+=c*c+d*d;}return a/b;};
  for(const f0 of [115,210]){
    const at=name=>{plain.forget();return centre(runWith(plain,plain.effect(name),vowel(f0)));};
    assert.ok(at('girl')>at('youth')*1.08,'resonance '+at('girl')+' '+at('youth'));
  }
  // Every voice of the menu has its own colour.
  const named=Object.entries(dsp.presets).filter(([,p])=>p&&p.colour);
  assert.equal(named.length,23);for(const [name,p] of named)assert.equal(p.colour,name);
  // Grown women: the first resonance rises by a sixth, not by half as for a child.
  for(const name of ['yujie','shaofu','yuma'])assert.ok(dsp.presets[name].tract<=1.16);
  // A loud start after a quiet room must not burst out: the limiter would then
  // turn down what follows. It once reached fifty times the normal level.
  for(const [name,p] of Object.entries(dsp.presets)){
    if(!p)continue;
    dsp.forget();const talk=vowel(120,16000),x=Float32Array.from({length:22000},(_,i)=>i<6000?noise(.002):talk[i-6000]);
    const c=new dsp.Changer(dsp.effect(name));let top=0,steady=0;for(let i=0;i+480<=x.length;i+=480)for(const v of c.process(x.slice(i,i+480))){if(i<12000)top=Math.max(top,Math.abs(v));else steady=Math.max(steady,Math.abs(v));}
    assert.ok(top<(p.colour==null?8:3.7)*steady,name+' '+top+' '+steady);
  }
  // Steady room noise stays quiet and never turns into a note.
  for(const name of ['yujie','uncle','robot']){
    dsp.forget();const hiss=Float32Array.from({length:16000},()=>noise(.02)),y=run(dsp.effect(name),hiss).slice(8000);
    assert.ok(rms(y)<rms(hiss)*1.05,name);
    let best=0;for(let k=25;k<110;k++){let c=0,a=0,b=0;for(let i=0;i<4000;i++){c+=y[i]*y[i+k];a+=y[i]**2;b+=y[i+k]**2;}best=Math.max(best,c/Math.sqrt(a*b));}
    assert.ok(best<.35,name+' '+best);
  }
  // The usual pitch can be handed to the next start.
  dsp.forget(8000/210);near(8000/dsp.usual,210,.03);dsp.forget();run(dsp.effect('yujie'),vowel(120,24000));{const kept=dsp.tone;assert.equal(kept.length,32);dsp.forget(66,kept);assert.deepEqual(Array.from(dsp.tone),Array.from(kept));dsp.forget(66,['x']);assert.equal(dsp.tone,null);}
  dsp.forget(NaN);assert.ok(dsp.usual>40&&dsp.usual<70);
  assert.equal(dsp.known('female'),'girl');assert.equal(dsp.known('deep'),'uncle');assert.equal(dsp.known('x'),'off');
  assert.equal(dsp.effect('off'),null);assert.equal(dsp.effect('unknown'),null);
  for(const name of Object.keys(dsp.presets)){
    const loud=rms(run(dsp.effect(name),vowel(130)).slice(2000))/rms(run(null,vowel(130)).slice(2000));
    assert.ok(loud>.6&&loud<1.5,name+' '+loud);
    assert.ok(rms(run(dsp.effect(name),new Float32Array(4800)))<1e-4,'silence stays silent');
  }
});

test('adjustments made by ear reach the voice',()=>{
  const base=dsp.effect('yujie'),fx=dsp.effect('yujie',{melody:50,bright:4,body:-3,air:200});
  assert.equal(fx.range,base.range*1.5);assert.equal(fx.edge,(base.edge||0)+4);assert.equal(fx.body,(base.body||0)-3);assert.equal(fx.breath,1);
  assert.deepEqual(dsp.effect('yujie',{pitch:0,air:0}),base);
  for(const name of Object.keys(dsp.presets))for(const end of [-1,1]){
    dsp.forget();
    const out=run(dsp.effect(name,{pitch:12*end,tone:end<0?-30:40,melody:end<0?-60:100,bright:12*end,body:12*end,air:end<0?-60:100}),vowel(120));
    assert.ok(out.every(v=>Number.isFinite(v)&&Math.abs(v)<=1),name+end);
  }
});

test('the voice stands still while speaking and voices stay apart',()=>{
  const keys=Object.keys(dsp.presets).filter(k=>dsp.presets[k]?.colour);
  assert.equal(new Set(keys.map(k=>[dsp.presets[k].f0,dsp.presets[k].tract].join())).size,keys.length);
  // The same vowel in a steady noise: the spectrum of the result must not wander.
  dsp.forget();let q=1;const hiss=()=>{q=q*48271%2147483647;return (q/1073741823.5-1)*.01;};
  const c=new dsp.Changer(dsp.effect('yujie')),x=vowel(120,40000).map(v=>v+hiss());
  for(let i=0;i<24000;i+=480)c.process(x.slice(i,i+480));
  const before=Array.from(c.shape);
  for(let i=24000;i<33600;i+=480)c.process(x.slice(i,i+480));
  assert.ok(Math.max(...before.map((v,k)=>k>8?Math.abs(v-c.shape[k]):0))*4.343<1.5,'correction moved');
});

test('creaky vowels do not let the operator through',()=>{
  // 0.5 s of a normal vowel that sinks, then uneven pulses around 60 Hz, as at the end of a sentence.
  dsp.forget();let q=5,phase=0,s1=0,s2=0;const rnd=()=>{q=q*48271%2147483647;return q/1073741823.5-1;};
  const x=Float32Array.from({length:16000},(_,i)=>{
    const t=i%8000,f=t<4500?125-t/110:60*(1+.35*rnd());phase+=f/8000;let e=0;if(phase>=1){phase-=1;e=1;}
    const v=e+1.55*s1-.72*s2;s2=s1;s1=v;return v*.12;});
  const c=new dsp.Changer(dsp.effect('yujie')),y=[];let raw=0;
  const keep=c.consonant;c.consonant=function(at,...a){if(!a[3]&&(at-4096>10500&&at-4096<12300||at-4096>12700&&at-4096<15600))raw++;return keep.call(this,at,...a);};
  for(let i=0;i+480<=x.length;i+=480)y.push(...c.process(x.slice(i,i+480)));
  assert.ok(raw<12,'passed as it is: '+raw+' of 117');assert.ok(y.every(Number.isFinite));
});

test('a low voice is not taken an octave too high',()=>{
  // 83 Hz with a strong second partial, as in the vowel i of a deep voice.
  dsp.forget(8000/95);
  const x=Float32Array.from({length:16000},(_,i)=>{const t=2*Math.PI*83*i/8000;return .05*Math.sin(t)+.3*Math.sin(2*t)+.04*Math.sin(3*t)+.05*Math.sin(4*t);});
  const c=new dsp.Changer(dsp.effect('yujie'));for(let i=0;i<8000;i+=480)c.process(x.slice(i,i+480));
  const seen=[];const old=c.detect;c.detect=function(m){const d=old.call(this,m);if(d.period)seen.push(8000/d.period);return d;};
  for(let i=8160;i+480<16000;i+=480)c.process(x.slice(i,i+480));
  seen.sort((a,b)=>a-b);assert.ok(seen.length>60&&seen[seen.length>>1]<100,'heard '+seen[seen.length>>1]);
});
