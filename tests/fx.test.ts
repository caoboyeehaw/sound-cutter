import { describe, expect, it } from "vitest";
import { lengthOf } from "../src/dsp/audio";
import * as FX from "../src/dsp/fx";
import { makeLoop } from "../src/dsp/edit";
import { RACK_PRESETS, emptyRack, makeDevice, runRack } from "../src/dsp/rack";
import { NOISE_PRESETS, DEFAULT_NOISE, generateNoise } from "../src/dsp/noise";
import { FS, concat, decay, mono, noise, rmsDb, silenceOf, sine } from "./helpers";

const peak = (x: ArrayLike<number>, s = 0, e = x.length) => {
  let p = 0;
  for (let i = s; i < e; i++) p = Math.max(p, Math.abs(x[i]));
  return p;
};
const db = (g: number) => 20 * Math.log10(g);

/** A train of decaying noise hits, like drum or gunshot transients. */
function hits(count = 4, gap = 0.25) {
  const parts: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    const h = decay(noise(gap, 0.9, i + 3), 0.05);
    parts.push(h);
  }
  return concat(...parts);
}

describe("compressor", () => {
  it("turns down a loud tone by roughly the ratio", () => {
    const x = mono(sine(440, 1, 1)); // ~ -3 dBFS rms, 0 dBFS peak
    const r = FX.compressor(x, { ...FX.DEFAULT_COMPRESSOR, threshold: -20, ratio: 4, kneeDb: 0, attackMs: 1, releaseMs: 50 });
    const tail = Math.round(0.5 * FS);
    const outPk = db(peak(r.audio.channels[0], tail));
    expect(outPk).toBeLessThan(-10);
    expect(outPk).toBeGreaterThan(-20);
    expect(r.reductionDb!).toBeGreaterThan(10);
  });

  it("leaves quiet audio untouched", () => {
    const x = mono(sine(440, 0.5, 0.01));
    const r = FX.compressor(x, { ...FX.DEFAULT_COMPRESSOR, threshold: -10 });
    expect(rmsDb(r.audio.channels[0])).toBeCloseTo(rmsDb(x.channels[0]), 1);
  });
});

describe("limiter", () => {
  it("never goes over the ceiling, even with gain pushed in", () => {
    const x = mono(concat(hits(6), sine(80, 0.5, 0.95)));
    for (const ceilingDb of [-0.3, -1, -6]) {
      const r = FX.limiter(x, { ...FX.DEFAULT_LIMITER, inputDb: 12, ceilingDb });
      expect(db(peak(r.audio.channels[0]))).toBeLessThanOrEqual(ceilingDb + 0.01);
    }
  });

  it("makes things louder when you push the input", () => {
    const x = mono(sine(200, 0.5, 0.3));
    const r = FX.limiter(x, { ...FX.DEFAULT_LIMITER, inputDb: 10, ceilingDb: -1 });
    expect(rmsDb(r.audio.channels[0])).toBeGreaterThan(rmsDb(x.channels[0]) + 8);
  });
});

describe("transient shaper", () => {
  const x = mono(hits(4));
  const ratioAtk = (a: Float32Array) => {
    // Energy in the first 5 ms of each hit versus the rest of the hit.
    const gap = Math.round(0.25 * FS), head = Math.round(0.005 * FS);
    let h = 0, t = 0;
    for (let k = 0; k < 4; k++) {
      for (let i = 0; i < gap; i++) {
        const v = a[k * gap + i] ** 2;
        if (i < head) h += v;
        else t += v;
      }
    }
    return 10 * Math.log10(h / t);
  };

  it("more attack raises the start of each hit against its tail", () => {
    const r = FX.transientShaper(x, { ...FX.DEFAULT_TRANSIENT, attack: 80 });
    expect(ratioAtk(r.audio.channels[0])).toBeGreaterThan(ratioAtk(x.channels[0]) + 2);
  });

  it("sustain shortens or lengthens the tails and leaves the hit", () => {
    const late = (a: Float32Array) => rmsDb(a, Math.round(0.35 * FS), Math.round(0.45 * FS));
    const head = (a: Float32Array) => rmsDb(a, Math.round(0.25 * FS), Math.round(0.255 * FS));
    const less = FX.transientShaper(x, { ...FX.DEFAULT_TRANSIENT, sustain: -80 }).audio.channels[0];
    const more = FX.transientShaper(x, { ...FX.DEFAULT_TRANSIENT, sustain: 80 }).audio.channels[0];
    expect(late(less)).toBeLessThan(late(x.channels[0]) - 3);
    expect(late(more)).toBeGreaterThan(late(x.channels[0]) + 3);
    expect(Math.abs(head(less) - head(x.channels[0]))).toBeLessThan(1.5);
  });

  it("at zero it does nothing", () => {
    const r = FX.transientShaper(x, FX.DEFAULT_TRANSIENT);
    expect(rmsDb(r.audio.channels[0])).toBeCloseTo(rmsDb(x.channels[0]), 1);
  });
});

