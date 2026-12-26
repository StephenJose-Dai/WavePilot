'use strict';
// Sample rate conversion, level control and voice effects for the microphone.
const voiceDsp=(()=>{
  const gcd=(a,b)=>b?gcd(b,a%b):a;
  // Windowed-sinc low-pass. Averaging alone folds sibilants back into the voice band.
  class Decimator{
    constructor(rate){
      rate=Math.round(rate);
      const g=gcd(rate,8000);
      this.up=8000/g;this.down=rate/g;this.phase=0;
      const ratio=rate/8000,half=Math.ceil(12*Math.max(1,ratio)),cut=3650/rate*2;
      this.taps=2*half;this.kernels=[];
      for(let p=0;p<this.up;p++){
        const k=new Float32Array(this.taps);let sum=0;
        for(let i=0;i<this.taps;i++){
          const x=i-half+1-p/this.up,w=Math.abs(x)<half?.42+.5*Math.cos(Math.PI*x/half)+.08*Math.cos(2*Math.PI*x/half):0;
          sum+=k[i]=(x?Math.sin(Math.PI*cut*x)/(Math.PI*x):cut)*w;
        }
        for(let i=0;i<this.taps;i++)k[i]/=sum;
        this.kernels.push(k);
      }
      this.buf=new Float32Array(this.taps);
    }
    // position = index of the first tap, phase counts in 1/up of an input sample
    push(input){
      const all=new Float32Array(this.buf.length+input.length);
      all.set(this.buf);all.set(input,this.buf.length);
      const out=[];let at=0;
      while(at+this.taps<=all.length){
        const k=this.kernels[this.phase];let v=0;
        for(let i=0;i<this.taps;i++)v+=all[at+i]*k[i];
        out.push(v);
        this.phase+=this.down;at+=Math.floor(this.phase/this.up);this.phase%=this.up;
      }
      this.buf=all.slice(at);
      return out;
    }
  }
  // Lowers a loud passage as a whole. Bending single peaks is what sounds harsh.
  class Limiter{
    constructor(ceiling=.95){this.ceiling=ceiling;this.gain=1;}
    process(x){
      let peak=0;
      for(const v of x)peak=Math.max(peak,Math.abs(v));
      const need=peak>this.ceiling?this.ceiling/peak:1;
      const goal=Math.min(need,this.gain+x.length/8000/.4);
      const from=this.gain,ramp=Math.min(x.length,40);
      for(let i=0;i<x.length;i++){
        const g=i<ramp?from+(goal-from)*(i+1)/ramp:goal;
        x[i]=Math.max(-1,Math.min(1,x[i]*g));
      }
      this.gain=goal;
      return x;
    }
  }
  // The speaker is taken apart into pitch, resonance and breath, each is brought to
  // the chosen voice, and speech is built anew from the result. Nothing is cut and
  // pasted, so there is no echo or twang for the radio's vocoder to trip over.
  //
  // f0      pitch to reach, Hz            tract  size of the voice, man 1, woman 1.17
  // range   melody, 1 as spoken           sex    -1 man .. 1 woman: colour of the voice
  // edge    dB between 2 and 3.4 kHz      body   dB below 500 Hz
  // nasal   dB around 1.1 kHz             rough  uneven pulses
  // breath  0..1 air in the upper voice
  // shake   tremor of old age             tail   semitones where a syllable fades
  // grown   how much smaller than a man's: 1.15 for a mature woman, 1.2 for a young one
  // melody  semitones between low and high notes, whatever the speaker does
  // sway    slow drift, semitones         sharp  clearer or duller vowels
  // voice names the entry of the voice model. Women's voices are those of grown
  // women: a higher pitch with a man's resonances shrunk at will is a child.
  const presets={
    off:null,
    loli:{label:'萝莉音',colour:'loli',f0:300,tract:1.2,sex:1,edge:1,tail:2,melody:10},
    girl:{label:'少女音',colour:'girl',f0:240,tract:1.16,sex:1,edge:1,tail:1,melody:8.5},
    youngyu:{label:'少御音',colour:'youngyu',f0:218,tract:1.14,sex:1,melody:7.5,grown:1.17},
    yujie:{label:'御姐音',colour:'yujie',f0:200,tract:1.12,sex:1,tail:-2,melody:7,grown:1.15},
    shaofu:{label:'少妇音',colour:'shaofu',f0:198,tract:1.12,sex:1,breath:0.2,edge:-1,body:2,tail:1.5,melody:7.5,grown:1.15},
    yuma:{label:'御妈音',colour:'yuma',f0:180,tract:1.1,sex:1,body:4,edge:-1,melody:6.5,grown:1.14},
    dama:{label:'大妈音',colour:'dama',f0:212,tract:1.1,sex:1,edge:2,body:-3,nasal:4,rough:0.08,melody:10,grown:1.15},
    granny:{label:'老年音（女）',colour:'granny',f0:174,tract:1.08,sex:1,nasal:3,rough:.35,shake:.07,breath:.5,edge:-2,melody:8,grown:1.12},
    queen:{label:'女王音',colour:'queen',f0:192,tract:1.14,sex:1,edge:2,body:2,tail:-4,sharp:1.15,melody:5.5,grown:1.15},
    siren:{label:'妖孽音',colour:'siren',f0:238,tract:1.15,sex:1,sway:1.8,breath:0.25,tail:3,melody:11},
    madam:{label:'老鸨音',colour:'madam',f0:246,tract:1.12,sex:1,edge:2,body:-4,nasal:4,tail:4,rough:0.05,melody:12},
    greentea:{label:'绿茶音',colour:'greentea',f0:268,tract:1.16,sex:1,breath:0.25,edge:-1,tail:4,nasal:-3,melody:9.5},
    neutral:{label:'中性嗓',colour:'neutral',f0:160,tract:1.08,range:.9,sex:0},
    smoky:{label:'烟嗓',colour:'smoky',f0:166,tract:1.1,range:.75,sex:1,rough:.45,breath:.8,edge:-2,body:3,grown:1.12},
    boy:{label:'正太音',colour:'boy',f0:236,tract:1.2,range:.95,sex:-.5,body:1,nasal:3},
    teen:{label:'少年音',colour:'teen',f0:154,tract:1.04,range:1.1,sex:-1,edge:3},
    youth:{label:'青年音',colour:'youth',f0:122,tract:.99,range:1,sex:-1,edge:1},
    uncle:{label:'大叔音',colour:'uncle',f0:94,tract:.92,range:.9,sex:-1,body:3,edge:-2,rough:.3,tail:-2},
    younguncle:{label:'青叔音',colour:'younguncle',f0:107,tract:.95,range:.8,sex:-1,body:2,nasal:-2},
    emperor:{label:'帝王音',colour:'emperor',f0:82,tract:.88,range:.5,sex:-1,body:3,edge:3,tail:-4,sharp:1.15},
    noble:{label:'公子音',colour:'noble',f0:130,tract:1,range:.75,sex:-1,edge:-3,breath:.4,nasal:-3},
    puppy:{label:'奶狗音',colour:'puppy',f0:136,tract:1.02,range:1.2,sex:-1,breath:.45,edge:-3,body:3,tail:4,nasal:3},
    grandpa:{label:'老年音（男）',colour:'grandpa',f0:114,tract:.94,range:1,sex:-1,nasal:4,rough:.45,shake:.09,breath:.5,edge:-4},
    hacker:{label:'黑客蒙面',f0:80,tract:.84,range:0,sex:-1,edge:5,metal:7},
    robot:{label:'机器人',f0:105,tract:1,range:0,sex:-1,hold:2,metal:10,edge:5,sharp:1.15}
  };
  const renamed={female:'girl',male:'youth',child:'boy',deep:'uncle'}; // first release
  const known=name=>renamed[name]||(name==='custom'||name in presets?name:'off');
  // Fine adjustment on top, or alone for a voice of one's own.
  // melody, air in percent, bright, body in dB.
  function effect(name,{pitch=0,tone=0,melody=0,bright=0,body=0,air=0}={}){
    name=known(name);
    const own=2**(pitch/12),size=1+tone/100;
    if(name==='custom')return pitch||tone?{shift:own,size,range:1}:null;
    const p=presets[name];
    if(!p)return null;
    const fx={...p,shift:own,size},wide=1+melody/100;
    if(p.melody)fx.melody=p.melody*wide;else fx.range=(p.range??1)*wide;
    if(bright)fx.edge=(p.edge||0)+bright;
    if(body)fx.body=(p.body||0)+body;
    if(air)fx.breath=Math.max(0,Math.min(1,(p.breath||0)+air/100));
    return fx;
  }
  // ---- Fourier transform of 512 points, in place
  const N=512,HALF=256,HOP=80;
  const cosT=Float64Array.from({length:HALF},(_,i)=>Math.cos(2*Math.PI*i/N)),sinT=Float64Array.from({length:HALF},(_,i)=>Math.sin(2*Math.PI*i/N));
  const swap=Uint16Array.from({length:N},(_,i)=>{let r=0;for(let b=0;b<9;b++)r|=(i>>b&1)<<(8-b);return r;});
  function fft(re,im){ // forward, exp(-j)
    for(let i=0;i<N;i++){const j=swap[i];if(j>i){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t;}}
    for(let len=2;len<=N;len<<=1){
      const h=len>>1,step=N/len;
      for(let k=0;k<h;k++){
        const c=cosT[k*step],s=-sinT[k*step];
        for(let i=k;i<N;i+=len){
          const j=i+h,x=re[j]*c-im[j]*s,y=re[j]*s+im[j]*c;
          re[j]=re[i]-x;im[j]=im[i]-y;re[i]+=x;im[i]+=y;
        }
      }
    }
  }
  const MIN=20,MAX=116; // pulse distance, 400 to 69 Hz
  const READY=600;      // samples from a sound to its result
  const bandOf=k=>k*8000/N;
  // Average colour of men's and women's speech every 250 Hz, dB around the mean.
  const man=[31,28,20,8,2,-1,-2,-5,-5,-6,-6,-6,-8,-9,-11,-20,-31],
    woman=[20,21,20,11,4,1,-1,-1,-3,-5,-7,-8,-8,-10,-14,-20,-26];
  // What is usual for this operator, kept between transmissions. The pitch is a
  // median: single mistakes of the detector, even many at the start, do not move
  // it for long, and it can always recover.
  class Speaker{
    // Without earlier experience, a weak guess between a man and a woman.
    constructor(usual){
      this.bins=new Float32Array(64);this.sum=0;this.usual=0;this.spread=6;
      this.colour=new Float32Array(17);this.seen=0;this.tone=null;this.count=0;
      if(usual>=MIN&&usual<=MAX)this.add(usual,60);else this.add(54,6);
    }
    add(period,weight){
      const keep=1-.003*Math.min(1,weight);
      for(let i=0;i<64;i++)this.bins[i]*=keep;
      const at=Math.max(0,Math.min(63,Math.round(Math.log2(period/MIN)*24)));
      this.bins[at]+=weight;this.sum=this.sum*keep+weight;
      const at50=this.part(.5);
      // Semitones between the usual low and high of this person's speech.
      if(this.sum>60)this.spread=(this.part(.9)-this.part(.1))/2;
      return this.usual=MIN*2**(at50/24);
    }
    part(share){
      let left=this.sum*share,i=0;
      while(i<63&&left>this.bins[i])left-=this.bins[i++];
      return i-.5+left/(this.bins[i]||1);
    }
    // Microphone and mouth together: the average spectrum of the vowels.
    guess(b){
      const usual=colour.man.map(v=>v/4.3429),up=(b.reduce((x,y)=>x+y,0)-usual.reduce((x,y)=>x+y,0))/b.length;
      this.tone=Float64Array.from(usual,v=>v+up);
    }
    // The same in 32 bands. The level follows at once, the colour
    // starts from an average man and is replaced within a second of speech.
    learn(b){
      const mean=v=>v.reduce((x,y)=>x+y,0)/v.length;
      if(!this.tone)this.guess(b);
      this.count=Math.min(600,this.count+1);
      const r=1/(this.count+15),up=mean(b)-mean(this.tone),fast=Math.max(r,1/(this.count+1));
      for(let i=0;i<b.length;i++)this.tone[i]+=up*fast+(b[i]-this.tone[i]-up)*r;
    }
    paint(env){
      this.seen=Math.min(400,this.seen+1);
      let mean=0;const now=new Float32Array(17);
      for(let b=0;b<17;b++){let s=0,n=0;for(let k=Math.max(1,b*16-8);k<=Math.min(HALF-1,b*16+8);k++){s+=env[k];n++;}now[b]=s/n*4.3429;}
      for(let b=1;b<15;b++)mean+=now[b]/14;
      for(let b=0;b<17;b++)this.colour[b]+=(now[b]-mean-this.colour[b])/this.seen;
    }
  }
  let speaker=new Speaker();
  // ---- How grown men and women differ, measured on the same sentences spoken by
  // both. Plain numbers, see docs/VOICE.md. colour is the average spectrum of a
  // voice in 32 bands from 80 to 3700 Hz, dB around its mean.
  const colour={
    yujie:[23,24,24,24,24,24,22,19,17,14,10,6,4,3,1,-1,-3,-6,-9,-11,-13,-17,-19,-18,-17,-16,-17,-20,-20,-18,-16,-15],
    shaofu:[25,25,26,25,24,23,21,19,16,14,10,7,3,1,-2,-5,-9,-11,-12,-12,-14,-14,-15,-17,-16,-17,-18,-17,-15,-13,-14,-16],
    yuma:[23,24,24,24,24,24,22,19,15,11,8,6,5,3,0,-4,-7,-9,-11,-11,-12,-14,-16,-15,-16,-18,-18,-17,-15,-13,-16,-18],
    queen:[22,22,23,23,24,24,22,20,18,16,13,9,5,2,0,-3,-6,-9,-10,-10,-11,-14,-17,-18,-20,-19,-17,-15,-15,-15,-19,-23],
    youngyu:[27,28,28,28,26,24,21,18,15,11,7,4,2,1,-2,-5,-8,-10,-13,-14,-15,-14,-14,-15,-16,-17,-19,-20,-16,-13,-13,-16],
    girl:[21,21,21,22,21,21,20,18,17,15,12,9,5,2,-1,-3,-4,-6,-7,-9,-11,-14,-15,-16,-16,-16,-18,-19,-17,-15,-18,-20],
    loli:[14,15,15,15,16,17,17,16,14,12,9,7,5,3,0,-3,-5,-6,-7,-9,-10,-12,-13,-13,-13,-13,-13,-13,-11,-9,-11,-14],
    greentea:[21,21,21,22,22,22,21,20,17,13,9,5,2,0,-2,-3,-6,-8,-9,-10,-13,-16,-17,-16,-15,-15,-16,-16,-14,-12,-13,-15],
    siren:[19,19,19,19,19,18,16,15,13,11,9,6,3,1,-2,-4,-6,-7,-7,-7,-9,-13,-16,-15,-13,-13,-13,-13,-12,-10,-11,-14],
    madam:[18,19,19,19,18,17,15,12,9,7,7,7,7,6,3,1,-2,-6,-10,-12,-12,-11,-10,-13,-15,-15,-15,-13,-13,-12,-13,-13],
    dama:[14,14,14,14,14,14,14,14,14,12,10,6,4,2,0,-2,-4,-5,-5,-6,-8,-10,-11,-12,-12,-12,-12,-11,-9,-11,-14,-16],
    granny:[24,25,25,26,25,24,21,18,16,13,9,5,3,1,0,-2,-5,-10,-12,-12,-15,-17,-17,-16,-16,-15,-14,-13,-13,-16,-20,-22],
    smoky:[28,28,27,24,20,17,15,14,11,7,4,4,4,2,-1,-4,-7,-8,-7,-8,-10,-13,-15,-16,-15,-15,-16,-16,-16,-13,-13,-16],
    neutral:[23,24,24,23,22,20,17,15,13,11,9,8,5,2,0,-2,-4,-5,-7,-10,-14,-16,-15,-14,-14,-16,-21,-16,-10,-12,-19,-20],
    teen:[27,28,28,28,25,22,20,18,15,11,8,5,2,-1,-4,-6,-7,-7,-9,-12,-13,-14,-13,-12,-12,-12,-12,-17,-20,-21,-21,-21],
    youth:[24,24,24,22,20,18,15,12,9,9,8,5,1,-2,-4,-5,-6,-8,-9,-11,-13,-15,-14,-12,-12,-11,-9,-9,-11,-10,-13,-16],
    uncle:[24,25,24,23,22,20,18,15,11,6,2,0,-1,-2,-4,-5,-8,-10,-12,-13,-13,-13,-12,-9,-7,-6,-9,-11,-12,-14,-15,-16],
    younguncle:[22,23,22,21,20,19,18,15,11,8,5,3,1,-2,-5,-7,-9,-9,-9,-10,-11,-10,-9,-7,-6,-8,-12,-14,-13,-13,-15,-18],
    emperor:[35,35,32,27,23,20,17,14,10,5,2,2,0,-3,-4,-6,-10,-10,-10,-12,-13,-14,-15,-14,-11,-10,-10,-10,-12,-15,-20,-22],
    noble:[20,21,21,20,20,19,17,14,10,5,0,-1,0,-1,-5,-9,-10,-9,-9,-11,-12,-12,-11,-10,-10,-8,-6,-7,-7,-7,-9,-13],
    puppy:[22,23,23,23,23,21,20,17,13,9,5,3,0,-3,-6,-8,-9,-10,-11,-12,-14,-14,-12,-10,-9,-8,-7,-7,-10,-14,-19,-21],
    boy:[23,24,24,23,22,20,17,14,12,10,8,5,1,-3,-7,-9,-9,-10,-12,-15,-14,-12,-12,-10,-9,-8,-8,-10,-11,-13,-15,-16],
    grandpa:[23,23,22,21,20,20,19,16,13,8,4,1,-1,-2,-2,-3,-6,-9,-10,-11,-11,-12,-12,-12,-13,-12,-11,-10,-12,-14,-12,-13],
    man:[24,24,24,23,21,20,18,16,12,8,4,2,0,-2,-5,-7,-8,-9,-10,-11,-13,-13,-12,-11,-10,-10,-10,-11,-12,-13,-15,-17],
    woman:[22,22,22,22,22,20,19,17,15,12,9,6,4,2,0,-3,-5,-8,-9,-10,-12,-14,-15,-15,-15,-16,-16,-16,-14,-13,-15,-17]
  };
  // How much livelier than a man's each band of a woman's voice is.
  const lively=[1.25,1.26,1.25,1.21,1.14,1.06,1.02,1.05,1.11,1.13,1.08,1.03,1.03,1.07,1.1,1.09,1.07,1.06,1.05,1.05,1.04,1.04,1.04,1.03,1.03,1.06,1.16,1.28,1.34,1.26,1.11,0.99];
  const B=32,mel=f=>1127*Math.log(1+f/700),inv=m=>700*(Math.exp(m/1127)-1);
  const mid=Array.from({length:B},(_,i)=>inv(mel(80)+(mel(3700)-mel(80))*i/(B-1))*N/8000);
  const cover=mid.map((c,i)=>{
    const a=i?mid[i-1]:c-3,b=i<B-1?mid[i+1]:c+8,bins=[];
    for(let k=Math.max(1,Math.ceil(a));k<=Math.min(HALF-1,b);k++){const v=k<c?(k-a)/(c-a):(b-k)/(b-c);if(v>0)bins.push([k,v]);}
    if(!bins.length)bins.push([Math.max(1,Math.round(c)),1]);
    const sum=bins.reduce((x,y)=>x+y[1],0);
    return bins.map(([k,v])=>[k,v/sum]);
  });
  const toBands=env=>cover.map(c=>{let v=0;for(const [k,w] of c)v+=w*env[k];return v;});
  // Back to 257 bins, straight lines between the bands.
  const toBins=(bands,env)=>{
    let i=0;
    for(let k=0;k<=HALF;k++){
      while(i<B-2&&mid[i+1]<k)i++;
      const u=(k-mid[i])/(mid[i+1]-mid[i]);
      env[k]=k<=mid[0]?bands[0]-(mid[0]-k)*.25:k>=mid[B-1]?bands[B-1]-(k-mid[B-1])*.06:bands[i]+u*(bands[i+1]-bands[i]);
    }
    return env;
  };
  // Band i of a voice that is larger or smaller by the given factor.
  const resize=(bands,i,factor)=>{
    const c=mid[i]/factor;let k=0;
    while(k<B-2&&mid[k+1]<c)k++;
    const u=Math.max(0,Math.min(1,(c-mid[k])/(mid[k+1]-mid[k])));
    return bands[k]+u*(bands[k+1]-bands[k]);
  };
  // Every kind of sound changes in its own way between men and women. The table
  // holds the average change for some dozens of them. The kind is found from the
  // sound itself and its surroundings, the change is added to what the operator
  // says, so the words stay.
  const LOOK=4; // frames of what follows
  let table=null;
  const kinds=()=>{
    if(table||typeof voiceTable==='undefined')return table;
    const raw=atob(voiceTable.data);let at=0;
    const read=(rows,scale)=>{const c=scale.length,o=new Float32Array(rows*c);for(let i=0;i<o.length;i++)o[i]=(raw.charCodeAt(at++)<<24>>24)*scale[i%c];return o;};
    const {scale:q,kinds:n,around}=voiceTable;
    return table={n,around,axes:read(around.length*(B+2),q.axes),spots:read(n,q.spots),change:read(n,q.change),tone:read(n,q.tone)};
  };
  class Changer{
    constructor(fx){
      this.fx=fx;this.x=new Float64Array(4096);this.n=4096; // absolute index of the next input
      this.timbre=fx.colour&&colour[fx.colour]||null;
      this.kinds=this.timbre&&fx.sex>0?kinds():null;this.shift=new Float32Array(B);this.air=[1,1,1,1];
      const ready=READY+(this.kinds?LOOK*HOP:0);
      this.out=new Float64Array(2048);this.read=this.n-ready;this.next=this.read;
      this.frames=new Map();this.last=Math.floor((this.n-ready)/HOP)-3;this.done=this.last;
      this.dc=0;this.loud=0;this.floor=1e-4;this.open=1;this.noise=new Float64Array(HALF+1);this.fast=this.slow=-12;this.seed=1;this.count=0;this.makeup=1;
      this.voiced=false;this.period=64;this.re=new Float64Array(N);this.im=new Float64Array(N);this.nr=new Float64Array(N);this.ni=new Float64Array(N);
      this.prepare();
    }
    // What a frame looks like, apart from microphone and level.
    listen(j){
      const f=this.frames.get(j),b=toBands(f.env);
      if(!speaker.tone)speaker.guess(b);
      const x=f.x=b.map((v,i)=>Math.max(-9,Math.min(6,v-speaker.tone[i])));
      f.mean=x.reduce((a,v)=>a+v,0)/B;
    }
    // The average change for the kinds of sound that are nearest to frame j.
    find(j){
      const t=this.kinds,D=B,p=new Float32Array(D),here=this.frames.get(j);
      t.around.forEach((d,c)=>{
        const f=this.frames.get(j+d)?.x?this.frames.get(j+d):here,at=c*(B+2);
        const add=(v,row)=>{for(let k=0;k<D;k++)p[k]+=v*t.axes[row*D+k];};
        for(let i=0;i<B;i++)add(f.x[i]-f.mean,at+i);
        add(f.mean*.5,at+B);if(f.period)add(1.5,at+B+1);
      });
      const near=[];
      for(let n=0;n<t.n;n++){let e=0;for(let k=0;k<D;k++)e+=(p[k]-t.spots[n*D+k])**2;near.push([e,n]);}
      near.sort((a,b)=>a[0]-b[0]);near.length=6;
      let sum=0;const weights=near.map(([e])=>{const w=Math.exp((near[0][0]-e)/12);sum+=w;return w;});
      const change=new Float32Array(B),tone=[0,0,0,0];
      near.forEach(([,n],a)=>{const w=weights[a]/sum;for(let i=0;i<B;i++)change[i]+=w*t.change[n*B+i];for(let i=0;i<4;i++)tone[i]+=w*t.tone[n*4+i];});
      // Mouths move, they do not jump.
      for(let i=0;i<B;i++)this.shift[i]+=.6*(change[i]-this.shift[i]);
      this.air=this.air.map((v,i)=>v+.6*(tone[i]-v));
    }
    // The operator's own articulation, moved to the size, colour and liveliness of
    // the chosen voice. Relative to what is usual for the operator, so that
    // microphones and levels do not matter.
    recolour(j){
      const f=this.frames.get(j);
      if(!f.x)this.listen(j);
      const own=speaker.tone,x=f.x,turn=Math.max(0,this.turn),byKind=this.kinds&&turn>0;
      if(byKind)this.find(j);
      const out=x.map((_,i)=>byKind?resize(x,i,(this.fx.grown||1.2)**turn)+1.35*turn*this.shift[i]:resize(x,i,this.reach));
      let avg=0;for(const v of out)avg+=v/B;
      const level=own.reduce((a,v)=>a+v,0)/B;
      for(let i=0;i<B;i++)out[i]=this.goal[i]+level+avg+(out[i]-avg)*(byKind?1:lively[i]**this.turn*(1+.2*this.turn));
      f.new=toBins(out,new Float64Array(HALF+1));
      // Loud and soft follow the operator.
      let was=0,is=0;for(let k=2;k<=HALF;k++){was+=Math.exp(f.env[k]);is+=Math.exp(f.new[k]);}
      // Women set syllables apart more clearly than men, who let them run together.
      const now=Math.log(f.power+1e-9);this.beat=Math.max(now,(this.beat??now)-.035);
      const off=Math.log(was/is)+Math.max(-1.6,(now-this.beat+.4)*(byKind?0:.5)*this.turn*(now<this.beat-.4?1:0));
      for(let k=0;k<=HALF;k++)f.new[k]+=off;
      // A woman's vowels are pure tone up to the top, a man's are rough. The haze
      // between the harmonics is what gives him away. Real hiss, where little tone
      // is left at all, stays: it is a consonant.
      if(f.period&&byKind)f.pulse=f.pulse.map((v,i)=>v+((i?Math.min(1,this.air[i]+(i<2?.1:0)):1)-v)*turn);
      else if(f.period&&this.turn>0)f.pulse=f.pulse.map((v,i)=>{
        const u=Math.max(0,Math.min(1,(v-.03)/(i<2?.12:.18))),pure=u*u*(3-2*u)*(i<3?1:.95);
        return v+(Math.max(v,pure)-v)*this.turn;
      });
    }
    random(){this.seed=(this.seed*48271)%2147483647;return this.seed/1073741823.5-1;}
    at(i){return this.x[i&4095];}
    detect(center){
      const from=center-120,len=240,score=[];
      let best=0,lag=0,energy=0;
      for(let i=0;i<len;i++)energy+=this.at(from+i)**2;
      const power=energy/len;
      this.loud=Math.max(power,this.loud*.9993);
      if(center>=4096+120)this.floor=Math.min(power+1e-8,this.floor*1.006);
      // Background noise stays noise. Turning it into a tone is what warbles.
      if(power<1e-6||power<this.loud*.0008||power<this.floor*2){this.voiced=false;return {power,period:0,clear:0};}
      for(let k=MIN-1;k<=MAX+1;k++){
        let c=0,a=0,b=0;
        for(let i=0;i<len;i++){const p=this.at(from+i-(k>>1)),q=this.at(from+i+k-(k>>1));c+=p*q;a+=p*p;b+=q*q;}
        score[k]=c/Math.sqrt(a*b+1e-12);
        if(score[k]>best){best=score[k];lag=k;}
      }
      // The shortest lag that is nearly as good avoids dropping an octave.
      for(let k=MIN;k<lag*.75;k++)if(score[k]>best*.9&&score[k]>=score[k-1]&&score[k]>=score[k+1]){lag=k;break;}
      const clear=lag?score[lag]:0; // nothing repeats at all
      this.voiced=clear>(this.voiced?.5:.62);
      if(!this.voiced)return {power,period:0,clear};
      const a=score[lag-1]??0,b=score[lag],c=score[lag+1]??0,d=a-2*b+c;
      const period=Math.max(MIN,Math.min(MAX,lag+(d<0?Math.max(-.5,Math.min(.5,(a-c)/2/d)):0)));
      // Loud, clear sounds tell how this person speaks.
      if(clear>.7)speaker.add(period,power/(power+.02*this.loud)*power/(power+1e-4));
      return {power,period,clear};
    }
    // Isolated wrong decisions are taken back with the help of both neighbours.
    settle(j){
      const f=this.frames.get(j),near=[-2,-1,0,1,2].map(d=>this.frames.get(j+d)?.raw||0),on=near.filter(Boolean);
      f.period=f.raw;
      if(f.raw&&on.length<3&&!(near[1]&&near[3]))f.period=0;
      if(!f.raw&&near[1]&&near[3])f.period=Math.sqrt(near[1]*near[3]);
      if(f.period&&on.length>2){const m=on.sort((a,b)=>a-b)[on.length>>1];if(Math.abs(Math.log(f.period/m))>.2)f.period=m;
        // The small tremble from pulse to pulse belongs to the operator's own cords.
        let sum=0,all=0;
        for(let d=0;d<5;d++){const v=near[d];if(v&&Math.abs(Math.log(v/f.period))<.15){const w=[1,2,3,2,1][d];sum+=w*Math.log(v);all+=w;}}
        if(all)f.smooth=Math.exp(sum/all);
      }
    }
    // Resonance without the ripple of the pitch (after Morise, CheapTrick).
    analyse(j){
      const f=this.frames.get(j),{re,im}=this,c=j*HOP,T=f.period||54,w=f.period?Math.round(1.5*T):80;
      re.fill(0);im.fill(0);
      let sum=0,area=0,mean=0;
      for(let i=-w;i<=w;i++){const h=.5+.5*Math.cos(Math.PI*i/(w+1));area+=h;sum+=h*h;mean+=this.at(c+i)*h;}
      mean/=area;
      for(let i=-w;i<=w;i++)re[(i+N)&511]=(this.at(c+i)-mean)*(.5+.5*Math.cos(Math.PI*i/(w+1)));
      fft(re,im);
      const P=new Float64Array(HALF+1),f0=N/T;
      for(let k=0;k<=HALF;k++)P[k]=(re[k]**2+im[k]**2)/sum+1e-10;
      // Room noise that was there before the speech is taken away again.
      if(!f.period&&f.open<.4){this.hum=(this.hum||0)+1;const r=Math.max(.04,1/this.hum);for(let k=0;k<=HALF;k++)this.noise[k]+=r*(P[k]-this.noise[k]);}
      else for(let k=0;k<=HALF;k++)P[k]=Math.max(.08*P[k],P[k]-1.4*this.noise[k]);
      if(f.period){const top=Math.floor(f0);for(let k=0;k<=top/2;k++){P[k]=Math.max(P[k],P[Math.min(HALF,top-k)]);}}
      // Smoothing over two thirds of the pitch, then a lifter that undoes the blur.
      const cum=new Float64Array(3*HALF+2);
      for(let k=-HALF;k<=2*HALF;k++){const q=k<0?-k:k>HALF?2*HALF-k:k;cum[k+HALF+1]=cum[k+HALF]+P[q];}
      const wide=f0/3,sumTo=v=>{v+=HALF+.5;const i=Math.floor(v);return cum[i]+(v-i)*(cum[i+1]-cum[i]);};
      for(let k=0;k<=HALF;k++){re[k]=Math.log((sumTo(k+wide)-sumTo(k-wide))/(2*wide));if(k&&k<HALF)re[N-k]=re[k];}
      im.fill(0);fft(re,im);
      const sharp=this.fx.sharp??1.1;
      for(let q=0;q<=HALF;q++){
        const u=Math.PI*q/T;let lift=f.period?(q?Math.sin(u)/u:1)*(1.18+2*-.09*Math.cos(2*u)):q<40?1:0;
        if(q>=T&&f.period)lift=0;
        if(q>4&&q<60)lift*=sharp;
        re[q]*=lift;if(q&&q<HALF)re[N-q]=re[q];
      }
      im.fill(0);fft(re,im);
      f.env=new Float64Array(HALF+1);
      for(let k=0;k<=HALF;k++)f.env[k]=re[k]/N;
      f.pulse=f.period?this.purity(c,T):null;
      if(f.period&&f.clear>.75&&f.power>this.loud*.02){speaker.paint(f.env);if(this.timbre)speaker.learn(toBands(f.env));}
    }
    // Share of tone against air in each kilohertz.
    purity(c,T){
      const {re,im}=this,w=Math.min(255,Math.round(2*T)),out=[1,1,1,1];
      re.fill(0);im.fill(0);
      for(let i=-w;i<=w;i++)re[(i+N)&511]=this.at(c+i)*(.5+.5*Math.cos(Math.PI*i/(w+1)));
      fft(re,im);
      const f0=N/T,p=v=>{const k=Math.round(v);return k>HALF?0:re[k]**2+im[k]**2;};
      const on=[0,0,0,0],off=[0,0,0,0];
      for(let h=1;(h+.5)*f0<HALF-8;h++){const b=Math.min(3,Math.floor(bandOf(h*f0)/1000));on[b]+=Math.max(p(h*f0-1),p(h*f0),p(h*f0+1));off[b]+=p((h+.5)*f0);}
      for(let b=0;b<4;b++)out[b]=on[b]?Math.max(0,Math.min(1,(10*Math.log10(on[b]/(off[b]+1e-12))-2)/9)):0;
      out[0]=1;out[1]=Math.max(.6,out[1]);
      return out;
    }
    // Everything that depends on the choice but not on the moment.
    prepare(){
      const {fx}=this,own=8000/speaker.usual;
      // The size of the speaker's own voice follows from the usual pitch.
      const high=Math.max(0,Math.min(1,(own-130)/70)),natural=1+.21*high;
      // The further the way from a man's to a woman's voice or back, the more of
      // the original colour is replaced.
      // 1 from a man to a woman, -1 back, 0 between voices of a kind.
      this.turn=(fx.sex>0?1:fx.sex<0?0:.5)-high;
      this.reach=(fx.reach||1.2)**this.turn;
      this.goal=this.timbre?.map(v=>v/4.3429);
      this.size=fx.tract&&!this.timbre?fx.size*fx.tract/natural:fx.size;
      this.shape=new Float64Array(HALF+1);this.from=new Float64Array(HALF+1);
      // dB at a few frequencies, straight lines between them.
      const tint=this.timbre&&fx.sex>0&&!this.kinds?[-1,0,-3,-1,1,5]:null,marks=[200,500,950,1500,2200,3000];
      const hue=hz=>{
        if(!tint)return 0;
        let i=0;while(i<4&&marks[i+1]<hz)i++;
        const u=Math.max(0,Math.min(1,(hz-marks[i])/(marks[i+1]-marks[i])));
        return tint[i]+u*(tint[i+1]-tint[i]);
      };
      const trust=speaker.seen/(speaker.seen+40),sex=fx.sex||0,strength=.45+.35*Math.abs(sex-2*high+1)/2;
      const curve=(c,v)=>{v=Math.max(0,Math.min(15.99,v));const i=Math.floor(v);return c[i]+(v-i)*(c[i+1]-c[i]);};
      for(let k=0;k<=HALF;k++){
        const hz=bandOf(k);
        // The lowest resonance moves less than the others between men and women.
        const bend=1+(this.size-1)*(.75+.25*Math.min(1,hz/1500));
        // Up to 2.2 kHz the resonances move. Above, they are drawn together, so that
        // the hiss that tells s from f is not pushed out of the radio channel.
        const knee=2200,end=3800;
        this.from[k]=(hz<knee?k/bend:hz>end?k:(knee/bend+(hz-knee)*(end-knee/bend)/(end-knee))*N/8000);
        let dB=0;
        if(fx.tract&&!this.timbre){
          const want=curve(man,k/16)*(1-sex)/2+curve(woman,k/16)*(1+sex)/2;
          const have=trust*curve(speaker.colour,this.from[k]/16)+(1-trust)*(high*curve(woman,this.from[k]/16)+(1-high)*curve(man,this.from[k]/16));
          dB=Math.max(-12,Math.min(12,strength*(want-have)));
        }
        if(fx.tract){
          dB+=(fx.edge||0)*Math.max(0,Math.min(1,(hz-1300)/900))+(fx.body||0)*Math.max(0,Math.min(1,(800-hz)/400))+hue(hz)+(fx.nasal||0)*Math.exp(-(((hz-1150)/350)**2));
        }
        if(fx.metal)dB+=fx.metal*Math.cos(2*Math.PI*hz/520);
        if(hz<70)dB-=20;
        this.shape[k]=dB/4.3429;
      }
      // Colour only. Judged on an average voice, it leaves the loudness alone.
      let was=0,is=0;
      for(let k=4;k<=HALF;k++){const p=10**(curve(sex>0?woman:man,k/16)/10);was+=p;is+=p*Math.exp(this.shape[k]);}
      for(let k=0;k<=HALF;k++)this.shape[k]-=Math.log(is/was);
    }
    // Pulse distance for this moment, in the melody of the chosen voice.
    step(f,at,period=f.period){
      const {f0,shift,melody,rough=0,shake=0,tail=0,sway=0}=this.fx,usual=speaker.usual;
      // Women's speech moves through twice as many notes as most men's.
      const range=melody?Math.max(.4,Math.min(1.9,melody/Math.max(4,speaker.spread))):this.fx.range??1;
      // Creaky ends of phrases and octave mistakes stay inside a natural melody.
      const bend=Math.max(-7,Math.min(7,12*Math.log2(usual/period)));
      const fade=Math.max(0,Math.min(1,(this.slow-this.fast-.3)/1.6));
      let up=bend*range+tail*fade+sway*Math.sin(2*Math.PI*1.1*at/8000)+12*shake*Math.sin(2*Math.PI*5.3*at/8000);
      this.glide=(this.glide??up)+.3*(up-(this.glide??up));
      const step=(f0?8000/f0:usual)/shift/2**(this.glide/12)*(1+rough*.1*this.random());
      return Math.max(20.5,Math.min(113,step)); // what the vocoder on air can carry
    }
    // One pulse, or a few milliseconds of air, shaped by the resonances.
    emit(at,T,tone,env){
      const {re,im,nr,ni,fx}=this,whole=Math.floor(at),part=at-whole;
      for(let k=0;k<=HALF;k++){
        const v=this.from[k],i=Math.min(HALF-1,Math.floor(v));
        // Above the end of a stretched spectrum the last value falls off gently.
        re[k]=(env[i]+(v-i)*(env[i+1]-env[i])+this.shape[k])/2;
        if(k&&k<HALF)re[N-k]=re[k];
      }
      im.fill(0);fft(re,im);
      re[0]/=N;re[HALF]/=N;for(let q=1;q<HALF;q++){re[q]*=2/N;re[N-q]=0;}
      im.fill(0);fft(re,im);
      const air=Math.round(T);
      nr.fill(0);ni.fill(0);
      if(!tone||tone.some(v=>v<.99)){for(let i=0;i<air;i++)nr[i]=(this.random()+this.random()+this.random());fft(nr,ni);}
      const root=Math.sqrt(T),wobble=fx.rough&&tone?1-fx.rough*(this.count++&1?.5:0):1;
      for(let k=0;k<=HALF;k++){
        const a=Math.exp(re[k]),b=im[k];
        let t=0;
        if(tone){const v=Math.max(0,Math.min(3,bandOf(k)/1000-.5)),i=Math.min(2,Math.floor(v));t=tone[i]+(v-i)*(tone[i+1]-tone[i]);}
        const n=Math.sqrt(1-t*t),w=-2*Math.PI*k*part/N,x=t*root*wobble*Math.cos(w)+n*nr[k],y=t*root*wobble*Math.sin(w)+n*ni[k];
        const c=a*Math.cos(b),s=a*Math.sin(b);
        // Conjugate, so that the forward transform turns back into sound.
        const p=c*x-s*y,q=c*y+s*x;
        re[k]=p;im[k]=-q;if(k&&k<HALF){re[N-k]=p;im[N-k]=q;}
      }
      im[0]=im[HALF]=0;fft(re,im);
      for(let i=0;i<N;i++)this.out[(whole+i)&2047]+=re[i]/N*(i>440?(N-i)/72:1);
    }
    // Consonants keep their own sound, only their colour follows the voice.
    // Building them from noise would smear the short bursts that tell d from t.
    consonant(at,env,share,own=env){
      const {re,im}=this,c=Math.round(at);
      re.fill(0);im.fill(0);
      for(let i=-40;i<40;i++)re[256+i]=this.at(c+i)*(.5+.5*Math.cos(Math.PI*i/40))*share;
      fft(re,im);
      for(let k=0;k<=HALF;k++){
        const v=k+(this.from[k]-k)*.5,i=Math.min(HALF-1,Math.floor(v));
        const g=Math.exp(Math.max(-1.6,Math.min(1.6,(env[i]+(v-i)*(env[i+1]-env[i])-own[k]+this.shape[k])/2)));
        re[k]*=g;im[k]*=-g;if(k&&k<HALF){re[N-k]=re[k];im[N-k]=-im[k];}
      }
      im[0]=im[HALF]=0;fft(re,im);
      for(let i=0;i<N;i++)this.out[(c-256+i)&2047]+=re[i]/N;
    }
    speak(until){
      while(this.next<until){
        const at=this.next,v=at/HOP,j=Math.floor(v),g=this.frames.get(j),h=this.frames.get(j+1);
        if(!g||!h){this.next+=40;continue;}
        const p=v-j,f=p<.5?g:h,{fx}=this;
        const level=Math.log(1e-9+g.power*(1-p)+h.power*p);
        this.fast+=(level-this.fast)*.25;this.slow+=(level-this.slow)*.05;
        let env=this.env??=new Float64Array(HALF+1);
        if(fx.hold){ // a machine moves its mouth in steps
          const block=Math.floor(j/fx.hold);
          if(block!==this.block){this.block=block;env.set(g.env);}
        }else{
          // Vowels move smoothly. What flickers from frame to frame is not speech.
          const a=g.new||g.env,b=h.new||h.env,calm=f.period&&this.timbre?.35:1;
          for(let k=0;k<=HALF;k++){const v=a[k]+p*(b[k]-a[k]);env[k]=calm<1&&this.held?env[k]+calm*(v-env[k]):v;}
          this.held=!!f.period;
        }
        if(fx.hold){ // and has no breath: consonants buzz as well
          const T=8000/fx.f0/fx.shift,talk=g.open>.6&&g.power>this.loud*.002;
          if(talk&&f.period)this.emit(at,T,[1,1,1,1],env);
          else{if(talk)this.emit(at,T,[1,1,1,1],env.map(v=>v-3.2));this.consonant(at,env,g.open*T/40);}
          this.next+=T;continue;
        }
        if(f.period){
          const a=g.smooth||g.period,b=h.smooth||h.period,T=this.step(f,at,a&&b&&Math.abs(Math.log(a/b))<.2?a*(b/a)**p:f.smooth||f.period),air=fx.breath||0,tone=f.pulse.map((t,b)=>Math.min(1,t+(this.timbre?.12:.45))*(1-air*[0,.35,.8,1][b]));
          this.emit(at,T,tone,env);this.next+=T;
        }else{this.glide=undefined;this.consonant(at,env,Math.max(g.open,h.open),f.env);this.next+=40;}
      }
    }
    process(input){
      for(const v of input){this.dc+=.02*(v-this.dc);this.x[this.n++&4095]=v-this.dc;}
      for(;(this.last+1)*HOP+178<this.n;){
        const j=++this.last,d=this.detect(j*HOP);
        this.open+=((d.period||d.power>this.floor*5?1:.25)-this.open)*(d.period||d.power>this.floor*5?.7:.12);
        this.frames.set(j,{open:this.open,raw:d.period,power:d.power,clear:d.clear,period:0});
        if(this.frames.has(j-2)){this.settle(j-2);this.analyse(j-2);this.done=j-2;if(this.kinds){this.listen(j-2);if(this.frames.get(j-2-LOOK)?.x)this.recolour(j-2-LOOK);this.done=j-2-LOOK;}else if(this.timbre)this.recolour(j-2);}
        this.frames.delete(j-20);
      }
      this.prepare();
      const result=new Float32Array(input.length),end=this.read+input.length;
      this.speak(Math.min(end+256,this.done*HOP));
      for(let i=0;i<result.length;i++){const p=this.read++&2047;result[i]=this.out[p];this.out[p]=0;}
      return this.finish(result);
    }
    // Loudness of the original.
    finish(result){
      let a=1e-7,b=1e-7;
      const from0=this.read-result.length;
      for(let i=0;i<result.length;i++){a+=this.at(from0+i)**2;b+=result[i]*result[i];}
      this.inPower=(this.inPower??a)*.9+a*.1;this.outPower=(this.outPower??b)*.9+b*.1;
      const goal=a/result.length>Math.max(1e-6,this.loud*.03,this.floor*8)?Math.max(.4,Math.min(3.5,Math.sqrt(this.inPower/this.outPower))):this.makeup,from=this.makeup;
      for(let i=0;i<result.length;i++)result[i]*=from+(goal-from)*i/result.length;
      this.makeup=goal;
      return result;
    }
  }
  // One per transmission: gain, effect, level, then 16-bit samples.
  class Chain{
    constructor(fx){this.changer=fx?new Changer(fx):null;this.limiter=new Limiter();}
    process(samples,gain=1){
      let x=Float32Array.from(samples,v=>v*gain);
      if(this.changer)x=this.changer.process(x);
      return Array.from(this.limiter.process(x),v=>Math.round(v*32767));
    }
  }
  return {Decimator,Limiter,Changer,Chain,effect,presets,known,forget:(usual,tone)=>{
      speaker=new Speaker(usual);
      if(Array.isArray(tone)&&tone.length===32&&tone.every(Number.isFinite)){speaker.tone=Float64Array.from(tone);speaker.count=150;}
    },
    get tone(){return speaker.count>100?Array.from(speaker.tone,v=>Math.round(v*100)/100):null;},get usual(){return speaker.usual;}};
})();
