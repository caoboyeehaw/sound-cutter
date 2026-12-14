import { dbToGain } from "./audio";

/**
 * Two-sided dynamics like a multiband dynamics device:
 * - above the upper threshold, downward compression by `aboveRatio` (with a soft knee),
 * - below the lower threshold, `belowRatio` > 1 lifts quiet parts (upward compression),
 *   `belowRatio` < 1 pushes them further down (downward expansion).
 */
export interface DynamicsParams {
  aboveThreshold: number; // dBFS
  aboveRatio: number; // >= 1
  belowThreshold: number; // dBFS
  belowRatio: number; // 1 = off
  kneeDb: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
  maxUpwardDb: number; // cap on upward gain so silence is not lifted forever
}

export const DEFAULT_DYNAMICS: DynamicsParams = {
  aboveThreshold: -18,
  aboveRatio: 4,
  belowThreshold: -60,
  belowRatio: 1,
  kneeDb: 6,
  attackMs: 10,
  releaseMs: 120,
  makeupDb: 0,
  maxUpwardDb: 18,
};

const FLOOR_DB = -100;

/** Static curve: output level (dB) for an input level (dB), before makeup gain. */
export function staticCurve(inDb: number, p: DynamicsParams): number {
  let out = inDb;
  // Above: soft-knee downward compression.
  const T = p.aboveThreshold;
  const R = Math.max(1, p.aboveRatio);
  const W = Math.max(0, p.kneeDb);
  const over = inDb - T;
  if (W > 0 && Math.abs(over) <= W / 2) {
    out = inDb + ((1 / R - 1) * (over + W / 2) ** 2) / (2 * W);
  } else if (over > W / 2) {
    out = T + over / R;
  }
  // Below: upward compression or downward expansion.
  if (p.belowRatio !== 1 && inDb < p.belowThreshold && inDb > FLOOR_DB) {
    const under = p.belowThreshold - inDb;
    let y = p.belowThreshold - under / Math.max(p.belowRatio, 1e-3);
    if (y - inDb > p.maxUpwardDb) y = inDb + p.maxUpwardDb;
    out = y;
  }
  return out;
}

/** Gain change in dB that the static curve applies at a level. */
export function gainForLevel(inDb: number, p: DynamicsParams): number {
  return staticCurve(inDb, p) - inDb;
}

export interface DynamicsResult {
  /** Linear gain per sample (including makeup). */
  gain: Float32Array;
  /** Largest gain reduction in dB (positive number) seen. */
  maxReductionDb: number;
}

/**
 * Compute a smoothed gain curve from a detector signal (linked across channels).
 * Detection is peak based with attack/release ballistics applied to the gain in dB.
 */
export function computeGain(detector: Float32Array[], sampleRate: number, p: DynamicsParams): DynamicsResult {
  const n = detector.length ? detector[0].length : 0;
  const gain = new Float32Array(n);
  const att = Math.exp(-1 / (Math.max(0.01, p.attackMs) * 0.001 * sampleRate));
  const rel = Math.exp(-1 / (Math.max(0.1, p.releaseMs) * 0.001 * sampleRate));
  // Level follower: fast attack peak detector with release, so the gain computer sees a smooth level.
  let level = 0;
  let gDb = 0;
  let maxRed = 0;
  const makeup = p.makeupDb;
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (const ch of detector) {
      const a = Math.abs(ch[i]);
      if (a > x) x = a;
    }
    level = x > level ? att * level + (1 - att) * x : rel * level + (1 - rel) * x;
    const lDb = level > 1e-9 ? 20 * Math.log10(level) : FLOOR_DB;
    const target = gainForLevel(lDb, p);
    // Gain going down = attack, gain going up = release.
    gDb = target < gDb ? att * gDb + (1 - att) * target : rel * gDb + (1 - rel) * target;
    if (-gDb > maxRed) maxRed = -gDb;
    gain[i] = dbToGain(gDb + makeup);
  }
  return { gain, maxReductionDb: maxRed };
}

/** Single band compressor applied to all channels (stereo linked). */
export function compress(channels: Float32Array[], sampleRate: number, p: DynamicsParams): { channels: Float32Array[]; maxReductionDb: number } {
  const { gain, maxReductionDb } = computeGain(channels, sampleRate, p);
  const out = channels.map((ch) => {
    const o = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) o[i] = ch[i] * gain[i];
    return o;
  });
  return { channels: out, maxReductionDb };
}