describe("gate, saturator and friends", () => {
  it("gate removes low noise between hits", () => {
    const quiet = noise(0.3, 0.003, 9);
    const loud = sine(200, 0.3, 0.5);
    const x = mono(concat(loud, quiet, loud));
    const r = FX.gate(x, { ...FX.DEFAULT_GATE, threshold: -30, releaseMs: 20, holdMs: 5 });
    const s = Math.round(0.4 * FS), e = Math.round(0.55 * FS);
    expect(rmsDb(r.audio.channels[0], s, e)).toBeLessThan(rmsDb(x.channels[0], s, e) - 30);
    expect(rmsDb(r.audio.channels[0], 1000, 10000)).toBeCloseTo(rmsDb(x.channels[0], 1000, 10000), 0);
  });

  it("every saturator stays finite and bounded", () => {
    const x = mono(sine(110, 0.3, 0.9));
    for (const type of ["soft", "hard", "tube", "tape", "fold"] as const) {
      const r = FX.saturator(x, { ...FX.DEFAULT_SATURATOR, type, driveDb: 18 });
      const ch = r.audio.channels[0];
      expect(ch.every(Number.isFinite)).toBe(true);
      expect(peak(ch)).toBeLessThan(2);
      expect(lengthOf(r.audio)).toBe(lengthOf(x));
    }
  });

  it("reverb and delay leave a tail after the sound stops", () => {
    const x = mono(concat(decay(noise(0.1, 0.8), 0.02), silenceOf(1)));
    for (const r of [FX.reverb(x, { ...FX.DEFAULT_REVERB, mix: 0.5 }), FX.delay(x, { ...FX.DEFAULT_DELAY, mix: 0.5 })]) {
      const s = Math.round(0.35 * FS), e = Math.round(0.8 * FS);
      expect(rmsDb(r.audio.channels[0], s, e)).toBeGreaterThan(-60);
      expect(r.audio.channels.every((c) => c.every(Number.isFinite))).toBe(true);
    }
  });

  it("utility mono-bass and width 0 make the sides silent", () => {
    const l = sine(300, 0.3, 0.5), r = noise(0.3, 0.5);
    const out = FX.utility({ sampleRate: FS, channels: [l, r] }, { ...FX.DEFAULT_UTILITY, width: 0 }).audio;
    let diff = 0;
    for (let i = 0; i < l.length; i++) diff = Math.max(diff, Math.abs(out.channels[0][i] - out.channels[1][i]));
    expect(diff).toBeLessThan(1e-6);
  });

  it("filter cuts the highs", () => {
    const x = mono(sine(8000, 0.3, 0.5));
    const r = FX.filter(x, { ...FX.DEFAULT_FILTER, type: "lowpass", freq: 500 });
    expect(rmsDb(r.audio.channels[0], 2000)).toBeLessThan(rmsDb(x.channels[0], 2000) - 40);
  });
});

describe("rack", () => {
  it("runs devices in order and skips ones that are off", () => {
    const x = mono(sine(440, 0.5, 0.5));
    const rack = emptyRack();
    rack.devices.push(makeDevice("utility", { gainDb: -6 }), { ...makeDevice("utility", { gainDb: -40 }), on: false });
    const r = runRack(rack, x);
    expect(rmsDb(r.audio.channels[0])).toBeCloseTo(rmsDb(x.channels[0]) - 6, 1);
  });

  it("adds the tail only when asked", () => {
    const x = mono(sine(440, 0.5, 0.5));
    const rack = { ...emptyRack(), tailSec: 1, devices: [makeDevice("reverb")] };
    expect(lengthOf(runRack(rack, x).audio)).toBe(lengthOf(x));
    expect(lengthOf(runRack(rack, x, true).audio)).toBe(lengthOf(x) + FS);
  });

  it("every preset produces clean audio under its limiter's ceiling", () => {
    const x = { sampleRate: FS, channels: [hits(3), hits(3).map((v) => v * 0.8)] };
    for (const p of RACK_PRESETS) {
      const r = runRack(p.make(), x, true);
      for (const ch of r.audio.channels) {
        expect(ch.every(Number.isFinite), p.name).toBe(true);
        expect(db(peak(ch)), p.name).toBeLessThanOrEqual(0.01);
      }
    }
  });
});

