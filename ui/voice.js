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
  // f0 is the pitch to reach in Hz and tract the size of the voice: 1 is a grown
  // man, about 1.17 a woman, 1.35 a child. Both are set against the speaker, so the
  // same choice suits everybody. range is the melody, bright the edge in dB, breath
  // and rough the noise in the voice, shake an unsteady old voice.
  const presets={
    off:null,
    loli:{label:'萝莉音',f0:310,tract:1.36,range:1.25,bright:3},
    girl:{label:'少女音',f0:265,tract:1.25,range:1.2,bright:2},
    youngyu:{label:'少御音',f0:232,tract:1.19,range:1.05,bright:1},
    yujie:{label:'御姐音',f0:196,tract:1.13,range:.9,bright:0},
    shaofu:{label:'少妇音',f0:212,tract:1.15,range:1.1,bright:-1,breath:.1},
    yuma:{label:'御妈音',f0:183,tract:1.09,range:.9,bright:-1},
    dama:{label:'大妈音',f0:228,tract:1.07,range:1.4,bright:4,rough:.12},
    granny:{label:'老年音（女）',f0:178,tract:1.06,range:.95,bright:-1,rough:.25,breath:.08,shake:.05},
    queen:{label:'女王音',f0:188,tract:1.13,range:.65,bright:3},
    siren:{label:'妖孽音',f0:222,tract:1.21,range:1.65,bright:1,breath:.18},
    madam:{label:'老鸨音',f0:248,tract:1.1,range:1.75,bright:4,rough:.15},
    greentea:{label:'绿茶音',f0:285,tract:1.23,range:1.35,bright:0,breath:.16},
    neutral:{label:'中性嗓',f0:163,tract:1.08,range:.9,bright:0},
    smoky:{label:'烟嗓',f0:160,tract:1.09,range:.85,bright:-2,breath:.2,rough:.3},
    boy:{label:'正太音',f0:262,tract:1.31,range:1.15,bright:2},
    teen:{label:'少年音',f0:185,tract:1.13,range:1.1,bright:1},
    youth:{label:'青年音',f0:130,tract:1.02,range:1,bright:0},
    uncle:{label:'大叔音',f0:96,tract:.93,range:.9,bright:-1,rough:.1},
    younguncle:{label:'青叔音',f0:112,tract:.98,range:.9,bright:0},
    emperor:{label:'帝王音',f0:84,tract:.88,range:.6,bright:-1},
    noble:{label:'公子音',f0:150,tract:1.06,range:1.05,bright:1,breath:.06},
    puppy:{label:'奶狗音',f0:168,tract:1.1,range:1.25,bright:0,breath:.12},
    grandpa:{label:'老年音（男）',f0:112,tract:.95,range:1,bright:-1,rough:.28,breath:.08,shake:.05},
    hacker:{label:'黑客蒙面',f0:80,tract:.8,range:.3,bright:0},
    robot:{label:'机器人',f0:115,tract:1,range:0,bright:0}
  };
  const renamed={female:'girl',male:'youth',child:'boy',deep:'uncle'}; // first release
  const known=name=>renamed[name]||(name==='custom'||name in presets?name:'off');
  // Fine adjustment on top, or alone for a voice of one's own.
  function effect(name,semitones=0,tone=0){
    name=known(name);
    const own=2**(semitones/12),size=1+tone/100;
    if(name==='custom')return semitones||tone?{shift:own,size,range:1}:null;
    const p=presets[name];
    return p&&{...p,shift:own,size};
  }
  // Pitch-synchronous overlap-add at 8 kHz. Every glottal pulse is cut out, stretched
  // for the size of the vocal tract, and placed at the new pitch.
  const MIN=20,MAX=116,DELAY=300;
  let speaker=0; // usual pulse distance of this operator, kept between transmissions
  class Changer{
    constructor(fx){
      this.fx=fx;this.x=new Float32Array(4096);this.n=4096; // absolute index of the next input
      this.out=new Float32Array(1024);this.weight=new Float32Array(1024);
      this.read=4096-DELAY;this.mark=this.next=this.read;this.period=64;this.voiced=false;
      this.lastPitch=4096-MAX*4;this.average=speaker;this.heard=speaker?100:0;
      this.count=0;this.level=0;this.low=0;this.noise=0;this.seed=1;this.makeup=1;
    }
    random(){this.seed=(this.seed*48271)%2147483647;return this.seed/1073741823.5-1;}
    at(i){return this.x[i&4095];}
    smooth(p){ // cubic
      const i=Math.floor(p),f=p-i,a=this.at(i-1),b=this.at(i),c=this.at(i+1),d=this.at(i+2);
      return b+.5*f*(c-a+f*(2*a-5*b+4*c-d+f*(3*(b-c)+d-a)));
    }
    detect(center){
      const from=center-120,len=240,score=[];
      let best=0,lag=0,energy=0;
      for(let i=0;i<len;i++)energy+=this.at(from+i)**2;
      if(energy/len<1e-6){this.voiced=false;return;}
      for(let k=MIN-1;k<=MAX+1;k++){
        let c=0,a=0,b=0;
        for(let i=0;i<len;i++){const p=this.at(from+i-(k>>1)),q=this.at(from+i+k-(k>>1));c+=p*q;a+=p*p;b+=q*q;}
        score[k]=c/Math.sqrt(a*b+1e-12);
        if(score[k]>best){best=score[k];lag=k;}
      }
      // The shortest lag that is nearly as good avoids dropping an octave.
      for(let k=MIN;k<lag*.75;k++)if(score[k]>best*.9&&score[k]>=score[k-1]&&score[k]>=score[k+1]){lag=k;break;}
      this.voiced=score[lag]>(this.voiced?.45:.6);
      if(!this.voiced)return;
      const a=score[lag-1]??0,b=score[lag],c=score[lag+1]??0,d=a-2*b+c;
      this.period=Math.max(MIN,Math.min(MAX,lag+(d<0?Math.max(-.5,Math.min(.5,(a-c)/2/d)):0)));
      // In octaves, quick at first, then slow enough to leave the melody alone.
      // Octave mistakes of the detector do not count.
      if(this.heard>15&&Math.abs(Math.log(this.period/this.average))>.35)return;
      this.heard=Math.min(300,this.heard+1);
      this.average=speaker=this.average?this.average*(this.period/this.average)**(1/this.heard):this.period;
    }
    // Follows the pulses: the next one looks most like the last one.
    advance(){
      const T=this.voiced?this.period:64;
      let to=this.mark+T;
      if(this.voiced){
        const r=Math.round(T*.2),h=Math.round(T*.6),a=Math.round(this.mark),b=Math.round(to);
        let best=-Infinity,shift=0;
        for(let s=-r;s<=r;s++){
          let c=0,e=1e-9;
          for(let i=-h;i<=h;i++){const v=this.at(b+s+i);c+=this.at(a+i)*v;e+=v*v;}
          c=c/Math.sqrt(e)*(1-.1*Math.abs(s)/(r+1));
          if(c>best){best=c;shift=s;}
        }
        to=b+shift;
      }
      this.mark=to;
    }
    // The size of the speaker's own voice follows from the usual pitch.
    tone(){
      const {tract,size}=this.fx;
      if(!tract)return size;
      const own=this.average?8000/this.average:120;
      return size*tract/(1+.17*Math.max(0,Math.min(1,(own-130)/70)));
    }
    grain(){
      const {f0,shift,range,breath=0,rough=0,shake=0}=this.fx,T=this.voiced?this.period:64;
      const tone=this.tone(),half=T/tone,at=this.next,wave=Math.sin(2*Math.PI*5.2*at/8000);
      const gain=(1+shake*3*wave)*(this.voiced&&rough?1-rough*(this.count++&1?.55:0)-rough*.3*Math.abs(this.random()):1);
      let power=0;
      for(let i=Math.ceil(at-half);i<at+half;i++){
        const u=i-at,w=.5+.5*Math.cos(Math.PI*u/half),v=this.smooth(this.mark+u*tone);
        power+=v*v;
        const n=this.random(),hiss=n-this.noise;this.noise=n;
        this.out[i&1023]+=w*gain*(v+(this.voiced?breath*this.level*hiss*1.6:0));this.weight[i&1023]+=w;
      }
      this.level+=(Math.sqrt(power/(2*half))-this.level)*.3;
      let step;
      if(this.voiced){
        const usual=this.average||T,goal=f0?8000/f0:usual;
        step=goal/shift*(T/usual)**range*(1+shake*wave)*(1+rough*.09*this.random());
      }else step=T/Math.max(1,tone);
      // The vocoder on air carries about 70 to 400 Hz.
      this.next+=Math.max(20,Math.min(114,step));
    }
    // Edge above 1.4 kHz, then the loudness of the original.
    finish(input,result){
      const k=10**((this.fx.bright||0)/20)-1;
      let a=1e-7,b=1e-7;
      for(let i=0;i<result.length;i++){
        this.low+=.67*(result[i]-this.low);
        result[i]+=k*(result[i]-this.low);
        a+=input[i]*input[i];b+=result[i]*result[i];
      }
      this.inPower=(this.inPower??a)*.8+a*.2;this.outPower=(this.outPower??b)*.8+b*.2;
      const goal=a>1e-4?Math.max(.6,Math.min(2.2,Math.sqrt(this.inPower/this.outPower))):this.makeup,from=this.makeup;
      for(let i=0;i<result.length;i++)result[i]*=from+(goal-from)*i/result.length;
      this.makeup=goal;
      return result;
    }
    process(input){
      for(const v of input)this.x[this.n++&4095]=v;
      const result=new Float32Array(input.length),end=this.n-DELAY;
      while(this.next<end+130){
        if(this.next-this.lastPitch>=80){this.lastPitch=this.next;this.detect(Math.round(this.next));}
        while(this.mark+(this.voiced?this.period:64)/2<this.next)this.advance();
        this.grain();
      }
      for(let i=0;i<result.length;i++){
        const p=this.read++&1023;
        // Wide pulse spacing leaves quiet gaps. They belong to a deep voice.
        result[i]=this.out[p]/Math.max(.75,this.weight[p]);
        this.out[p]=this.weight[p]=0;
      }
      return this.finish(input,result);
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
  return {Decimator,Limiter,Changer,Chain,effect,presets,known,forget:()=>{speaker=0;}};
})();
