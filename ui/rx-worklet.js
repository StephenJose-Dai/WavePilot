// DMR supplies 8 kHz mono PCM in 60 ms bursts. Keep playback off the UI thread.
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
  }
  consume(n){
    n=Math.min(this.count,n);
    this.head=(this.head+n)%this.ring.length;
    this.count-=n;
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
        this.phase=0;
      }
      if(!this.running){out[i]=this.tail*=0.97;continue;}
      const a=this.ring[this.head],b=this.count>1?this.ring[(this.head+1)%this.ring.length]:a;
      const v=a+(b-a)*this.phase;
      out[i]=this.tail=this.fade>0?this.tail+(v-this.tail)/this.fade--:v;
      this.phase+=step;
      const n=Math.floor(this.phase);
      if(n){this.consume(n);this.phase-=n;}
    }
    return true;
  }
}
registerProcessor('wp-dmr-rx',DmrReceiver);