describe("noise generator", () => {
  const spectrumTilt = (x: Float32Array) => {
    // Energy above 4 kHz minus energy below 500 Hz, with crude one-pole splits.
    let lo = 0, hi = 0, l = 0, h = 0, prev = 0;
    const al = 1 - Math.exp((-2 * Math.PI * 500) / 48000);
    for (let i = 0; i < x.length; i++) {
      l += al * (x[i] - l);
      h = 0.9 * (h + x[i] - prev);
      prev = x[i];
      lo += l * l;
      hi += h * h;
    }
    return 10 * Math.log10(hi / lo);
  };

  it("colours tilt the way they should", () => {
    const tilt = (color: typeof DEFAULT_NOISE.color) => spectrumTilt(generateNoise({ ...DEFAULT_NOISE, color, stereo: false, seconds: 1 }).channels[0]);
    const order = ["brown", "pink", "white", "blue", "violet"].map((c) => tilt(c as typeof DEFAULT_NOISE.color));
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
  });

  it("is repeatable for a seed and hits the requested level", () => {
    const p = { ...DEFAULT_NOISE, seconds: 0.5, levelDb: -6 };
    const a = generateNoise(p), b = generateNoise(p), c = generateNoise({ ...p, seed: 2 });
    expect(a.channels[0]).toEqual(b.channels[0]);
    expect(a.channels[0]).not.toEqual(c.channels[0]);
    expect(db(Math.max(peak(a.channels[0]), peak(a.channels[1])))).toBeCloseTo(-6, 1);
  });

  it("every preset renders the right length and finite audio", () => {
    for (const pr of NOISE_PRESETS) {
      const p = { ...DEFAULT_NOISE, ...pr.params };
      const a = generateNoise(p);
      expect(Math.abs(lengthOf(a) - Math.round(p.seconds * p.sampleRate)), pr.name).toBeLessThanOrEqual(1);
      expect(a.channels.every((c) => c.every(Number.isFinite)), pr.name).toBe(true);
    }
  });

  it("loop presets wrap around without a jump", () => {
    const a = generateNoise({ ...DEFAULT_NOISE, ...NOISE_PRESETS.find((p) => p.name === "Rotor wash (loop)")!.params });
    const ch = a.channels[0];
    const jump = Math.abs(ch[ch.length - 1] - ch[0]);
    let typical = 0;
    for (let i = 1; i < ch.length; i++) typical += Math.abs(ch[i] - ch[i - 1]);
    typical /= ch.length - 1;
    expect(jump).toBeLessThan(typical * 6);
  });
});

describe("makeLoop", () => {
  it("uses audio after the end so the seam matches", () => {
    const x = mono(sine(100, 2, 0.5));
    const s = 1000, e = s + Math.round(0.9 * FS) + 123;
    const loop = makeLoop(x, s, e, 100);
    const ch = loop.channels[0];
    expect(ch.length).toBe(e - s);
    expect(Math.abs(ch[ch.length - 1] - x.channels[0][e - 1])).toBeLessThan(1e-6);
    // Wrapping from the last sample to the first continues the original waveform at `end`.
    expect(Math.abs(ch[0] - x.channels[0][e])).toBeLessThan(0.01);
  });

  it("folds the tail when there is nothing after the range", () => {
    const x = mono(noise(1));
    const loop = makeLoop(x, 0, lengthOf(x), 100);
    const ch = loop.channels[0];
    expect(ch.length).toBe(lengthOf(x) - Math.round(0.1 * FS));
    expect(Math.abs(ch[0] - x.channels[0][ch.length])).toBeLessThan(0.05);
  });
});
