/**
 * Noise and texture generator: coloured noise shaped by a filter that can sweep, an amplitude envelope,
 * an LFO and optional crackle, with presets for common sound design beds.
 */
import { AudioData, createAudio, dbToGain } from "./audio";

export type NoiseColor = "white" | "pink" | "brown" | "blue" | "violet" | "velvet";
export type FilterMode = "none" | "lowpass" | "highpass" | "bandpass";
export type EnvelopeShape = "flat" | "decay" | "swell" | "swellDecay" | "burst";

export interface NoiseParams {
  color: NoiseColor;
  seconds: number;
  sampleRate: number;
  stereo: boolean;
  levelDb: number;
  filter: FilterMode;
  /** Filter cutoff (or centre) at the start and at the end; equal values mean no sweep. */
  freqStart: number;
  freqEnd: number;
  q: number;
  envelope: EnvelopeShape;
  /** For decay and burst envelopes: time to fall 60 dB. */
  decaySec: number;
  /** Amplitude LFO (tremolo / flutter). */
  lfoHz: number;
  lfoDepth: number; // 0..1
  /** Random smooth level wander, like gusts. 0..1. */
  wander: number;
  /** Random clicks per second mixed in (fire, rain, static). */
  crackle: number;
  /** Fade the ends into each other so the result loops cleanly. */
  loop: boolean;
  seed: number;
}

export const DEFAULT_NOISE: NoiseParams = {
  color: "white",
  seconds: 3,
  sampleRate: 48000,
  stereo: true,
  levelDb: -6,
  filter: "none",
  freqStart: 1000,
  freqEnd: 1000,
  q: 0.7,
  envelope: "flat",
  decaySec: 1,
  lfoHz: 0,
  lfoDepth: 0,
  wander: 0,
  crackle: 0,
  loop: false,
  seed: 1,
};

