import { AudioData, cloneAudio, dbToGain } from "./audio";
import { Biquad, butterworthQs, design, magnitude, processCascade } from "./biquad";

export type EqBandType = "lowCut" | "lowShelf" | "bell" | "notch" | "highShelf" | "highCut";
export type CutSlope = 12 | 24 | 48;

export interface EqBand {
  id: number;
  enabled: boolean;
  type: EqBandType;
  freq: number;
  gain: number; // dB, ignored by cuts and notch
  q: number;
  slope: CutSlope; // only for cuts
}

export interface EqSettings {
  bands: EqBand[];
  outputGain: number; // dB
}

export const EQ_TYPES: { value: EqBandType; label: string }[] = [
  { value: "lowCut", label: "Low cut" },
  { value: "lowShelf", label: "Low shelf" },
  { value: "bell", label: "Bell" },
  { value: "notch", label: "Notch" },
  { value: "highShelf", label: "High shelf" },
  { value: "highCut", label: "High cut" },
];

/** Eight bands laid out like a typical channel EQ, all off. */
export function defaultEq(): EqSettings {
  const preset: [EqBandType, number][] = [
    ["lowCut", 30],
    ["lowShelf", 100],
    ["bell", 250],
    ["bell", 700],
    ["bell", 2000],
    ["bell", 5000],
    ["highShelf", 9000],
    ["highCut", 18000],
  ];
  return {
    outputGain: 0,
    bands: preset.map(([type, freq], i) => ({ id: i + 1, enabled: false, type, freq, gain: 0, q: 0.71, slope: 24 })),
  };
}

export function bandUsesGain(t: EqBandType): boolean {
  return t === "bell" || t === "lowShelf" || t === "highShelf";
}

/** Second order sections that implement one band. */
export function bandSections(b: EqBand, sampleRate: number): Biquad[] {
  if (!b.enabled) return [];
  switch (b.type) {
    case "bell":
      return [design("peaking", b.freq, b.q, b.gain, sampleRate)];
    case "notch":
      return [design("notch", b.freq, b.q, 0, sampleRate)];
    case "lowShelf":
      return [design("lowshelf", b.freq, b.q, b.gain, sampleRate)];
    case "highShelf":
      return [design("highshelf", b.freq, b.q, b.gain, sampleRate)];
    case "lowCut":
    case "highCut": {
      const kind = b.type === "lowCut" ? "highpass" : "lowpass";
      if (b.slope === 12) return [design(kind, b.freq, b.q, 0, sampleRate)];
      // Steeper slopes: a Butterworth cascade whose most resonant section follows the band's Q,
      // so Q works as a resonance control on the corner like in most DAW EQs.
      const qs = butterworthQs(b.slope === 24 ? 4 : 8);
      const scale = b.q / Math.SQRT1_2;
      return qs.map((q, i) => design(kind, b.freq, i === qs.length - 1 ? q * scale : q, 0, sampleRate));
    }
  }
}

export function eqSections(eq: EqSettings, sampleRate: number): Biquad[] {
  return eq.bands.flatMap((b) => bandSections(b, sampleRate));
}

/** Response of the whole EQ in dB at each frequency. */
export function eqResponseDb(eq: EqSettings, freqs: ArrayLike<number>, sampleRate: number): Float64Array {
  const secs = eqSections(eq, sampleRate);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    let m = 1;
    for (const s of secs) m *= magnitude(s, freqs[i], sampleRate);
    out[i] = 20 * Math.log10(Math.max(m, 1e-12)) + eq.outputGain;
  }
  return out;
}

export function bandResponseDb(b: EqBand, freqs: ArrayLike<number>, sampleRate: number): Float64Array {
  const secs = bandSections({ ...b, enabled: true }, sampleRate);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    let m = 1;
    for (const s of secs) m *= magnitude(s, freqs[i], sampleRate);
    out[i] = 20 * Math.log10(Math.max(m, 1e-12));
  }
  return out;
}

export function isEqActive(eq: EqSettings): boolean {
  return eq.outputGain !== 0 || eq.bands.some((b) => b.enabled);
}

export function applyEq(audio: AudioData, eq: EqSettings): AudioData {
  const out = cloneAudio(audio);
  const secs = eqSections(eq, audio.sampleRate);
  const g = dbToGain(eq.outputGain);
  for (const ch of out.channels) {
    const tmp = Float64Array.from(ch);
    processCascade(secs, tmp);
    for (let i = 0; i < ch.length; i++) ch[i] = tmp[i] * g;
  }
  return out;
}
