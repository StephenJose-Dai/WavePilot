"""Compile the real Rust writer, decode all formats independently with FFmpeg."""
from pathlib import Path
import json, math, random, struct, subprocess as sp, tempfile

root = Path(__file__).resolve().parents[1]
harness = '''
fn main(){
    let args:Vec<String>=std::env::args().collect();
    let raw=std::fs::read(&args[1]).unwrap();
    let samples:Vec<i16>=raw.chunks_exact(2).map(|b|i16::from_le_bytes([b[0],b[1]])).collect();
    for mode in ["wav","aiff","mulaw","flac"] {
        let mut t=Track::create(Path::new(&args[2]),"id".into(),mode,Format::parse(mode).unwrap()).unwrap();
        let mut start=0;
        for n in [1,3,486,700,1107,1600,3801].into_iter().cycle(){
            let end=(start+n).min(samples.len());
            t.append(&samples[start..end]).unwrap();
            start=end;
            if start==samples.len(){break;}
        }
        t.append(&[]).unwrap();
        t.finish().unwrap();
    }
}
'''
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    rs = out/'writer.rs'
    rs.write_text((root/'src-tauri/src/wav.rs').read_text(encoding='utf-8')+harness,encoding='utf-8')
    exe=out/'writer'
    sp.run(['rustc','--edition=2021','-Adead_code',str(rs),'-o',str(exe)],check=True)
    rng=random.Random(11)
    samples=[0]*960+[-32768,32767]*240+[rng.randrange(-32768,32768) for _ in range(480)]
    samples+=[int(12000*math.sin(i*0.23)) for i in range(480*140+7)]
    raw=struct.pack('<%dh'%len(samples),*samples)
    (out/'in.raw').write_bytes(raw)
    sp.run([exe,out/'in.raw',out],check=True)
    for file,codec in [('wav.wav','pcm_s16le'),('aiff.aiff','pcm_s16be'),('mulaw.wav','pcm_mulaw'),('flac.flac','flac')]:
        audio=out/file
        stream=json.loads(sp.check_output(['ffprobe','-v','error','-show_streams','-of','json',audio]))['streams'][0]
        assert (stream['codec_name'],stream['sample_rate'],stream['channels'])==(codec,'8000',1)
        decoded=sp.check_output(['ffmpeg','-xerror','-v','error','-i',audio,'-f','s16le','-'])
        assert len(decoded)==len(raw),(file,len(decoded),len(raw))
        if codec=='pcm_mulaw':
            assert max(abs(a-b) for a,b in zip(samples,struct.unpack('<%dh'%len(samples),decoded)))<=645
        else:
            assert raw==decoded,file
        if codec=='flac':
            assert audio.stat().st_size<len(raw)
        print('PASS',file,'bytes',audio.stat().st_size,'samples',len(decoded)//2)
