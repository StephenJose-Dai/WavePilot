'use strict';
// Sample rate conversion, level control and voice effects for the microphone.
const voiceDsp=(()=>{
  const gcd=(a,b)=>b?gcd(b,a%b):a;
  // Windowed-sinc low-pass. Averaging alone folds sibilants back into the voice band.
  class Decimator{
    constructor(rate,to=8000){
      rate=Math.round(rate);
      const g=gcd(rate,to);
      this.up=to/g;this.down=rate/g;this.phase=0;
      const ratio=rate/to,half=Math.ceil(12*Math.max(1,ratio)),cut=.9125*Math.min(1,to/rate);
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
  // sway    slow drift, semitones         sharp  clearer or duller vowels
  // colour names the average spectrum to reach. Women's voices are those of grown
  // women: a higher pitch with a man's resonances shrunk at will is a child.
  const presets={
    off:null,
    loli:{label:'萝莉音',colour:'loli',f0:290,tract:1.21,sex:1,edge:1,tail:1,range:1.15},
    girl:{label:'少女音',colour:'girl',f0:240,tract:1.19,sex:1,edge:1,tail:0.5,range:1.06},
    youngyu:{label:'少御音',colour:'youngyu',f0:222,tract:1.17,sex:1,range:1},
    yujie:{label:'御姐音',colour:'yujie',f0:210,tract:1.16,sex:1,tail:-1,range:0.97},
    shaofu:{label:'少妇音',colour:'shaofu',f0:204,tract:1.15,sex:1,breath:0.12,edge:-1,body:2,tail:0.75,range:1},
    yuma:{label:'御妈音',colour:'yuma',f0:186,tract:1.13,sex:1,body:4,edge:-1,range:0.94},
    dama:{label:'大妈音',colour:'dama',f0:212,tract:1.13,sex:1,edge:2,body:-3,nasal:4,rough:0.08,range:1.15},
    granny:{label:'老年音（女）',colour:'granny',f0:176,tract:1.1,sex:1,nasal:3,rough:.35,shake:.07,breath:0.3,edge:-2,range:1.03},
    queen:{label:'女王音',colour:'queen',f0:198,tract:1.16,sex:1,edge:2,body:2,tail:-2,sharp:1.15,range:0.88},
    siren:{label:'妖孽音',colour:'siren',f0:234,tract:1.18,sex:1,sway:1.8,breath:0.15,tail:1.5,range:1.21},
    madam:{label:'老鸨音',colour:'madam',f0:244,tract:1.15,sex:1,edge:2,body:-4,nasal:4,tail:2,rough:0.05,range:1.25},
    greentea:{label:'绿茶音',colour:'greentea',f0:262,tract:1.2,sex:1,breath:0.15,edge:-1,tail:2,nasal:-3,range:1.12},
    neutral:{label:'中性嗓',colour:'neutral',f0:160,tract:1.08,range:.9,sex:0},
    smoky:{label:'烟嗓',colour:'smoky',f0:170,tract:1.12,range:.75,sex:1,rough:.45,breath:0.48,edge:-2,body:3},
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
    fx.range=(p.range??1)*wide;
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
      this.bins=new Float32Array(64);this.sum=0;this.usual=0;
      this.colour=new Float32Array(17);this.seen=0;this.tone=null;this.count=0;
      if(usual>=MIN&&usual<=MAX)this.add(usual,60);else this.add(54,6);
    }
    add(period,weight){
      const keep=1-.003*Math.min(1,weight);
      for(let i=0;i<64;i++)this.bins[i]*=keep;
      const at=Math.max(0,Math.min(63,Math.round(Math.log2(period/MIN)*24)));
      this.bins[at]+=weight;this.sum=this.sum*keep+weight;
      const at50=this.part(.5);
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
  class Changer{
    constructor(fx){
      this.fx=fx;this.x=new Float64Array(4096);this.n=4096; // absolute index of the next input
      const target=colour[fx.colour];
      this.goal=target?toBins(target,new Float64Array(HALF+1)):null; // dB
      const ready=READY;
      this.out=new Float64Array(2048);this.read=this.n-ready;this.next=this.read;
      this.frames=new Map();this.last=Math.floor((this.n-ready)/HOP)-3;this.done=this.last;
      this.dc=0;this.loud=0;this.sung=0;this.low=false;this.kept=0;this.last3=0;this.floor=1e-4;this.open=1;this.noise=new Float64Array(HALF+1);this.fast=this.slow=-12;this.seed=1;this.count=0;this.makeup=1;
      this.voiced=false;this.period=64;this.fried=false;this.since=99;this.re=new Float64Array(N);this.im=new Float64Array(N);this.nr=new Float64Array(N);this.ni=new Float64Array(N);
      this.prepare();
    }
    // A woman's vowels are pure tone up to the top, a man's are rough. The haze
    // between the harmonics goes, real hiss belongs to consonants and stays.
    clean(f){
      // Haze from uneven cords would come out as hiss over every vowel.
      const sure=f.creak?.7:Math.max(0,Math.min(1,(f.clear-.45)/.35));
      if(f.period&&this.turn>0)f.pulse=f.pulse.map((v,i)=>{v=Math.max(v,this.turn*sure*[1,.98,.88,.75][i]);
        const u=Math.max(0,Math.min(1,(v-.03)/(i<2?.12:.18))),pure=u*u*(3-2*u)*(i<3?1:.95);
        return v+(Math.max(v,pure)-v)*this.turn;
      });
    }
    random(){this.seed=(this.seed*48271)%2147483647;return this.seed/1073741823.5-1;}
    at(i){return this.x[i&4095];}
    detect(center){
      const from=center-120,len=240,score=[];
      let best=0,lag=0,energy=0,slope=0;
      for(let i=0;i<len;i++){const v=this.at(from+i);energy+=v*v;slope+=v*this.at(from+i-1);}
      const power=energy/len;
      this.loud=Math.max(power,this.loud*.9993);
      if(center>=4096+120)this.floor=Math.min(power+1e-8,this.floor*1.006);
      // Background noise stays noise. Turning it into a tone is what warbles.
      if(power<1e-6||power<this.loud*.0008||power<this.floor*2){this.voiced=false;this.sung=0;return {power,period:0,clear:0};}
      for(let k=MIN-1;k<=MAX+1;k++){
        let c=0,a=0,b=0;
        for(let i=0;i<len;i++){const p=this.at(from+i-(k>>1)),q=this.at(from+i+k-(k>>1));c+=p*q;a+=p*p;b+=q*q;}
        score[k]=c/Math.sqrt(a*b+1e-12);
        if(score[k]>best){best=score[k];lag=k;}
      }
      // A voice glides. A peak close to the last pitch wins over a slightly
      // better one an octave or a third away: such leaps are heard as a spring.
      // Once it is known how this person speaks, twice that pitch is unlikely.
      const floor=speaker.sum>30?speaker.usual*.66:0;
      let kept=false;
      if(this.last3>floor*.94&&lag&&Math.abs(Math.log2(lag/this.last3))>.12){
        let near=0,at=0;
        for(let k=Math.max(MIN,Math.floor(this.last3/1.1));k<=Math.min(MAX,this.last3*1.1);k++)if(score[k]>near&&score[k]>=score[k-1]&&score[k]>=score[k+1]){near=score[k];at=k;}
        if(at&&near>best-.18&&near>.45){lag=at;kept=true;}
      }
      // The shortest lag that is nearly as good avoids dropping an octave.
      for(let k=MIN;!kept&&k<lag*.75;k++)if(score[k]>best*(this.last3&&Math.abs(Math.log2(lag/this.last3))<.15||k<floor?.985:.9)&&score[k]>=score[k-1]&&score[k]>=score[k+1]){lag=k;break;}
      const clear=lag?score[lag]:0; // nothing repeats at all
      // A leap needs a clear new pitch. Otherwise it is the noise between two sounds.
      const leap=this.last3&&Math.abs(Math.log2(lag/this.last3))>.2;
      this.voiced=clear>(this.voiced&&!leap?.48:.62);
      if(!this.voiced&&(this.pause=(this.pause||0)+1)>3)this.last3=0;
      // Low, creaky speech has no regular pitch, and still it is a vowel: loud
      // and dark, where s, f and sh are bright. Taken for a consonant it would go
      // through as it is, a piece of the operator's own voice inside the other.
      const dark=slope/(energy+1e-12);
      // It mostly follows a vowel whose pitch has already sunk. People with a low
      // voice also start words with it and speak whole vowels so. For them every
      // loud dark sound is a vowel, once it is certain that this is speech.
      const deep=speaker.usual>70&&(this.talked||power>3e-4)&&dark>.45&&power>this.loud*.08&&power>this.floor*6;
      const vowel=deep||dark>.85&&power>this.loud*.12&&clear>.25&&power>this.floor*6||this.low&&dark>.75&&power>this.sung*.4&&power>this.loud*.01;
      this.sung=this.voiced||vowel?power:0;if(!this.sung)this.low=false;else if(!this.voiced)this.low=true;
      if(!this.voiced)return {power,period:0,clear,vowel,fry:deep};
      const a=score[lag-1]??0,b=score[lag],c=score[lag+1]??0,d=a-2*b+c;
      const period=Math.max(MIN,Math.min(MAX,lag+(d<0?Math.max(-.5,Math.min(.5,(a-c)/2/d)):0)));
      this.last3=period;this.pause=0;this.talked=true;this.low=period>speaker.usual*1.06;
      // Loud, clear sounds tell how this person speaks.
      if(clear>.7)speaker.add(period,power/(power+.02*this.loud)*power/(power+1e-4));
      return {power,period,clear,vowel:true};
    }
    // Isolated wrong decisions are taken back with the help of both neighbours.
    settle(j){
      const f=this.frames.get(j),near=[-2,-1,0,1,2].map(d=>this.frames.get(j+d)?.raw||0),on=near.filter(Boolean);
      f.period=f.raw;
      if(f.raw&&on.length<3&&!(near[1]&&near[3]))f.period=0;
      // Up to 20 ms without a clear pitch inside a vowel. A stop is quieter.
      if(!f.raw){
        const a=near[1]||near[0],b=near[3]||near[4],g=this.frames.get(j-1),h=this.frames.get(j+1);
        if(a&&b&&Math.abs(Math.log(a/b))<.25&&(near[1]&&near[3]||f.clear>.25)&&f.power>.12*Math.min(g?.power||0,h?.power||0))f.period=Math.sqrt(a*b);
      }
      // Vocal fry, a few dozen uneven beats a second. Women have it too: it keeps
      // its beats and gets the resonances of the chosen voice.
      // Passing between the two every few milliseconds rings like a spring. A short
      // patch inside a vowel is spoken on, a single beat inside the fry stays fry.
      if(f.period&&this.fried&&!(near[3]&&near[4]))f.period=0;
      if(f.period){this.since=0;this.fried=false;}
      else if(f.fry&&!(this.low&&f.clear>.45)&&(this.fried||++this.since>8)){this.fried=true;this.kept=0;return;}
      else if(!f.vowel){this.fried=false;this.since=8;}
      if(!f.period&&f.vowel&&[-2,-1,0,1,2].filter(d=>this.frames.get(j+d)?.vowel).length>2){
        const low=speaker.usual*1.3;f.period=this.kept||near[1]||(near[3]?Math.max(near[3],low):low);f.creak=true;
        // The melody goes on where it was and sinks back to the middle.
        this.kept=f.smooth=f.period*(low/f.period)**.12;
        return;
      }
      this.kept=f.period||(f.vowel?this.kept:0);
      if(f.period&&on.length>2){const m=on.sort((a,b)=>a-b)[on.length>>1];if(Math.abs(Math.log(f.period/m))>.2)f.period=m;
        // The small tremble from pulse to pulse belongs to the operator's own cords.
        let sum=0,all=0;
        for(let d=0;d<5;d++){const v=near[d];if(v&&Math.abs(Math.log(v/f.period))<.15){const w=[1,2,3,2,1][d];sum+=w*Math.log(v);all+=w;}}
        if(all)f.smooth=Math.exp(sum/all);
      }
    }
    // Resonance without the ripple of the pitch (after Morise, CheapTrick).
    analyse(j){
      const f=this.frames.get(j),{re,im}=this,c=j*HOP,T=f.period||54,w=f.creak?120:f.period?Math.round(1.5*T):80;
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
        // What is left of a low voice's own ripple would make the wider spaced
        // tones of a higher voice loud and soft in turn, and blur the words.
        if(f.period&&this.turn>0&&q>18){const u=Math.min(1,(q-18)/16);lift*=.5+.5*Math.cos(Math.PI*u);}
        if(q>4&&q<60)lift*=sharp;
        re[q]*=lift;if(q&&q<HALF)re[N-q]=re[q];
      }
      im.fill(0);fft(re,im);
      f.env=new Float64Array(HALF+1);
      for(let k=0;k<=HALF;k++)f.env[k]=re[k]/N;
      f.pulse=f.period?this.purity(c,T):null;
      if(f.period&&f.clear>.75&&f.power>this.loud*.02){speaker.paint(f.env);if(this.goal)speaker.learn(toBands(f.env));}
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
      this.size=fx.tract?fx.size*fx.tract/natural:fx.size;
      this.shape=new Float64Array(HALF+1);this.from=new Float64Array(HALF+1);
      const trust=speaker.seen/(speaker.seen+40),sex=fx.sex||0,strength=.45+.35*Math.abs(sex-2*high+1)/2;
      const curve=(c,v)=>{v=Math.max(0,Math.min(15.99,v));const i=Math.floor(v);return c[i]+(v-i)*(c[i+1]-c[i]);};
      // The whole voice is moved from the operator's own average spectrum to that
      // of the chosen one. The correction stands still while speaking. Choosing
      // it anew for every sound follows rooms and noise and rings like a spring.
      let mine=null;
      if(this.goal&&speaker.tone){const mean=speaker.tone.reduce((a,v)=>a+v,0)/B;mine=toBins(Array.from(speaker.tone,v=>(v-mean)*4.3429),new Float64Array(HALF+1));}
      for(let k=0;k<=HALF;k++){
        const hz=bandOf(k);
        // The lowest resonance moves less than the others between men and women.
        const bend=1+(this.size-1)*(.75+(fx.sex>0?.5:.25)*Math.min(1,hz/1500));
        // Up to 2.2 kHz the resonances move. Above, they are drawn together, so that
        // the hiss that tells s from f is not pushed out of the radio channel.
        const knee=2200,end=3800;
        this.from[k]=(hz<knee?k/bend:hz>end?k:(knee/bend+(hz-knee)*(end-knee/bend)/(end-knee))*N/8000);
        let dB=0;
        if(mine)dB=Math.max(-10,Math.min(10,.6*(this.goal[k]-mine[Math.min(HALF,Math.round(this.from[k]))])));
        else if(fx.tract){
          const want=curve(man,k/16)*(1-sex)/2+curve(woman,k/16)*(1+sex)/2;
          const have=trust*curve(speaker.colour,this.from[k]/16)+(1-trust)*(high*curve(woman,this.from[k]/16)+(1-high)*curve(man,this.from[k]/16));
          dB=Math.max(-12,Math.min(12,strength*(want-have)));
        }
        if(fx.tract){
          dB+=(fx.edge||0)*Math.max(0,Math.min(1,(hz-1300)/900))+(fx.body||0)*Math.max(0,Math.min(1,(800-hz)/400))+(fx.nasal||0)*Math.exp(-(((hz-1150)/350)**2));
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
      const {f0,shift,rough=0,shake=0,tail=0,sway=0}=this.fx,usual=speaker.usual;
      // Women's speech moves through twice as many notes as most men's.
      const range=this.fx.range??1;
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
    consonant(at,env,share,own=env,fry=false){
      const {re,im}=this,c=Math.round(at);
      re.fill(0);im.fill(0);
      for(let i=-40;i<40;i++)re[256+i]=this.at(c+i)*(.5+.5*Math.cos(Math.PI*i/40))*share;
      fft(re,im);
      for(let k=0;k<=HALF;k++){
        const v=k+(this.from[k]-k)*(fry?.8:.5),i=Math.min(HALF-1,Math.floor(v));
        const g=Math.exp(Math.max(fry?-1.8:-1.6,Math.min(fry?1.8:1.6,(env[i]+(v-i)*(env[i+1]-env[i])-own[k]+this.shape[k])/2)));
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
          for(let k=0;k<=HALF;k++)env[k]=g.env[k]+p*(h.env[k]-g.env[k]);
        }
        if(fx.hold){ // and has no breath: consonants buzz as well
          const T=8000/fx.f0/fx.shift,talk=g.open>.6&&g.power>this.loud*.002;
          if(talk&&f.period)this.emit(at,T,[1,1,1,1],env);
          else{if(talk)this.emit(at,T,[1,1,1,1],env.map(v=>v-3.2));this.consonant(at,env,g.open*T/40);}
          this.next+=T;continue;
        }
        if(f.period){
          const a=g.smooth||g.period,b=h.smooth||h.period,T=this.step(f,at,a&&b&&Math.abs(Math.log(a/b))<.2?a*(b/a)**p:f.smooth||f.period),air=fx.breath||0,tone=f.pulse.map((t,b)=>Math.min(1,t+.45)*(1-air*[0,.35,.8,1][b]));
          this.emit(at,T,tone,env);this.next+=T;
        }else{this.glide=undefined;this.consonant(at,env,Math.max(g.open,h.open),f.env,!!f.fry);this.next+=40;}
      }
    }
    process(input){
      for(const v of input){this.dc+=.02*(v-this.dc);this.x[this.n++&4095]=v-this.dc;}
      for(;(this.last+1)*HOP+178<this.n;){
        const j=++this.last,d=this.detect(j*HOP);
        this.open+=((d.period||d.power>this.floor*5?1:.25)-this.open)*(d.period||d.power>this.floor*5?.7:.12);
        this.frames.set(j,{open:this.open,raw:d.period,power:d.power,clear:d.clear,vowel:d.vowel,fry:d.fry,period:0});
        if(this.frames.has(j-2)){this.settle(j-2);this.analyse(j-2);this.done=j-2;this.clean(this.frames.get(j-2));}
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
