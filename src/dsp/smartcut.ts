import { AudioData, mixToMono } from "./audio";
import { rmsEnvelopeDb } from "./analysis";
import { magnitudeSpectrum } from "./fft";

export interface SmartCutParams {
  /** Gate threshold relative to the loudest part of the file, in dB (e.g. -40). */
  thresholdDb: number;
  /** Silence must last this long before a clip ends. */
  minSilenceMs: number;
  /** Clips shorter than this are dropped. */
  minClipMs: number;
  /** Audio kept before each detected start. */
  preRollMs: number;
  /** Audio kept after each detected end (tails). */
  postRollMs: number;
  /** Also split where a new hit starts while the previous one still rings. */
  splitOnTransients: boolean;
  /** 0..1, higher finds more transients. */
  transientSensitivity: number;
  /** Two transient splits are at least this far apart. */
  minTransientGapMs: number;
}

export const DEFAULT_SMART_CUT: SmartCutParams = {
  thresholdDb: -42,
  minSilenceMs: 120,
  minClipMs: 40,
  preRollMs: 8,
  postRollMs: 60,
  splitOnTransients: true,
  transientSensitivity: 0.5,
  minTransientGapMs: 90,
};

export interface Region {
  start: number; // samples, inclusive
  end: number; // samples, exclusive
}

/** Find separate sounds in a file and return their sample ranges in order. */
export function smartCut(audio: AudioData, p: SmartCutParams = DEFAULT_SMART_CUT): Region[] {
  const fs = audio.sampleRate;
  const mono = mixToMono(audio);
  const n = mono.length;
  if (!n) return [];
  const hop = Math.max(1, Math.round(fs * 0.005));
  const env = rmsEnvelopeDb(mono, hop, hop * 2);
  let peakDb = -240;
  for (const v of env) if (v > peakDb) peakDb = v;
  if (peakDb < -90) return [];
  const open = Math.max(peakDb + p.thresholdDb, -90);
  const close = open - 4; // hysteresis
  const minSilenceFrames = Math.max(1, Math.round(p.minSilenceMs / 5));

  // 1. Gate on the envelope.
  const raw: Region[] = [];
  let inside = false;
  let startF = 0;
  let quietSince = -1;
  for (let f = 0; f < env.length; f++) {
    const v = env[f];
    if (!inside) {
      if (v > open) {
        inside = true;
        startF = f;
        quietSince = -1;
      }
    } else if (v < close) {
      if (quietSince < 0) quietSince = f;
      if (f - quietSince + 1 >= minSilenceFrames) {
        raw.push({ start: startF * hop, end: quietSince * hop });
        inside = false;
      }
    } else {
      quietSince = -1;
    }
  }
  if (inside) raw.push({ start: startF * hop, end: quietSince >= 0 ? quietSince * hop : n });

  // 2. Split on transients inside each region.
  let pieces: Region[] = raw;
  if (p.splitOnTransients) {
    pieces = [];
    for (const r of raw) {
      const cuts = detectOnsets(mono, fs, r.start, r.end, p);
      let s = r.start;
      for (const c of cuts) {
        const cut = Math.max(r.start, c - Math.round((p.preRollMs / 1000) * fs));
        if (cut - s >= (p.minClipMs / 1000) * fs) {
          pieces.push({ start: s, end: cut });
          s = cut;
        }
      }
      pieces.push({ start: s, end: r.end });
    }
  }

  // 3. Pad, keep in order without overlap, drop tiny clips.
  const pre = Math.round((p.preRollMs / 1000) * fs);
  const post = Math.round((p.postRollMs / 1000) * fs);
  const minLen = Math.round((p.minClipMs / 1000) * fs);
  const out: Region[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const r = pieces[i];
    const prevEnd = out.length ? out[out.length - 1].end : 0;
    const nextStart = i + 1 < pieces.length ? pieces[i + 1].start : n;
    const joinedToPrev = i > 0 && pieces[i - 1].end === r.start;
    const start = joinedToPrev ? r.start : Math.max(prevEnd, r.start - pre, 0);
    const end = Math.min(n, nextStart, r.end + post);
    if (end - start >= minLen) out.push({ start, end });
  }
  return out;
}

/**
 * Onset positions (samples) inside [start, end) from log spectral flux with an adaptive
 * median threshold. The first onset at the region start is not returned.
 */
export function detectOnsets(x: Float32Array, fs: number, start: number, end: number, p: SmartCutParams): number[] {
  const N = 1024;
  const H = 256;
  const frames: number[] = [];
  const odf: number[] = [];
  let prev: Float64Array | null = null;
  for (let s = start - N / 2; s < end - N / 2; s += H) {
    const mag = magnitudeSpectrum(x, s, N);
    const lm = new Float64Array(mag.length);
    for (let k = 0; k < mag.length; k++) lm[k] = Math.log1p(1000 * mag[k]);
    let flux = 0;
    if (prev) for (let k = 1; k < lm.length; k++) flux += Math.max(0, lm[k] - prev[k]);
    prev = lm;
    frames.push(s + N / 2);
    odf.push(flux);
  }
  if (odf.length < 5) return [];
  let maxO = 0;
  for (const v of odf) if (v > maxO) maxO = v;
  if (maxO <= 0) return [];
  const sens = Math.min(1, Math.max(0, p.transientSensitivity));
  const k = 3 - 2.6 * sens; // multiplier over the local median
  const floor = maxO * (0.35 - 0.3 * sens);
  const W = 12;
  const minGap = Math.round(((p.minTransientGapMs / 1000) * fs) / H);
  const onsets: number[] = [];
  let last = -1e9;
  for (let i = 1; i < odf.length - 1; i++) {
    if (!(odf[i] > odf[i - 1] && odf[i] >= odf[i + 1])) continue;
    const lo = Math.max(0, i - W), hi = Math.min(odf.length, i + W + 1);
    const win = odf.slice(lo, hi).sort((a, b) => a - b);
    const med = win[Math.floor(win.length / 2)];
    if (odf[i] < Math.max(floor, med * k)) continue;
    if (i - last < minGap) continue;
    last = i;
    const pos = frames[i] - H; // flux peaks just after the hit
    if (pos - start > (p.minClipMs / 1000) * fs) onsets.push(pos);
  }
  return onsets;
}
