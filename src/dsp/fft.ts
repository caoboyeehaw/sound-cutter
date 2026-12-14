/** In-place iterative radix-2 complex FFT. `re` and `im` must have a power of two length. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const windows = new Map<number, Float64Array>();
export function hann(n: number): Float64Array {
  let w = windows.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    windows.set(n, w);
  }
  return w;
}

/** Magnitude spectrum (n/2 + 1 bins) of a Hann windowed frame starting at `start`. */
export function magnitudeSpectrum(x: ArrayLike<number>, start: number, n: number): Float64Array {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const w = hann(n);
  for (let i = 0; i < n; i++) {
    const idx = start + i;
    re[i] = idx >= 0 && idx < x.length ? x[idx] * w[i] : 0;
  }
  fft(re, im);
  const mag = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
  return mag;
}

/** Average power spectrum in dB over a range, for analyser displays. */
export function averageSpectrumDb(x: Float32Array, start: number, end: number, n = 4096, maxFrames = 64): Float64Array {
  const len = Math.max(0, end - start);
  const hop = Math.max(n / 2, Math.floor(len / maxFrames));
  const acc = new Float64Array(n / 2 + 1);
  let frames = 0;
  for (let s = start; s < end || frames === 0; s += hop) {
    const m = magnitudeSpectrum(x, s, n);
    for (let k = 0; k < acc.length; k++) acc[k] += m[k] * m[k];
    frames++;
    if (s + hop >= end) break;
  }
  const norm = 4 / (n * n); // Hann coherent gain correction (approx.)
  const out = new Float64Array(acc.length);
  for (let k = 0; k < acc.length; k++) out[k] = 10 * Math.log10(Math.max((acc[k] / frames) * norm, 1e-14));
  return out;
}
