/**
 * Effect devices for the rack. Every device is an offline, whole-buffer process:
 * it takes AudioData and returns new AudioData (the input is never changed).
 */
import { AudioData, createAudio, dbToGain, gainToDb, lengthOf } from "./audio";
import { butterworthQs, design, processCascade, processInPlace } from "./biquad";
import { staticCurve } from "./dynamics";

const FLOOR_DB = -120;
const coef = (ms: number, fs: number) => Math.exp(-1 / (Math.max(0.001, ms) * 0.001 * fs));
const toDb = (x: number) => (x > 1e-6 ? 20 * Math.log10(x) : FLOOR_DB);

/** Maximum of x over the trailing window [i - w + 1, i]. */
function slidingMax(x: Float32Array, w: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n);
  const dq = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) {
    while (tail > head && x[dq[tail - 1]] <= x[i]) tail--;
    dq[tail++] = i;
    while (dq[head] <= i - w) head++;
    out[i] = x[dq[head]];
  }
  return out;
}

/** Largest absolute sample across channels at each index (stereo-linked detector input). */
function linkedPeak(channels: Float32Array[]): Float32Array {
  const n = channels.length ? channels[0].length : 0;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) {
    const a = Math.abs(ch[i]);
    if (a > out[i]) out[i] = a;
  }
  return out;
}

function mixDryWet(dry: AudioData, wet: AudioData, mix: number): AudioData {
  if (mix >= 0.999) return wet;
  const n = lengthOf(wet);
  const out = createAudio(wet.sampleRate, wet.channels.length, n);
  out.channels.forEach((o, c) => {
    const d = dry.channels[c] ?? dry.channels[0];
    const w = wet.channels[c];
    for (let i = 0; i < n; i++) o[i] = (i < d.length ? d[i] : 0) * (1 - mix) + w[i] * mix;
  });
  return out;
}

function applyGainCurve(a: AudioData, gain: Float32Array, outDb = 0): AudioData {
  const k = dbToGain(outDb);
  return { sampleRate: a.sampleRate, channels: a.channels.map((ch) => ch.map((v, i) => v * gain[i] * k)) };
}

// ---------------------------------------------------------------- Compressor

export interface CompressorParams {
  threshold: number; // dBFS
  ratio: number; // >= 1
  kneeDb: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
  /** "peak" follows peaks, "rms" follows average level (smoother, more "glue"). */
  detector: "peak" | "rms";
  /** High-pass on the detector only, so lows don't pump the compressor. 0 = off. */
  sidechainHpf: number;
  mix: number; // 0..1, parallel compression
}

export const DEFAULT_COMPRESSOR: CompressorParams = {
  threshold: -18,
  ratio: 4,
  kneeDb: 6,
  attackMs: 10,
  releaseMs: 120,
  makeupDb: 0,
  detector: "peak",
  sidechainHpf: 0,
  mix: 1,
};

export interface FxResult {
  audio: AudioData;
  /** Most gain reduction in dB (positive), for dynamics devices. */
  reductionDb?: number;
}

export function compressor(a: AudioData, p: CompressorParams): FxResult {
  const fs = a.sampleRate;
  let det = a.channels;
  if (p.sidechainHpf > 0) {
    const sec = design("highpass", p.sidechainHpf, 0.7071, 0, fs);
    det = a.channels.map((ch) => {
      const x = new Float32Array(ch);
      processInPlace(sec, x);
      processInPlace(sec, x);
      return x;
    });
  }
  const n = lengthOf(a);
  const peak = linkedPeak(det);
  const att = coef(p.attackMs, fs);
  const rel = coef(p.releaseMs, fs);
  const rmsCoef = coef(10, fs);
  const curve = { aboveThreshold: p.threshold, aboveRatio: p.ratio, kneeDb: p.kneeDb, belowThreshold: -200, belowRatio: 1, attackMs: 0, releaseMs: 0, makeupDb: 0, maxUpwardDb: 0 };
  const gain = new Float32Array(n);
  let level = 0;
  let ms = 0;
  let gDb = 0;
  let maxRed = 0;
  for (let i = 0; i < n; i++) {
    let x = peak[i];
    if (p.detector === "rms") {
      ms = rmsCoef * ms + (1 - rmsCoef) * x * x;
      x = Math.sqrt(ms) * Math.SQRT2;
    }
    level = x > level ? att * level + (1 - att) * x : rel * level + (1 - rel) * x;
    const lDb = toDb(level);
    const target = staticCurve(lDb, curve) - lDb;
    gDb = target < gDb ? att * gDb + (1 - att) * target : rel * gDb + (1 - rel) * target;
    if (-gDb > maxRed) maxRed = -gDb;
    gain[i] = dbToGain(gDb + p.makeupDb);
  }
  const wet = applyGainCurve(a, gain);
  return { audio: mixDryWet(a, wet, p.mix), reductionDb: maxRed };
}

