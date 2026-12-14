import { AudioData, lengthOf } from "../dsp/audio";

/** Plays AudioData through Web Audio and reports the playhead position in samples. */
export class Player {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private cache = new WeakMap<AudioData, AudioBuffer>();
  readonly analyserFftSize = 4096;
  analyser: AnalyserNode | null = null;
  private startedAt = 0;
  private from = 0;
  private to = 0;
  private loop = false;
  private rate = 44100;
  /** The buffer playing right now: null when stopped. */
  playing: AudioData | null = null;
  /** True when what is playing is a processed preview, not the document itself. */
  previewing = false;
  onEnded: (() => void) | null = null;

  private context(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = this.analyserFftSize;
      this.analyser.smoothingTimeConstant = 0.75;
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private bufferFor(a: AudioData): AudioBuffer {
    let b = this.cache.get(a);
    if (!b) {
      const ctx = this.context();
      b = ctx.createBuffer(a.channels.length, Math.max(1, lengthOf(a)), a.sampleRate);
      a.channels.forEach((ch, i) => b!.copyToChannel(ch as Float32Array<ArrayBuffer>, i));
      this.cache.set(a, b);
    }
    return b;
  }

  play(a: AudioData, start = 0, end = lengthOf(a), loop = false, preview = false) {
    this.stop(false);
    if (end - start < 2) return;
    const ctx = this.context();
    void ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = this.bufferFor(a);
    src.connect(this.analyser!);
    src.loop = loop;
    if (loop) {
      src.loopStart = start / a.sampleRate;
      src.loopEnd = end / a.sampleRate;
      src.start(0, start / a.sampleRate);
    } else {
      src.start(0, start / a.sampleRate, (end - start) / a.sampleRate);
    }
    src.onended = () => {
      if (this.source === src) {
        this.source = null;
        this.playing = null;
        this.previewing = false;
        this.onEnded?.();
      }
    };
    this.source = src;
    this.playing = a;
    this.previewing = preview;
    this.startedAt = ctx.currentTime;
    this.from = start;
    this.to = end;
    this.loop = loop;
    this.rate = a.sampleRate;
  }

  stop(notify = true) {
    if (this.source) {
      const s = this.source;
      this.source = null;
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    const was = this.playing;
    this.playing = null;
    this.previewing = false;
    if (was && notify) this.onEnded?.();
  }

  /** Playhead in samples of the playing buffer, or -1 when stopped. */
  position(): number {
    if (!this.source || !this.ctx) return -1;
    const elapsed = (this.ctx.currentTime - this.startedAt) * this.rate;
    if (this.loop) {
      const len = this.to - this.from;
      return this.from + (elapsed % Math.max(1, len));
    }
    return Math.min(this.to, this.from + elapsed);
  }

  /** Live spectrum in dB (analyser bins) while playing. */
  spectrum(out: Float32Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.source) return false;
    this.analyser.getFloatFrequencyData(out);
    return true;
  }

  get sampleRate() {
    return this.ctx?.sampleRate ?? 44100;
  }
}

export const player = new Player();
