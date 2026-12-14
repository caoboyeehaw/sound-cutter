import { AudioData, dbToGain, lengthOf } from "./audio";
import { Biquad, design, processCascade } from "./biquad";
import { DEFAULT_DYNAMICS, DynamicsParams, compress } from "./dynamics";

export interface BandSettings extends DynamicsParams {
  enabled: boolean; // false = band passes through untouched
  solo: boolean;
  mute: boolean;
  outputDb: number;
}

export interface MultibandSettings {
  lowCrossover: number; // Hz
  highCrossover: number; // Hz
  bands: [BandSettings, BandSettings, BandSettings]; // low, mid, high
  outputDb: number;
}

export const BAND_NAMES = ["Low", "Mid", "High"] as const;

export function defaultMultiband(): MultibandSettings {
  const band = (): BandSettings => ({ ...DEFAULT_DYNAMICS, aboveRatio: 1, enabled: true, solo: false, mute: false, outputDb: 0 });
  return { lowCrossover: 200, highCrossover: 2500, bands: [band(), band(), band()], outputDb: 0 };
}

/** Linkwitz-Riley 4th order = two cascaded 2nd order Butterworth sections. */
function lr4(kind: "lowpass" | "highpass", f: number, fs: number): Biquad[] {
  const s = design(kind, f, Math.SQRT1_2, 0, fs);
  return [s, s];
}

function filtered(x: Float32Array, secs: Biquad[]): Float64Array {
  const y = Float64Array.from(x);
  processCascade(secs, y);
  return y;
}

/**
 * Split one channel into three phase-coherent bands with LR4 crossovers.
 * The low band is passed through an LR4 allpass at the high crossover, so low + mid + high
 * sum to an allpass of the input (flat magnitude).
 */
export function splitBands(x: Float32Array, lowF: number, highF: number, fs: number): [Float32Array, Float32Array, Float32Array] {
  const f1 = Math.min(lowF, highF * 0.99);
  const f2 = Math.max(highF, lowF * 1.01);
  const low1 = filtered(x, lr4("lowpass", f1, fs));
  const rest = filtered(x, lr4("highpass", f1, fs));
  const restF = Float32Array.from(rest);
  const mid = filtered(restF, lr4("lowpass", f2, fs));
  const high = filtered(restF, lr4("highpass", f2, fs));
  const lowF32 = Float32Array.from(low1);
  const lowA = filtered(lowF32, lr4("lowpass", f2, fs));
  const lowB = filtered(lowF32, lr4("highpass", f2, fs));
  const low = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) low[i] = lowA[i] + lowB[i];
  return [low, Float32Array.from(mid), Float32Array.from(high)];
}

export interface MultibandResult {
  audio: AudioData;
  reductionDb: [number, number, number];
}

export function applyMultiband(audio: AudioData, s: MultibandSettings): MultibandResult {
  const n = lengthOf(audio);
  const fs = audio.sampleRate;
  const split = audio.channels.map((ch) => splitBands(ch, s.lowCrossover, s.highCrossover, fs));
  const anySolo = s.bands.some((b) => b.solo);
  const outCh = audio.channels.map(() => new Float32Array(n));
  const reductionDb: [number, number, number] = [0, 0, 0];
  for (let b = 0; b < 3; b++) {
    const band = s.bands[b];
    const audible = anySolo ? band.solo : !band.mute;
    let chans = split.map((sp) => sp[b]);
    if (band.enabled) {
      const r = compress(chans, fs, band);
      chans = r.channels;
      reductionDb[b] = r.maxReductionDb;
    }
    if (!audible) continue;
    const g = dbToGain(band.outputDb);
    chans.forEach((c, ci) => {
      const o = outCh[ci];
      for (let i = 0; i < n; i++) o[i] += c[i] * g;
    });
  }
  const og = dbToGain(s.outputDb);
  if (og !== 1) for (const o of outCh) for (let i = 0; i < n; i++) o[i] *= og;
  return { audio: { sampleRate: fs, channels: outCh }, reductionDb };
}