// ---------------------------------------------------------------- Limiter

export interface LimiterParams {
  /** Gain into the limiter. Push it to make things louder. */
  inputDb: number;
  /** No sample goes above this. */
  ceilingDb: number;
  releaseMs: number;
  /** How far ahead the limiter looks, so peaks are caught without clipping. */
  lookaheadMs: number;
}

export const DEFAULT_LIMITER: LimiterParams = { inputDb: 0, ceilingDb: -1, releaseMs: 80, lookaheadMs: 1.5 };

/**
 * Brickwall limiter. Offline, so it can look ahead exactly: the gain is the minimum required gain over
 * the next `lookahead` samples, smoothed with a box filter of the same length (which can never exceed
 * the required gain), then released exponentially. The output never goes above the ceiling.
 */
export function limiter(a: AudioData, p: LimiterParams): FxResult {
  const fs = a.sampleRate;
  const n = lengthOf(a);
  const pre = dbToGain(p.inputDb);
  const ceil = dbToGain(p.ceilingDb);
  const L = Math.max(1, Math.round((p.lookaheadMs / 1000) * fs));
  const peak = linkedPeak(a.channels);
  // Required gain per sample.
  const req = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = peak[i] * pre;
    req[i] = v > ceil ? ceil / v : 1;
  }
  // Forward-looking minimum over [i, i + L] (monotonic deque).
  const m = new Float32Array(n);
  const dq = new Int32Array(n + 1);
  let head = 0, tail = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + L);
    for (; j <= hi; j++) {
      while (tail > head && req[dq[tail - 1]] >= req[j]) tail--;
      dq[tail++] = j;
    }
    while (dq[head] < i) head++;
    m[i] = req[dq[head]];
  }
  // Box average over [i - L, i]: every window covering i has a minimum <= req[i].
  const s = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += m[i];
    if (i - L - 1 >= 0) sum -= m[i - L - 1];
    s[i] = sum / Math.min(i + 1, L + 1);
  }
  // Release: gain drops instantly to s, recovers exponentially, never above s.
  const rel = coef(p.releaseMs, fs);
  const gain = new Float32Array(n);
  let g = 1;
  let maxRed = 0;
  for (let i = 0; i < n; i++) {
    g = s[i] < g ? s[i] : g + (s[i] - g) * (1 - rel);
    gain[i] = g * pre;
    const red = -gainToDb(g);
    if (red > maxRed) maxRed = red;
  }
  const out = applyGainCurve(a, gain);
  // Float rounding guard.
  for (const ch of out.channels) for (let i = 0; i < n; i++) ch[i] = Math.max(-ceil, Math.min(ceil, ch[i]));
  return { audio: out, reductionDb: maxRed };
}

// ---------------------------------------------------------------- Transient shaper

export interface TransientParams {
  /** -100..100 %. Positive makes hits snappier, negative softens them. */
  attack: number;
  /** -100..100 %. Positive brings up tails and room, negative tightens them. */
  sustain: number;
  /** Detection speed in ms: shorter reacts to only the very first click. */
  speedMs: number;
  outputDb: number;
  mix: number;
  /** Soft-clip the result so boosted transients don't go over 0 dBFS. */
  clip: boolean;
}

