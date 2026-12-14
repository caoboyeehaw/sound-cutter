import { AudioData, clampRange, createAudio, dbToGain, lengthOf, measure } from "./audio";

/** Copy of samples [start, end). */
export function slice(a: AudioData, start: number, end: number): AudioData {
  [start, end] = clampRange(a, start, end);
  return { sampleRate: a.sampleRate, channels: a.channels.map((c) => c.slice(start, end)) };
}

/** Remove samples [start, end) and close the gap. */
export function deleteRange(a: AudioData, start: number, end: number): AudioData {
  [start, end] = clampRange(a, start, end);
  const n = lengthOf(a);
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c) => {
      const o = new Float32Array(n - (end - start));
      o.set(c.subarray(0, start), 0);
      o.set(c.subarray(end), start);
      return o;
    }),
  };
}

/** Keep only [start, end). */
export const crop = slice;

/** Insert `b` at sample `at`, matching channel count and sample rate. */
export function insert(a: AudioData, at: number, b: AudioData): AudioData {
  const src = conform(b, a.sampleRate, a.channels.length);
  const n = lengthOf(a);
  const m = lengthOf(src);
  at = Math.max(0, Math.min(n, Math.round(at)));
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c, ci) => {
      const o = new Float32Array(n + m);
      o.set(c.subarray(0, at), 0);
      o.set(src.channels[ci], at);
      o.set(c.subarray(at), at + m);
      return o;
    }),
  };
}

/** Replace [start, end) with `b` (which may have a different length). */
export function replaceRange(a: AudioData, start: number, end: number, b: AudioData): AudioData {
  [start, end] = clampRange(a, start, end);
  return insert(deleteRange(a, start, end), start, b);
}

/** Apply a function that maps a slice to a new slice (same or other length) over a range. */
export function mapRange(a: AudioData, start: number, end: number, fn: (part: AudioData) => AudioData): AudioData {
  [start, end] = clampRange(a, start, end);
  return replaceRange(a, start, end, fn(slice(a, start, end)));
}

function mapSamples(a: AudioData, start: number, end: number, fn: (v: number, i: number, len: number, ch: number) => number): AudioData {
  [start, end] = clampRange(a, start, end);
  const len = end - start;
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c, ci) => {
      const o = new Float32Array(c);
      for (let i = 0; i < len; i++) o[start + i] = fn(c[start + i], i, len, ci);
      return o;
    }),
  };
}

export function silence(a: AudioData, start: number, end: number): AudioData {
  return mapSamples(a, start, end, () => 0);
}

export function gain(a: AudioData, start: number, end: number, db: number): AudioData {
  const g = dbToGain(db);
  return mapSamples(a, start, end, (v) => v * g);
}

/** Scale a range so its peak hits `targetDb` dBFS. */
export function normalize(a: AudioData, start: number, end: number, targetDb = -0.3): AudioData {
  const { peak } = measure(a, start, end);
  if (peak <= 0) return a;
  const g = dbToGain(targetDb) / peak;
  return mapSamples(a, start, end, (v) => v * g);
}

export type FadeCurve = "linear" | "exponential" | "logarithmic" | "scurve";

export function fadeShape(t: number, curve: FadeCurve): number {
  t = Math.min(1, Math.max(0, t));
  switch (curve) {
    case "linear":
      return t;
    case "exponential":
      return t * t * t;
    case "logarithmic":
      return 1 - (1 - t) ** 3;
    case "scurve":
      return 0.5 - 0.5 * Math.cos(Math.PI * t);
  }
}

export function fadeIn(a: AudioData, start: number, end: number, curve: FadeCurve = "scurve"): AudioData {
  return mapSamples(a, start, end, (v, i, len) => v * fadeShape(len > 1 ? i / (len - 1) : 1, curve));
}

export function fadeOut(a: AudioData, start: number, end: number, curve: FadeCurve = "scurve"): AudioData {
  return mapSamples(a, start, end, (v, i, len) => v * fadeShape(len > 1 ? 1 - i / (len - 1) : 0, curve));
}

export function reverse(a: AudioData, start: number, end: number): AudioData {
  [start, end] = clampRange(a, start, end);
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c) => {
      const o = new Float32Array(c);
      o.subarray(start, end).reverse();
      return o;
    }),
  };
}

export function invert(a: AudioData, start: number, end: number): AudioData {
  return mapSamples(a, start, end, (v) => -v);
}

/** Subtract each channel's mean over the range. */
export function removeDC(a: AudioData, start: number, end: number): AudioData {
  [start, end] = clampRange(a, start, end);
  const means = a.channels.map((c) => {
    let s = 0;
    for (let i = start; i < end; i++) s += c[i];
    return end > start ? s / (end - start) : 0;
  });
  return mapSamples(a, start, end, (v, _i, _l, ch) => v - means[ch]);
}

export function toMono(a: AudioData): AudioData {
  const n = lengthOf(a);
  const o = new Float32Array(n);
  for (const c of a.channels) for (let i = 0; i < n; i++) o[i] += c[i] / a.channels.length;
  return { sampleRate: a.sampleRate, channels: [o] };
}

export function toStereo(a: AudioData): AudioData {
  if (a.channels.length >= 2) return { sampleRate: a.sampleRate, channels: a.channels.slice(0, 2).map((c) => new Float32Array(c)) };
  return { sampleRate: a.sampleRate, channels: [new Float32Array(a.channels[0]), new Float32Array(a.channels[0])] };
}

