import { audio } from '@kit.AudioKit';

// Permission checks never create an AudioCapturer. Only an active PTT session owns one.
export class Mic {
  private session: string = '';
  private input?: audio.AudioCapturer;
  private samples: number[] = [];
  private ready?: () => void;

  async stop(id: string = ''): Promise<void> {
    if (id && this.session !== id) return;
    this.session = '';
    this.samples = [];
    this.ready?.();
    const input = this.input;
    this.input = undefined;
    if (input) {
      try {
        input.off('readData');
        if (input.state === audio.AudioState.STATE_RUNNING) await input.stop();
      } finally {
        await input.release();
      }
    }
  }

  async start(id: string): Promise<void> {
    if (!id || this.session) throw Error('麦克风正忙');
    this.session = id;
    try {
      const input = await audio.createAudioCapturer({
        streamInfo: {
          samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_8000,
          channels: audio.AudioChannel.CHANNEL_1,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
          encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
        },
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_MIC, capturerFlags: 0 }
      });
      if (this.session !== id) {
        await input.release();
        throw Error('采音已取消');
      }
      this.input = input;
      input.on('readData', (data: ArrayBuffer) => {
        if (id !== this.session) return;
        const pcm = new Int16Array(data);
        for (let i = 0; i < pcm.length; ++i) this.samples.push(pcm[i]);
        if (this.samples.length > 2400) this.samples.splice(0, this.samples.length - 1920);
        if (this.samples.length >= 480) this.ready?.();
      });
      await input.start();
    } catch (e) {
      await this.stop(id);
      throw Error('麦克风启动失败，请检查权限及输入设备');
    }
  }

  async read(id: string): Promise<string> {
    if (!id || this.session !== id || this.ready) throw Error('采音已结束');
    if (this.samples.length < 480) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { this.ready = undefined; resolve(); }, 1800);
        this.ready = () => { clearTimeout(timer); this.ready = undefined; resolve(); };
      });
    }
    if (this.session !== id || this.samples.length < 480) {
      await this.stop(id);
      throw Error('没有采集到语音');
    }
    return JSON.stringify(this.samples.splice(0, 480));
  }
}