export const DEFAULT_TRANSIENT: TransientParams = { attack: 0, sustain: 0, speedMs: 20, outputDb: 0, mix: 1, clip: false };

/**
 * Level-independent transient designer (the kind of tool SPL popularised): the difference between a fast
 * and a slow envelope marks the attack, and the difference between a long-release and a short-release
 * envelope marks the sustain. Each difference (in dB) is scaled by its amount and applied as gain.
 */
export function transientShaper(a: AudioData, p: TransientParams): FxResult {
  const fs = a.sampleRate;
  const n = lengthOf(a);
  // Hold the peak over a short trailing window so waveform ripple and noise flicker don't read as attacks.
  const x = slidingMax(linkedPeak(a.channels), Math.max(1, Math.round(0.008 * fs)));
  const fastA = coef(0.5, fs), slowA = coef(Math.max(2, p.speedMs), fs);
  const shortR = coef(Math.max(20, p.speedMs * 2), fs), longR = coef(Math.max(200, p.speedMs * 20), fs);
  const smooth = coef(0.5, fs);
  let eFast = 0, eSlow = 0, eShort = 0, eLong = 0;
  let wasAttack = false;
  const gdb = new Float32Array(n);
  const ka = p.attack / 100, ks = p.sustain / 100;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    eFast = v > eFast ? fastA * eFast + (1 - fastA) * v : shortR * eFast + (1 - shortR) * v;
    eSlow = v > eSlow ? slowA * eSlow + (1 - slowA) * v : shortR * eSlow + (1 - shortR) * v;
    eShort = v > eShort ? fastA * eShort + (1 - fastA) * v : shortR * eShort + (1 - shortR) * v;
    eLong = v > eLong ? fastA * eLong + (1 - fastA) * v : longR * eLong + (1 - longR) * v;
    const attackDb = Math.max(0, toDb(eFast) - toDb(eSlow));
    // A new hit restarts the sustain detector, so the previous hit's tail doesn't count against this attack.
    const inAttack = attackDb > 2;
    if (inAttack && !wasAttack) eLong = eShort;
    wasAttack = inAttack;
    const sustainDb = Math.max(0, toDb(eLong) - toDb(eShort));
    let target = ka * Math.min(attackDb, 15) + ks * Math.min(sustainDb, 40) * 0.6;
    gdb[i] = Math.max(-30, Math.min(24, target));
  }
  // Zero-phase smoothing (forward then backward) so a gain change lines up with the hit instead of lagging it.
  let g = 0;
  for (let i = 0; i < n; i++) gdb[i] = g = smooth * g + (1 - smooth) * gdb[i];
  g = gdb[n - 1] ?? 0;
  const gain = new Float32Array(n);
  for (let i = n - 1; i >= 0; i--) gain[i] = dbToGain((g = smooth * g + (1 - smooth) * gdb[i]));
  let wet = applyGainCurve(a, gain, p.outputDb);
  if (p.clip) wet = { sampleRate: fs, channels: wet.channels.map((ch) => ch.map(softClip)) };
  return { audio: mixDryWet(a, wet, p.mix) };
}

const softClip = (v: number) => (Math.abs(v) < 0.8 ? v : Math.sign(v) * (0.8 + 0.2 * Math.tanh((Math.abs(v) - 0.8) / 0.2)));

// ---------------------------------------------------------------- Saturator

export type SaturationType = "soft" | "hard" | "tube" | "tape" | "fold";

export interface SaturatorParams {
  type: SaturationType;
  driveDb: number;
  /** Tilt after the shaper: negative darker, positive brighter (dB at 10 kHz). */
  tone: number;
  outputDb: number;
  mix: number;
}

export const DEFAULT_SATURATOR: SaturatorParams = { type: "soft", driveDb: 6, tone: 0, outputDb: 0, mix: 1 };