/** Swap left and right. */
export function swapChannels(a: AudioData): AudioData {
  if (a.channels.length < 2) return a;
  return { sampleRate: a.sampleRate, channels: [new Float32Array(a.channels[1]), new Float32Array(a.channels[0]), ...a.channels.slice(2)] };
}

/** Cubic (Catmull-Rom) resampling of every channel by a speed ratio (2 = twice as fast). */
export function resampleBy(a: AudioData, ratio: number): AudioData {
  const n = lengthOf(a);
  const m = Math.max(1, Math.round(n / ratio));
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c) => {
      const o = new Float32Array(m);
      const at = (i: number) => c[Math.min(n - 1, Math.max(0, i))];
      for (let j = 0; j < m; j++) {
        const x = j * ratio;
        const i = Math.floor(x);
        const t = x - i;
        const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
        o[j] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
      }
      return o;
    }),
  };
}

/** Tape style pitch change: pitch and length change together. */
export function varispeed(a: AudioData, start: number, end: number, semitones: number): AudioData {
  const ratio = Math.pow(2, semitones / 12);
  return mapRange(a, start, end, (part) => resampleBy(part, ratio));
}

/** Change the sample rate while keeping pitch and duration. */
export function convertSampleRate(a: AudioData, rate: number): AudioData {
  if (rate === a.sampleRate) return a;
  const r = resampleBy(a, a.sampleRate / rate);
  return { sampleRate: rate, channels: r.channels };
}

/** Match a buffer to a sample rate and channel count (for pasting between files). */
export function conform(b: AudioData, rate: number, numChannels: number): AudioData {
  let x = convertSampleRate(b, rate);
  if (x.channels.length === numChannels) return x;
  if (numChannels === 1) return toMono(x);
  const out = createAudio(rate, numChannels, lengthOf(x));
  for (let c = 0; c < numChannels; c++) out.channels[c].set(x.channels[Math.min(c, x.channels.length - 1)]);
  return out;
}

/** Range [start, end) that holds audio louder than `thresholdDb` (absolute dBFS), padded by `keepMs`. */
export function audibleRange(a: AudioData, thresholdDb = -60, keepMs = 5): [number, number] {
  const n = lengthOf(a);
  const thr = dbToGain(thresholdDb);
  const loud = (i: number) => a.channels.some((c) => Math.abs(c[i]) > thr);
  let s = 0;
  while (s < n && !loud(s)) s++;
  let e = n;
  while (e > s && !loud(e - 1)) e--;
  if (s >= e) return [0, 0];
  const keep = Math.round((keepMs / 1000) * a.sampleRate);
  return [Math.max(0, s - keep), Math.min(n, e + keep)];
}

/** Remove leading and trailing audio quieter than `thresholdDb` (absolute dBFS). */
export function trimSilence(a: AudioData, thresholdDb = -60, keepMs = 5): AudioData {
  const [s, e] = audibleRange(a, thresholdDb, keepMs);
  return slice(a, s, e);
}

/** Short fades on both ends so a cut clip never starts or stops with a click. */
export function declick(a: AudioData, ms = 2): AudioData {
  const n = lengthOf(a);
  const k = Math.min(Math.floor(n / 2), Math.round((ms / 1000) * a.sampleRate));
  if (k < 2) return a;
  return fadeOut(fadeIn(a, 0, k, "linear"), n - k, n, "linear");
}

/**
 * Turn the range [start, end) into a seamless loop: the audio just after `end` (or, if there isn't enough,
 * the last `crossfadeMs` of the range) is faded into the head with an equal-power crossfade.
 * Returns only the loop, ready to repeat without a click.
 */
export function makeLoop(a: AudioData, start: number, end: number, crossfadeMs = 150): AudioData {
  const n = lengthOf(a);
  start = Math.max(0, Math.min(n, start));
  end = Math.max(start, Math.min(n, end));
  const len = end - start;
  let x = Math.round((crossfadeMs / 1000) * a.sampleRate);
  if (len < 4) return slice(a, start, end);
  const after = n - end;
  if (after >= x && x <= len / 2) {
    // Use the audio after the loop: the loop keeps its full length.
    const out = slice(a, start, end);
    for (let c = 0; c < out.channels.length; c++) {
      const src = a.channels[c];
      const ch = out.channels[c];
      for (let i = 0; i < x; i++) {
        const t = (i + 0.5) / x;
        ch[i] = src[start + i] * Math.sin((t * Math.PI) / 2) + src[end + i] * Math.cos((t * Math.PI) / 2);
      }
    }
    return out;
  }
  // Not enough audio after the end: fold the loop's own tail onto its head (the loop gets shorter by x).
  x = Math.min(x, Math.floor(len / 2));
  const outLen = len - x;
  const out = createAudio(a.sampleRate, a.channels.length, outLen);
  for (let c = 0; c < out.channels.length; c++) {
    const src = a.channels[c];
    const ch = out.channels[c];
    for (let i = 0; i < x; i++) {
      const t = (i + 0.5) / x;
      ch[i] = src[start + i] * Math.sin((t * Math.PI) / 2) + src[start + outLen + i] * Math.cos((t * Math.PI) / 2);
    }
    ch.set(src.subarray(start + x, start + outLen), x);
  }
  return out;
}
