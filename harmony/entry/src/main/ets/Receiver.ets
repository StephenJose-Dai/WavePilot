import { audio } from '@kit.AudioKit';
import radio from 'libwavepilot.so';

class AudioReply {
  value: number[] = [];
}

// In the background, read decoded audio independently of ArkWeb's JS timers.
export class Receiver {
  volume: number = 1;
  private gain: number = 1;
  private timer: number = -1;
  private folder: string = '';
  private renderer?: audio.AudioRenderer;
  private samples: number[] = [];
  private generation: number = 0;
  private opening: boolean = false;
  private last: number = 0;
  private buffering: boolean = true;

  start(folder: string): void {
    if (this.timer !== -1) return;
    this.folder = folder;
    radio.dispatch('{"cmd":"background_audio","args":{"enabled":true}}', folder);
    this.timer = setInterval(() => { this.tick(); }, 40);
  }

  stop(): void {
    if (this.timer === -1) return;
    clearInterval(this.timer);
    this.timer = -1;
    radio.dispatch('{"cmd":"background_audio","args":{"enabled":false}}', this.folder);
    this.close();
  }

  private close(): void {
    this.generation++;
    this.samples = [];
    this.buffering = true;
    const previous = this.renderer;
    this.renderer = undefined;
    if (previous) previous.release().catch(() => {});
  }

  private tick(): void {
    const response: AudioReply = JSON.parse(radio.dispatch('{"cmd":"pull_audio"}', this.folder));
    const frames = response.value;
    if (frames && frames.length && this.volume > 0) {
      // Lower a loud block as a whole. Bending single peaks sounds harsh.
      let peak = 0;
      for (let i = 0; i < frames.length; i++) peak = Math.max(peak, Math.abs(frames[i]) * this.volume * 2);
      const from = this.gain;
      this.gain = Math.min(1, peak > 31000 ? 31000 / peak : 1, from + frames.length / 3200);
      for (let i = 0; i < frames.length; i++) {
        const gain = from + (this.gain - from) * Math.min(1, (i + 1) / 40);
        this.samples.push(Math.max(-32768, Math.min(32767, Math.round(frames[i] * this.volume * 2 * gain))));
      }
      if (this.samples.length > 3840) this.samples.splice(0, this.samples.length - 2880);
      this.last = Date.now();
      if (!this.renderer && !this.opening) this.open(this.generation).catch(() => { this.close(); });
    } else if (this.renderer && Date.now() - this.last > 1200) {
      this.close();
    }
  }

  private async open(generation: number): Promise<void> {
    this.opening = true;
    try {
      const output = await audio.createAudioRenderer({
        streamInfo: {
          samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_8000, channels: audio.AudioChannel.CHANNEL_1,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
        },
        rendererInfo: { usage: audio.StreamUsage.STREAM_USAGE_MUSIC, rendererFlags: 0 }
      });
      if (generation !== this.generation) {
        await output.release();
        return;
      }
      this.renderer = output;
      output.on('writeData', (buffer: ArrayBuffer) => {
        const pcm = new Int16Array(buffer);
        pcm.fill(0);
        if (generation === this.generation) {
          if (this.samples.length >= Math.max(1440, pcm.length) || Date.now() - this.last > 180) {
            this.buffering = false;
          }
          if (!this.buffering) {
            pcm.set(this.samples.splice(0, pcm.length));
            if (!this.samples.length) this.buffering = true;
          }
        }
        return audio.AudioDataCallbackResult.VALID;
      });
      await output.start();
    } finally {
      this.opening = false;
    }
  }
}