const SHAPERS: Record<SaturationType, (x: number) => number> = {
  soft: (x) => Math.tanh(x),
  hard: (x) => Math.max(-1, Math.min(1, x)),
  tube: (x) => Math.tanh(x + 0.25) - Math.tanh(0.25), // biased: adds even harmonics
  tape: (x) => (2 / Math.PI) * Math.atan(x * 1.4),
  fold: (x) => {
    // Wavefolder: reflect back inside +-1.
    let v = x;
    for (let k = 0; k < 8 && Math.abs(v) > 1; k++) v = Math.sign(v) * 2 - v;
    return v;
  },
};

/** Waveshaping with 4x oversampling to keep aliasing down, then a tone tilt. */
export function saturator(a: AudioData, p: SaturatorParams): FxResult {
  const fs = a.sampleRate;
  const os = 4;
  const drive = dbToGain(p.driveDb);
  const shape = SHAPERS[p.type];
  const lp = butterworthQs(8).map((q) => design("lowpass", fs * 0.45, q, 0, fs * os));
  const comp = 1 / Math.sqrt(Math.max(1, drive)); // rough loudness compensation
  const channels = a.channels.map((ch) => {
    const n = ch.length;
    const up = new Float64Array(n * os);
    for (let i = 0; i < n; i++) up[i * os] = ch[i] * os;
    processCascade(lp, up);
    for (let i = 0; i < up.length; i++) up[i] = shape(up[i] * drive);
    processCascade(lp, up);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = up[i * os] * comp;
    if (p.tone !== 0) processInPlace(design("highshelf", 2500, 0.5, p.tone, fs), out);
    if (p.type === "tube") processInPlace(design("highpass", 10, 0.7071, 0, fs), out); // remove the DC that asymmetry adds
    return out;
  });
  const k = dbToGain(p.outputDb);
  const wet = { sampleRate: fs, channels: channels.map((ch) => ch.map((v) => v * k)) };
  return { audio: mixDryWet(a, wet, p.mix) };
}

// ---------------------------------------------------------------- Gate

export interface GateParams {
  threshold: number;
  /** How far closed the gate goes, in dB (e.g. -80 is fully shut). */
  rangeDb: number;
  attackMs: number;
  holdMs: number;
  releaseMs: number;
}

export const DEFAULT_GATE: GateParams = { threshold: -40, rangeDb: -80, attackMs: 0.5, holdMs: 30, releaseMs: 120 };

export function gate(a: AudioData, p: GateParams): FxResult {
  const fs = a.sampleRate;
  const n = lengthOf(a);
  const x = linkedPeak(a.channels);
  const open = dbToGain(p.threshold);
  const close = dbToGain(p.threshold - 4); // hysteresis so it doesn't chatter
  const env = coef(5, fs);
  const att = coef(p.attackMs, fs), rel = coef(p.releaseMs, fs);
  const hold = Math.round((p.holdMs / 1000) * fs);
  const floor = dbToGain(p.rangeDb);
  const gain = new Float32Array(n);
  let level = 0, isOpen = false, held = 0, g = floor;
  for (let i = 0; i < n; i++) {
    level = x[i] > level ? x[i] : env * level + (1 - env) * x[i];
    if (level >= open) {
      isOpen = true;
      held = hold;
    } else if (isOpen && level < close) {
      if (held > 0) held--;
      else isOpen = false;
    }
    const target = isOpen ? 1 : floor;
    g = target > g ? att * g + (1 - att) * target : rel * g + (1 - rel) * target;
    gain[i] = g;
  }
  return { audio: applyGainCurve(a, gain) };
}

// ---------------------------------------------------------------- Utility

export interface UtilityParams {
  gainDb: number;
  /** 0 = mono, 100 = unchanged, 200 = extra wide. */
  width: number;
  /** -100 (left) .. 100 (right). */
  pan: number;
  /** Keep everything below this frequency mono (tight low end). 0 = off. */
  bassMonoHz: number;
  invert: boolean;
}

export const DEFAULT_UTILITY: UtilityParams = { gainDb: 0, width: 100, pan: 0, bassMonoHz: 0, invert: false };

