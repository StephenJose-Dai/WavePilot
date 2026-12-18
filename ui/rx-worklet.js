// DMR supplies 8 kHz mono PCM in 60 ms bursts. Keep playback off the UI thread.
class DmrReceiver extends AudioWorkletProcessor {
  constructor(){
    super();
    this.ring=new Float32Array(16000);
    this.reset();
    this.port.onmessage=({data})=>{
      if(data==='reset'){this.reset();return;}
      if(data==='end'){this.ended=true;return;}
      if(!this.count)this.waited=0;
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
    this.target=1440;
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
      this.running=this.ended||this.count>=this.target||this.waited>=sampleRate*0.24;
    }
    const step=8000/sampleRate*(this.count>this.target+1920?1.025:1);
    for(let i=0;i<out.length;i++){
      if(this.running&&!this.count){
        if(!this.ended)this.target=Math.min(2880,this.target+480);
        this.running=false;
        this.phase=0;
      }
      if(!this.running){out[i]=this.tail*=0.97;continue;}
      const a=this.ring[this.head],b=this.count>1?this.ring[(this.head+1)%this.ring.length]:a;
      out[i]=this.tail=a+(b-a)*this.phase;
      this.phase+=step;
      const n=Math.floor(this.phase);
      if(n){this.consume(n);this.phase-=n;}
    }
    return true;
  }
}
registerProcessor('wp-dmr-rx',DmrReceiver);