/** Small, fast, seedable PRNG so a preset always makes the same sound for the same seed. */
export function rng(seed: number) {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Raw noise of one colour, roughly normalised to similar loudness. */
export function colouredNoise(color: NoiseColor, n: number, rand: () => number): Float32Array {
  const out = new Float32Array(n);
  const white = () => rand() * 2 - 1;
  switch (color) {
    case "white":
      for (let i = 0; i < n; i++) out[i] = white();
      break;
    case "pink": {
      // Paul Kellet's refined pink filter.
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < n; i++) {
        const w = white();
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
      break;
    }
    case "brown": {
      let y = 0;
      for (let i = 0; i < n; i++) {
        y = (y + 0.02 * white()) / 1.02;
        out[i] = y * 3.5;
      }
      break;
    }
    case "blue":
    case "violet": {
      let prev = 0;
      const src = color === "blue" ? colouredNoise("pink", n, rand) : null;
      for (let i = 0; i < n; i++) {
        const w = src ? src[i] * 4 : white();
        out[i] = (w - prev) * (color === "blue" ? 0.5 : 0.5);
        prev = w;
      }
      break;
    }
    case "velvet": {
      // Sparse random impulses: sounds smoother than white at a fraction of the density.
      const density = 2000; // impulses per second at 48 kHz
      const period = Math.max(2, Math.round(48000 / density));
      for (let i = 0; i < n; i += period) {
        const k = i + Math.floor(rand() * period);
        if (k < n) out[k] = rand() < 0.5 ? -1 : 1;
      }
      break;
    }
  }
  return out;
}

/** Topology-preserving state-variable filter whose cutoff can change every sample. */
function svf(x: Float32Array, mode: Exclude<FilterMode, "none">, freqAt: (i: number) => number, q: number, fs: number) {
  let ic1 = 0, ic2 = 0;
  const k = 1 / Math.max(0.05, q);
  for (let i = 0; i < x.length; i++) {
    const f = Math.min(fs * 0.45, Math.max(10, freqAt(i)));
    const g = Math.tan((Math.PI * f) / fs);
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const v3 = x[i] - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    x[i] = mode === "lowpass" ? v2 : mode === "bandpass" ? v1 * k : x[i] - k * v1 - v2;
  }
}

function envelopeAt(shape: EnvelopeShape, t: number, dur: number, decay: number): number {
  const fall = (s: number) => Math.pow(10, (-3 * s) / Math.max(0.01, decay)); // -60 dB over `decay`
  switch (shape) {
    case "flat":
      return 1;
    case "decay":
      return fall(t);
    case "swell":
      return Math.pow(t / dur, 2);
    case "swellDecay": {
      const peak = dur * 0.6;
      return t < peak ? Math.pow(t / peak, 2) : fall(t - peak) * 1;
    }
    case "burst":
      return Math.min(1, t / 0.002) * fall(t);
  }
}

/** Fade the tail into the head so the clip loops without a click. Shortens it by `x` samples. */
export function crossfadeLoop(ch: Float32Array, x: number): Float32Array {
  const n = ch.length;
  x = Math.max(1, Math.min(Math.floor(n / 2), x));
  const out = new Float32Array(n - x);
  for (let i = 0; i < x; i++) {
    const t = (i + 0.5) / x;
    out[i] = ch[i] * Math.sin((t * Math.PI) / 2) + ch[n - x + i] * Math.cos((t * Math.PI) / 2);
  }
  out.set(ch.subarray(x, n - x), x);
  return out;
}

export function generateNoise(p: NoiseParams): AudioData {
  const fs = p.sampleRate;
  const loopX = p.loop ? Math.round(Math.min(p.seconds * 0.25, 0.5) * fs) : 0;
  const n = Math.max(1, Math.round(p.seconds * fs) + loopX);
  const dur = n / fs;
  const rand = rng(p.seed);
  const nch = p.stereo ? 2 : 1;
  const out = createAudio(fs, nch, n);
  // Shared slow modulators so both channels move together.
  const wander = new Float32Array(n);
  if (p.wander > 0) {
    const wr = rng(p.seed * 7 + 3);
    let target = 0, cur = 0;
    const step = Math.round(fs * 0.35);
    const k = 1 - Math.exp(-1 / (fs * 0.25));
    for (let i = 0; i < n; i++) {
      if (i % step === 0) target = wr();
      cur += (target - cur) * k;
      wander[i] = 1 - p.wander + p.wander * cur * 1.6;
    }
  }
  const fStart = Math.max(10, p.freqStart), fEnd = Math.max(10, p.freqEnd);
  const freqAt = (i: number) => fStart * Math.pow(fEnd / fStart, i / Math.max(1, n - 1));
  for (let c = 0; c < nch; c++) {
    const ch = colouredNoise(p.color, n, rand);
    if (p.crackle > 0) {
      const cr = rng(p.seed * 31 + c);
      const prob = p.crackle / fs;
      for (let i = 0; i < n; i++) {
        if (cr() < prob) {
          const amp = (0.3 + cr() * 0.7) * (cr() < 0.5 ? -1 : 1);
          const len = 8 + Math.floor(cr() * 60);
          for (let k = 0; k < len && i + k < n; k++) ch[i + k] += amp * Math.exp(-k / (len / 4)) * (k % 2 ? -1 : 1);
        }
      }
    }
    if (p.filter !== "none") svf(ch, p.filter, freqAt, p.q, fs);
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      let g = envelopeAt(p.envelope, t, dur, p.decaySec);
      if (p.lfoHz > 0 && p.lfoDepth > 0) g *= 1 - p.lfoDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * p.lfoHz * t));
      if (p.wander > 0) g *= wander[i];
      ch[i] *= g;
    }
    out.channels[c] = ch;
  }
  // Normalise to the requested peak level.
  let peak = 0;
  for (const ch of out.channels) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(ch[i]));
  const k = peak > 0 ? dbToGain(p.levelDb) / peak : 0;
  const fadeN = p.loop ? 0 : Math.min(Math.round(0.004 * fs), n >> 2);
  out.channels = out.channels.map((ch) => {
    for (let i = 0; i < n; i++) ch[i] *= k;
    if (fadeN > 0) {
      if (p.envelope === "flat" || p.envelope === "swell") for (let i = 0; i < fadeN; i++) ch[i] *= i / fadeN;
      for (let i = 0; i < fadeN; i++) ch[n - 1 - i] *= i / fadeN;
    }
    return p.loop ? crossfadeLoop(ch, loopX) : ch;
  });
  return out;
}

export interface NoisePreset {
  name: string;
  group: "Basic" | "Weather and world" | "Machines" | "Design" | "Radio and UI";
  params: Partial<NoiseParams>;
}