export function utility(a: AudioData, p: UtilityParams): FxResult {
  const g = dbToGain(p.gainDb) * (p.invert ? -1 : 1);
  if (a.channels.length < 2) return { audio: { sampleRate: a.sampleRate, channels: a.channels.map((ch) => ch.map((v) => v * g)) } };
  const [L, R] = a.channels;
  const n = L.length;
  const mid = new Float32Array(n), side = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mid[i] = (L[i] + R[i]) / 2;
    side[i] = ((L[i] - R[i]) / 2) * (p.width / 100);
  }
  if (p.bassMonoHz > 0) {
    // Take the lows out of the side signal.
    const hp = butterworthQs(4).map((q) => design("highpass", p.bassMonoHz, q, 0, a.sampleRate));
    processCascade(hp, side);
  }
  const t = ((p.pan + 100) / 200) * (Math.PI / 2);
  const gl = Math.cos(t) * Math.SQRT2, gr = Math.sin(t) * Math.SQRT2;
  const outL = new Float32Array(n), outR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    outL[i] = (mid[i] + side[i]) * g * Math.min(1, gl);
    outR[i] = (mid[i] - side[i]) * g * Math.min(1, gr);
  }
  return { audio: { sampleRate: a.sampleRate, channels: [outL, outR, ...a.channels.slice(2)] } };
}

// ---------------------------------------------------------------- Reverb

export interface ReverbParams {
  /** 0..1 room size (decay time). */
  size: number;
  /** 0..1 high-frequency damping in the tail. */
  damping: number;
  predelayMs: number;
  /** Stereo width of the tail, 0..1. */
  width: number;
  /** Cut lows from the tail, Hz. */
  lowCut: number;
  mix: number;
}

export const DEFAULT_REVERB: ReverbParams = { size: 0.7, damping: 0.4, predelayMs: 12, width: 1, lowCut: 150, mix: 0.25 };

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];
const SPREAD = 23;

/** Freeverb (Jezar's public domain design), tuned for any sample rate. */
export function reverb(a: AudioData, p: ReverbParams): FxResult {
  const fs = a.sampleRate;
  const n = lengthOf(a);
  const scale = fs / 44100;
  const room = 0.7 + 0.28 * Math.max(0, Math.min(1, p.size));
  const damp = Math.max(0, Math.min(1, p.damping)) * 0.4;
  const pre = Math.round((p.predelayMs / 1000) * fs);
  const input = new Float32Array(n);
  for (const ch of a.channels) for (let i = 0; i < n; i++) input[i] += (ch[i] / a.channels.length) * 0.015;
  const tank = (spread: number) => {
    const out = new Float32Array(n);
    for (const len0 of COMBS) {
      const len = Math.max(1, Math.round((len0 + spread) * scale));
      const buf = new Float32Array(len);
      let idx = 0, store = 0;
      for (let i = 0; i < n; i++) {
        const src = i - pre >= 0 ? input[i - pre] : 0;
        const y = buf[idx];
        store = y * (1 - damp) + store * damp;
        buf[idx] = src + store * room;
        idx = idx + 1 === len ? 0 : idx + 1;
        out[i] += y;
      }
    }
    for (const len0 of ALLPASSES) {
      const len = Math.max(1, Math.round((len0 + spread) * scale));
      const buf = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < n; i++) {
        const b = buf[idx];
        const y = -out[i] + b;
        buf[idx] = out[i] + b * 0.5;
        idx = idx + 1 === len ? 0 : idx + 1;
        out[i] = y;
      }
    }
    if (p.lowCut > 0) processInPlace(design("highpass", p.lowCut, 0.7071, 0, fs), out);
    return out;
  };
  const wl = tank(0), wr = tank(SPREAD);
  const w1 = p.width / 2 + 0.5, w2 = (1 - p.width) / 2;
  const wetL = new Float32Array(n), wetR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    wetL[i] = wl[i] * w1 + wr[i] * w2;
    wetR[i] = wr[i] * w1 + wl[i] * w2;
  }
  const wet = a.channels.length >= 2 ? [wetL, wetR] : [wetL.map((v, i) => (v + wetR[i]) / 2)];
  const channels = a.channels.map((ch, c) => {
    const w = wet[Math.min(c, wet.length - 1)];
    return ch.map((v, i) => v * (1 - p.mix * 0.5) + w[i] * p.mix * 3);
  });
  return { audio: { sampleRate: fs, channels } };
}

