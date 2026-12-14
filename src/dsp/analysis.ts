import { AudioData, gainToDb, mixToMono } from "./audio";
import { magnitudeSpectrum } from "./fft";

/** RMS envelope in dB with a given hop and window (both in samples). */
export function rmsEnvelopeDb(x: Float32Array, hop: number, win: number): Float32Array {
  const frames = Math.max(1, Math.ceil(x.length / hop));
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const s = f * hop;
    const e = Math.min(x.length, s + win);
    let sum = 0;
    for (let i = s; i < e; i++) sum += x[i] * x[i];
    out[f] = gainToDb(Math.sqrt(sum / Math.max(1, e - s)));
  }
  return out;
}

export interface Features {
  duration: number; // s
  peakDb: number;
  rmsDb: number;
  crestDb: number;
  attackMs: number; // start to envelope peak
  decayMs: number; // envelope peak to 20 dB below it
  centroid: number; // Hz, energy weighted mean of per-frame centroids
  centroidSlope: number; // octaves per second, sign shows rising (+) or falling (-) brightness
  flatness: number; // 0 = tonal, 1 = white noise
  zcr: number; // zero crossings per second
  pitchHz: number; // 0 when no clear pitch
  pitchClarity: number; // 0..1
  lowRatio: number; // fraction of energy below 150 Hz
  loudnessSlope: number; // dB per second over the clip (risers go up)
}

const FRAME = 1024;
const HOP = 512;

/** Describe a clip with features used to name it. */
export function extractFeatures(audio: AudioData, start: number, end: number): Features {
  const fs = audio.sampleRate;
  const mono = mixToMono(audio).subarray(start, end);
  const n = mono.length;
  const duration = n / fs;
  let peak = 0, sum = 0, zc = 0;
  for (let i = 0; i < n; i++) {
    const v = mono[i];
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sum += v * v;
    if (i > 0 && (mono[i - 1] < 0) !== (v < 0)) zc++;
  }
  const rms = Math.sqrt(sum / Math.max(1, n));
  const peakDb = gainToDb(peak);
  const rmsDb = gainToDb(rms);

  // Envelope (5 ms hop) for attack / decay / loudness slope.
  const eHop = Math.max(1, Math.round(fs * 0.005));
  const env = rmsEnvelopeDb(mono, eHop, eHop * 2);
  let pk = 0;
  for (let i = 1; i < env.length; i++) if (env[i] > env[pk]) pk = i;
  const firstAudible = Math.max(0, env.findIndex((v) => v > env[pk] - 30));
  const attackMs = ((pk - firstAudible) * eHop * 1000) / fs;
  let d = pk;
  while (d < env.length - 1 && env[d] > env[pk] - 20) d++;
  const decayMs = ((d - pk) * eHop * 1000) / fs;
  const loudnessSlope = linearSlope(env, eHop / fs, env[pk] - 40);

  // Spectral features.
  let wSum = 0, cSum = 0, flatSum = 0, lowE = 0, totE = 0;
  const centroids: number[] = [];
  const weights: number[] = [];
  const binHz = fs / FRAME;
  const lowBin = Math.ceil(150 / binHz);
  for (let s = 0; s < Math.max(1, n - FRAME / 2); s += HOP) {
    const mag = magnitudeSpectrum(mono, s, FRAME);
    let e = 0, ce = 0, logSum = 0, linSum = 0, cnt = 0;
    for (let k = 1; k < mag.length; k++) {
      const p = mag[k] * mag[k];
      e += p;
      ce += p * k * binHz;
      if (k < lowBin) lowE += p;
      logSum += Math.log(p + 1e-20);
      linSum += p;
      cnt++;
    }
    totE += e;
    if (e < 1e-10) continue;
    const c = ce / e;
    const flat = Math.exp(logSum / cnt) / (linSum / cnt);
    centroids.push(c);
    weights.push(e);
    wSum += e;
    cSum += c * e;
    flatSum += flat * e;
  }
  const centroid = wSum ? cSum / wSum : 0;
  const flatness = wSum ? flatSum / wSum : 0;
  const lowRatio = totE ? lowE / totE : 0;
  // Brightness trend: weighted regression of log2(centroid) over time.
  const logC = centroids.map((c) => Math.log2(Math.max(c, 20)));
  const centroidSlope = weightedSlope(logC, weights, HOP / fs);

  const { hz: pitchHz, clarity: pitchClarity } = detectPitch(mono, fs);
  return {
    duration,
    peakDb,
    rmsDb,
    crestDb: peakDb - rmsDb,
    attackMs,
    decayMs,
    centroid,
    centroidSlope,
    flatness,
    zcr: zc / Math.max(duration, 1e-9),
    pitchHz,
    pitchClarity,
    lowRatio,
    loudnessSlope,
  };
}

function linearSlope(y: Float32Array, dt: number, floor: number): number {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < y.length; i++) {
    if (y[i] < floor) continue;
    const x = i * dt;
    n++; sx += x; sy += y[i]; sxx += x * x; sxy += x * y[i];
  }
  const den = n * sxx - sx * sx;
  return n > 2 && den > 0 ? (n * sxy - sx * sy) / den : 0;
}

function weightedSlope(y: number[], w: number[], dt: number): number {
  let W = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < y.length; i++) {
    const x = i * dt;
    W += w[i]; sx += w[i] * x; sy += w[i] * y[i]; sxx += w[i] * x * x; sxy += w[i] * x * y[i];
  }
  const den = W * sxx - sx * sx;
  return y.length > 2 && den > 0 ? (W * sxy - sx * sy) / den : 0;
}

/**
 * Pitch from normalised autocorrelation (YIN style difference function) on the loudest
 * 2048 sample window. Clarity is 1 - the normalised difference at the chosen lag.
 */
export function detectPitch(x: Float32Array, fs: number): { hz: number; clarity: number } {
  const W = 2048;
  if (x.length < W) return { hz: 0, clarity: 0 };
  // Loudest window.
  let best = 0, bestE = -1;
  const step = 512;
  for (let s = 0; s + W <= x.length; s += step) {
    let e = 0;
    for (let i = s; i < s + W; i += 4) e += x[i] * x[i];
    if (e > bestE) { bestE = e; best = s; }
  }
  const half = W / 2;
  const minLag = Math.floor(fs / 2000);
  const maxLag = Math.min(half - 1, Math.floor(fs / 40));
  const d = new Float64Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let s = 0;
    for (let i = 0; i < half; i++) {
      const diff = x[best + i] - x[best + i + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }
  // Cumulative mean normalised difference.
  const cmnd = new Float64Array(maxLag + 1);
  cmnd[0] = 1;
  let run = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    run += d[tau];
    cmnd[tau] = run > 0 ? (d[tau] * tau) / run : 1;
  }
  let tau = -1;
  for (let t = Math.max(2, minLag); t < maxLag; t++) {
    if (cmnd[t] < 0.15) {
      while (t + 1 < maxLag && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    let m = Math.max(2, minLag);
    for (let t = m; t < maxLag; t++) if (cmnd[t] < cmnd[m]) m = t;
    tau = m;
  }
  const clarity = Math.max(0, Math.min(1, 1 - cmnd[tau]));
  // Parabolic interpolation.
  let t = tau;
  if (tau > 1 && tau < maxLag) {
    const a = cmnd[tau - 1], b = cmnd[tau], c = cmnd[tau + 1];
    const den = a - 2 * b + c;
    if (den !== 0) t = tau + (0.5 * (a - c)) / den;
  }
  return { hz: fs / t, clarity };
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function noteName(hz: number): string {
  if (!(hz > 0)) return "";
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}