export const NOISE_PRESETS: NoisePreset[] = [
  { name: "White noise", group: "Basic", params: { color: "white" } },
  { name: "Pink noise", group: "Basic", params: { color: "pink" } },
  { name: "Brown noise", group: "Basic", params: { color: "brown" } },
  { name: "Blue noise", group: "Basic", params: { color: "blue" } },
  { name: "Violet noise", group: "Basic", params: { color: "violet" } },
  { name: "Velvet noise", group: "Basic", params: { color: "velvet" } },

  { name: "Wind (loop)", group: "Weather and world", params: { color: "pink", seconds: 8, filter: "bandpass", freqStart: 500, freqEnd: 500, q: 1.2, wander: 0.8, lfoHz: 0.15, lfoDepth: 0.4, loop: true } },
  { name: "Howling wind (loop)", group: "Weather and world", params: { color: "white", seconds: 8, filter: "bandpass", freqStart: 900, freqEnd: 700, q: 6, wander: 0.9, lfoHz: 0.2, lfoDepth: 0.5, loop: true } },
  { name: "Rain (loop)", group: "Weather and world", params: { color: "pink", seconds: 8, filter: "highpass", freqStart: 600, freqEnd: 600, crackle: 900, wander: 0.2, loop: true } },
  { name: "Fire crackle (loop)", group: "Weather and world", params: { color: "brown", seconds: 8, filter: "lowpass", freqStart: 1800, freqEnd: 1800, crackle: 25, wander: 0.4, loop: true } },
  { name: "Distant surf (loop)", group: "Weather and world", params: { color: "pink", seconds: 10, filter: "lowpass", freqStart: 1200, freqEnd: 1200, lfoHz: 0.12, lfoDepth: 0.8, loop: true } },
  { name: "Battlefield rumble (loop)", group: "Weather and world", params: { color: "brown", seconds: 8, filter: "lowpass", freqStart: 140, freqEnd: 140, wander: 0.6, loop: true, levelDb: -3 } },

  { name: "Turbine whine bed (loop)", group: "Machines", params: { color: "white", seconds: 6, filter: "bandpass", freqStart: 3800, freqEnd: 3800, q: 14, loop: true } },
  { name: "Jet exhaust roar (loop)", group: "Machines", params: { color: "pink", seconds: 6, filter: "lowpass", freqStart: 2200, freqEnd: 2200, wander: 0.3, loop: true } },
  { name: "Rotor wash (loop)", group: "Machines", params: { color: "pink", seconds: 6, filter: "lowpass", freqStart: 900, freqEnd: 900, lfoHz: 18, lfoDepth: 0.7, loop: true } },
  { name: "Steam vent", group: "Machines", params: { color: "white", seconds: 2.5, filter: "highpass", freqStart: 2500, freqEnd: 2500, envelope: "swellDecay", decaySec: 1.8 } },
  { name: "Air brake hiss", group: "Machines", params: { color: "white", seconds: 1.2, filter: "bandpass", freqStart: 5000, freqEnd: 3000, q: 1.5, envelope: "burst", decaySec: 1.1 } },

  { name: "Riser", group: "Design", params: { color: "white", seconds: 4, filter: "bandpass", freqStart: 200, freqEnd: 9000, q: 2, envelope: "swell" } },
  { name: "Downer", group: "Design", params: { color: "white", seconds: 3, filter: "lowpass", freqStart: 9000, freqEnd: 120, q: 3, envelope: "decay", decaySec: 3 } },
  { name: "Whoosh", group: "Design", params: { color: "pink", seconds: 1.6, filter: "bandpass", freqStart: 300, freqEnd: 3500, q: 2.5, envelope: "swellDecay", decaySec: 0.6 } },
  { name: "Explosion tail", group: "Design", params: { color: "brown", seconds: 4, filter: "lowpass", freqStart: 4000, freqEnd: 150, envelope: "burst", decaySec: 3.5, crackle: 40, levelDb: -1 } },
  { name: "Debris hiss", group: "Design", params: { color: "white", seconds: 2, filter: "highpass", freqStart: 1500, freqEnd: 4000, envelope: "decay", decaySec: 2, crackle: 120 } },
  { name: "Snare body", group: "Design", params: { color: "white", seconds: 0.4, filter: "highpass", freqStart: 1800, freqEnd: 1800, envelope: "burst", decaySec: 0.25 } },
  { name: "Impact air burst", group: "Design", params: { color: "white", seconds: 0.6, filter: "lowpass", freqStart: 8000, freqEnd: 600, envelope: "burst", decaySec: 0.4, levelDb: -1 } },

  { name: "Radio static (loop)", group: "Radio and UI", params: { color: "white", seconds: 4, filter: "bandpass", freqStart: 1700, freqEnd: 1700, q: 0.6, crackle: 60, wander: 0.4, loop: true, levelDb: -12 } },
  { name: "Radio squelch", group: "Radio and UI", params: { color: "white", seconds: 0.25, filter: "bandpass", freqStart: 2000, freqEnd: 1400, q: 0.9, envelope: "burst", decaySec: 0.22, levelDb: -8 } },
  { name: "Tape hiss (loop)", group: "Radio and UI", params: { color: "pink", seconds: 6, filter: "highpass", freqStart: 3000, freqEnd: 3000, loop: true, levelDb: -24 } },
  { name: "Soft UI tick", group: "Radio and UI", params: { color: "white", seconds: 0.05, filter: "bandpass", freqStart: 4000, freqEnd: 4000, q: 4, envelope: "burst", decaySec: 0.03, stereo: false, levelDb: -6 } },
];
