import { AudioData } from "../src/dsp/audio";

export const FS = 44100;

export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function sine(freq: number, seconds: number, amp = 0.5, fs = FS): Float32Array {
  const n = Math.round(seconds * fs);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = amp * Math.sin((2 * Math.PI * freq * i) / fs);
  return o;
}

export function noise(seconds: number, amp = 0.5, seed = 7, fs = FS): Float32Array {
  const r = rng(seed);
  const n = Math.round(seconds * fs);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = amp * (r() * 2 - 1);
  return o;
}

/** Multiply by an exponential decay with time constant `tau` seconds. */
export function decay(x: Float32Array, tau: number, fs = FS): Float32Array {
  return x.map((v, i) => v * Math.exp(-i / fs / tau));
}

export function concat(...parts: Float32Array[]): Float32Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const o = new Float32Array(n);
  let off = 0;
  for (const p of parts) {
    o.set(p, off);
    off += p.length;
  }
  return o;
}

export const silenceOf = (seconds: number, fs = FS) => new Float32Array(Math.round(seconds * fs));

export const mono = (x: Float32Array, fs = FS): AudioData => ({ sampleRate: fs, channels: [x] });

export function rmsDb(x: ArrayLike<number>, start = 0, end = x.length): number {
  let s = 0;
  for (let i = start; i < end; i++) s += x[i] * x[i];
  return 10 * Math.log10(s / (end - start));
}