// ---------------------------------------------------------------- Delay

export interface DelayParams {
  timeMs: number;
  feedback: number; // 0..0.95
  /** Damping in the feedback loop: echoes get darker. Hz. */
  highCut: number;
  pingPong: boolean;
  mix: number;
}

export const DEFAULT_DELAY: DelayParams = { timeMs: 250, feedback: 0.35, highCut: 6000, pingPong: true, mix: 0.25 };

export function delay(a: AudioData, p: DelayParams): FxResult {
  const fs = a.sampleRate;
  const n = lengthOf(a);
  const d = Math.max(1, Math.round((p.timeMs / 1000) * fs));
  const fb = Math.max(0, Math.min(0.95, p.feedback));
  const lpK = 1 - Math.exp((-2 * Math.PI * Math.min(p.highCut, fs * 0.45)) / fs);
  const stereo = a.channels.length >= 2;
  const L = a.channels[0], R = stereo ? a.channels[1] : a.channels[0];
  const bufL = new Float32Array(d), bufR = new Float32Array(d);
  const wetL = new Float32Array(n), wetR = new Float32Array(n);
  let idx = 0, lpL = 0, lpR = 0;
  for (let i = 0; i < n; i++) {
    const oL = bufL[idx], oR = bufR[idx];
    wetL[i] = oL;
    wetR[i] = oR;
    lpL += (oL - lpL) * lpK;
    lpR += (oR - lpR) * lpK;
    if (p.pingPong && stereo) {
      bufL[idx] = (L[i] + R[i]) * 0.5 + lpR * fb;
      bufR[idx] = lpL * fb;
    } else {
      bufL[idx] = L[i] + lpL * fb;
      bufR[idx] = R[i] + lpR * fb;
    }
    idx = idx + 1 === d ? 0 : idx + 1;
  }
  const channels = a.channels.map((ch, c) => {
    const w = c === 1 ? wetR : wetL;
    return ch.map((v, i) => v + w[i] * p.mix);
  });
  return { audio: { sampleRate: fs, channels } };
}

// ---------------------------------------------------------------- Bitcrusher

export interface BitcrushParams {
  bits: number; // 1..24
  /** Hold every Nth sample (sample-rate reduction). */
  downsample: number;
  mix: number;
}

export const DEFAULT_BITCRUSH: BitcrushParams = { bits: 8, downsample: 4, mix: 1 };

export function bitcrush(a: AudioData, p: BitcrushParams): FxResult {
  const levels = Math.pow(2, Math.max(1, Math.min(24, Math.round(p.bits))) - 1);
  const step = Math.max(1, Math.round(p.downsample));
  const wet = {
    sampleRate: a.sampleRate,
    channels: a.channels.map((ch) => {
      const out = new Float32Array(ch.length);
      let held = 0;
      for (let i = 0; i < ch.length; i++) {
        if (i % step === 0) held = Math.round(ch[i] * levels) / levels;
        out[i] = held;
      }
      return out;
    }),
  };
  return { audio: mixDryWet(a, wet, p.mix) };
}

// ---------------------------------------------------------------- Filter

export interface FilterParams {
  type: "lowpass" | "highpass" | "bandpass";
  freq: number;
  q: number;
  /** 12 or 24 dB/oct. */
  slope: 12 | 24;
}

export const DEFAULT_FILTER: FilterParams = { type: "lowpass", freq: 2000, q: 0.7071, slope: 24 };

export function filter(a: AudioData, p: FilterParams): FxResult {
  const sec = design(p.type, p.freq, p.q, 0, a.sampleRate);
  const channels = a.channels.map((ch) => {
    const x = new Float32Array(ch);
    processInPlace(sec, x);
    if (p.slope === 24) processInPlace(sec, x);
    return x;
  });
  return { audio: { sampleRate: a.sampleRate, channels } };
}
