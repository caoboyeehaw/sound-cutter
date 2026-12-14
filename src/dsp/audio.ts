/** Planar, floating point audio. Every channel has the same length. */
export interface AudioData {
  sampleRate: number;
  channels: Float32Array[];
}

export function lengthOf(a: AudioData): number {
  return a.channels.length ? a.channels[0].length : 0;
}

export function durationOf(a: AudioData): number {
  return lengthOf(a) / a.sampleRate;
}

export function createAudio(sampleRate: number, numChannels: number, length: number): AudioData {
  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) channels.push(new Float32Array(length));
  return { sampleRate, channels };
}

export function cloneAudio(a: AudioData): AudioData {
  return { sampleRate: a.sampleRate, channels: a.channels.map((ch) => new Float32Array(ch)) };
}

/** Average of all channels. */
export function mixToMono(a: AudioData): Float32Array {
  const n = lengthOf(a);
  const out = new Float32Array(n);
  const k = 1 / Math.max(1, a.channels.length);
  for (const ch of a.channels) for (let i = 0; i < n; i++) out[i] += ch[i] * k;
  return out;
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => (g <= 1e-12 ? -240 : 20 * Math.log10(g));

export function clampRange(a: AudioData, start: number, end: number): [number, number] {
  const n = lengthOf(a);
  let s = Math.max(0, Math.min(n, Math.round(Math.min(start, end))));
  let e = Math.max(0, Math.min(n, Math.round(Math.max(start, end))));
  if (e < s) [s, e] = [e, s];
  return [s, e];
}

export interface Levels {
  peak: number;
  peakDb: number;
  rms: number;
  rmsDb: number;
}

export function measure(a: AudioData, start = 0, end = lengthOf(a)): Levels {
  [start, end] = clampRange(a, start, end);
  let peak = 0;
  let sum = 0;
  let count = 0;
  for (const ch of a.channels) {
    for (let i = start; i < end; i++) {
      const v = ch[i];
      const av = Math.abs(v);
      if (av > peak) peak = av;
      sum += v * v;
    }
    count += end - start;
  }
  const rms = count ? Math.sqrt(sum / count) : 0;
  return { peak, peakDb: gainToDb(peak), rms, rmsDb: gainToDb(rms) };
}
