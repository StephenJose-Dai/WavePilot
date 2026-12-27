// DMR supplies 8 kHz mono PCM in 60 ms bursts. Keep playback off the UI thread.
// Windowed sinc, 64 steps between samples. Straight lines between 8 kHz samples
// leave a metallic mirror image above 4 kHz.
const HALF=8,STEPS=64,KERNEL=Array.from({length:STEPS+1},(_,p)=>{
  const k=Array.from({length:2*HALF},(_,i)=>{
    const x=i-HALF+1-p/STEPS;
    return Math.abs(x)<HALF?(x?Math.sin(Math.PI*x*.94)/(Math.PI*x):.94)*(.5+.5*Math.cos(Math.PI*x/HALF)):0;
  }),sum=k.reduce((a,b)=>a+b,0);
  return k.map(v=>v/sum);
});
// Collects the microphone on the audio thread. While the window is busy, the
// blocks wait in the message queue and nothing that was said is lost.
class MicTap extends AudioWorkletProcessor {
  constructor(){super();this.block=new Float32Array(1024);this.at=0;}
  process(inputs){
    const input=inputs[0]?.[0];
    if(input)for(let i=0;i<input.length;i++){
      this.block[this.at++]=input[i];
      if(this.at===1024){
        this.port.postMessage(this.block,[this.block.buffer]);
        this.block=new Float32Array(1024);this.at=0;
      }
    }
    return true;
  }
}
registerProcessor('wp-mic',MicTap);
class DmrReceiver extends AudioWorkletProcessor {
  constructor(){
    super();
    this.ring=new Float32Array(16000);
    this.reset();
    this.port.onmessage=({data})=>{
      if(data==='reset'){this.reset();return;}
      if(data==='end'){this.ended=true;return;}
      if(!this.count){
        this.waited=0;
        if(this.ended){this.recovering=false;this.running=false;this.phase=0;}
      }
      this.ended=false;
      for(const v of data){
        this.ring[(this.head+this.count)%this.ring.length]=v;
        this.count++;
        if(this.count>12000)this.consume(480);
      }
    };
  }
  reset(){
    this.count=this.head=this.phase=this.tail=this.waited=0;
    this.running=this.ended=false;
    this.target=1920;
    this.recovering=false;
    this.rate=1;
    this.fade=0;
    this.stable=0;
    this.past=0;
  }
  consume(n){
    n=Math.min(this.count,n);
    this.head=(this.head+n)%this.ring.length;
    this.count-=n;
    this.past=Math.min(HALF,this.past+n);
  }
  sample(){
    const at=this.phase*STEPS,p=Math.floor(at),f=at-p,a=KERNEL[p],b=KERNEL[p+1],size=this.ring.length;
    let v=0;
    for(let i=0;i<2*HALF;i++){
      // Repeat the edge where speech begins or ends.
      const k=Math.max(-this.past,Math.min(this.count-1,i-HALF+1));
      v+=this.ring[(this.head+k+size)%size]*(a[i]+(b[i]-a[i])*f);
    }
    return v;
  }
  process(inputs,outputs){
    const out=outputs[0][0];
    if(!this.running&&this.count){
      this.waited+=out.length;
      // A brief delivery stall does not require a second full startup delay.
      const threshold=this.recovering?(this.target>=2880?1920:960):this.target;
      this.running=this.ended||this.count>=threshold||this.waited>=sampleRate*threshold/8000;
      if(this.running&&this.recovering){this.fade=Math.ceil(sampleRate*0.003);this.recovering=false;}
    }
    if(this.running&&!this.ended){
      this.stable+=out.length;
      if(this.stable>sampleRate*20){this.target=Math.max(1920,this.target-480);this.stable=0;}
    }
    // Correct small clock drift gradually.
    const desired=this.ended?1:this.count>this.target+960?1.015:this.count<this.target-960?0.985:1;
    this.rate+=(desired-this.rate)*Math.min(1,out.length/(sampleRate*0.15));
    const step=8000/sampleRate*this.rate;
    for(let i=0;i<out.length;i++){
      if(this.running&&!this.count){
        this.recovering=!this.ended;
        if(this.recovering){this.target=Math.min(2880,this.target+480);this.stable=0;}
        this.running=false;
        this.phase=this.past=0;
      }
      if(!this.running){out[i]=this.tail*=0.97;continue;}
      const v=this.sample();
      out[i]=this.tail=this.fade>0?this.tail+(v-this.tail)/this.fade--:v;
      this.phase+=step;
      const n=Math.floor(this.phase);
      if(n){this.consume(n);this.phase-=n;}
    }
    return true;
  }
}
registerProcessor('wp-dmr-rx',DmrReceiver);
