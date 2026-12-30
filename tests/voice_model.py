"""Converts real speech with the model in this repository, on the processor.

Run before a new model is taken over. Takes minutes and needs onnx, onnxruntime, numpy.
Speech in one voice goes in, speech in another must come out: as long, about as
loud, silent where the input is silent, and with another pitch."""
import json, os, struct, subprocess, sys, tempfile, wave
from pathlib import Path
import numpy as np, onnx, onnxruntime
from onnx import numpy_helper
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'scripts/ci'))
import voice

def wide(path):
    """Half precision is for graphics cards. Processors need minutes for a second of it."""
    m=onnx.load(path)
    def fix(t):
        if t.data_type==10:t.CopyFrom(numpy_helper.from_array(numpy_helper.to_array(t).astype(np.float32),t.name))
    def walk(g):
        for t in g.initializer:fix(t)
        for n in g.node:
            for a in n.attribute:
                if a.type==onnx.AttributeProto.TENSOR:fix(a.t)
                elif a.type==onnx.AttributeProto.GRAPH:walk(a.g)
                elif n.op_type=='Cast' and a.name=='to' and a.i==10:a.i=1
        del g.value_info[:]
    if not any(t.data_type==10 for t in m.graph.initializer):return
    walk(m.graph);onnx.save(m,path)
def pitch(x,rate=16000):
    out=[]
    for at in range(0,len(x)-1600,400):
        f=x[at:at+1600]-x[at:at+1600].mean()
        if np.sqrt((f**2).mean())<.03:continue
        c=np.correlate(f,f,'full')[1599:];k=np.arange(1600);c=c/(c[0]*(1-k/1600)+1e-9)
        lag=40+int(np.argmax(c[40:266]))
        if c[lag]>.6:out.append(rate/lag)
    return float(np.median(out))
with tempfile.TemporaryDirectory(dir=os.getenv('RUNNER_TEMP')) as t:
    folder=Path(t)/'models';voice.models(folder)
    for f in folder.glob('*.onnx'):wide(f)
    env=dict(os.environ);crate=root/'src-tauri/voice'
    subprocess.run(['cargo','build','--locked','--release','--example','engine'],cwd=crate,check=True)
    target=Path(env.get('CARGO_TARGET_DIR',crate/'target'))/'release/examples/engine'
    library=next(Path(onnxruntime.__file__).parent.glob('capi/libonnxruntime.so*'))
    p=subprocess.Popen([str(target),str(folder),str(library),'-1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
    def tell(kind,body=b''):p.stdin.write(kind+struct.pack('<I',len(body))+body);p.stdin.flush()
    with wave.open(str(crate/'voices/uncle.wav')) as w:x=np.frombuffer(w.readframes(w.getnframes()),'<i2')/32768
    at=np.arange(0,len(x)-1,22050/16000);x=np.interp(at,np.arange(len(x)),x)[:16000*2]
    x=np.r_[x,np.zeros(16000)]
    tell(b'V',str(crate/'voices/girl.wav').encode());tell(b'B',struct.pack('<I',1));tell(b'A',(x*32767).astype('<i2').tobytes());tell(b'E')
    y=b''
    while True:
        head=p.stdout.read(5)
        assert len(head)==5,'the engine ended early'
        body=p.stdout.read(struct.unpack('<I',head[1:])[0])
        if head[:1]==b'X':raise SystemExit(body.decode())
        if head[:1]==b'A':y+=body[4:]
        if head[:1]==b'E':break
    p.stdin.close();p.wait(10)
y=np.frombuffer(y,'<i2')/32768
loud=lambda v:float(np.sqrt((v**2).mean()))
print(json.dumps({'in':len(x),'out':len(y),'level':[loud(x[:32000]),loud(y[:32000])],'silence':loud(y[-8000:]),'pitch':[pitch(x),pitch(y)]}))
assert len(x)<=len(y)<=len(x)+1120
assert .3<loud(y[:32000])/loud(x[:32000])<6
assert loud(y[-8000:])<loud(y[:32000])*.1
assert pitch(x)<150<200<pitch(y)<330
print('PASS the model turns one voice into another')
