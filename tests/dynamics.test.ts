import { describe, expect, it } from "vitest";
import { DEFAULT_DYNAMICS, compress, staticCurve } from "../src/dsp/dynamics";
import { applyMultiband, defaultMultiband, splitBands } from "../src/dsp/multiband";
import { FS, mono, rmsDb, sine } from "./helpers";

describe("dynamics static curve", () => {
  const p = { ...DEFAULT_DYNAMICS, aboveThreshold: -20, aboveRatio: 4, kneeDb: 0, belowRatio: 1 };

  it("leaves levels under the threshold alone", () => {
    expect(staticCurve(-30, p)).toBeCloseTo(-30, 6);
  });

  it("compresses above the threshold by the ratio", () => {
    expect(staticCurve(-8, p)).toBeCloseTo(-17, 6);
  });

  it("soft knee is continuous", () => {
    const k = { ...p, kneeDb: 10 };
    expect(staticCurve(-25, k)).toBeCloseTo(-25, 6);
    expect(staticCurve(-15, k)).toBeCloseTo(-20 + 5 / 4, 6);
    expect(staticCurve(-20, k)).toBeLessThan(-20);
  });

  it("lifts quiet signals with upward compression, capped", () => {
    const u = { ...p, belowThreshold: -40, belowRatio: 2, maxUpwardDb: 12 };
    expect(staticCurve(-50, u)).toBeCloseTo(-45, 6);
    expect(staticCurve(-80, u)).toBeCloseTo(-68, 6);
  });
});

describe("compressor", () => {
  it("reduces a loud steady tone by the expected amount", () => {
    const p = { ...DEFAULT_DYNAMICS, aboveThreshold: -20, aboveRatio: 4, kneeDb: 0, attackMs: 1, releaseMs: 50 };
    const x = sine(1000, 1, 1); // peak 0 dBFS
    const { channels, maxReductionDb } = compress([x], FS, p);
    // Steady state, peak detector sees ~0 dB: expect about 15 dB reduction.
    const red = rmsDb(x, FS / 2) - rmsDb(channels[0], FS / 2);
    expect(red).toBeGreaterThan(13);
    expect(red).toBeLessThan(16);
    expect(maxReductionDb).toBeGreaterThan(13);
  });
});

describe("multiband", () => {
  it("bands sum back to a flat response", () => {
    for (const f of [60, 200, 900, 2500, 8000]) {
      const x = sine(f, 0.5, 0.5);
      const [l, m, h] = splitBands(x, 200, 2500, FS);
      const sum = x.map((_, i) => l[i] + m[i] + h[i]);
      expect(Math.abs(rmsDb(sum, 8000) - rmsDb(x, 8000))).toBeLessThan(0.05);
    }
  });

  it("is transparent with neutral settings", () => {
    const x = sine(440, 0.5, 0.5);
    const { audio } = applyMultiband(mono(x), defaultMultiband());
    expect(Math.abs(rmsDb(audio.channels[0], 8000) - rmsDb(x, 8000))).toBeLessThan(0.05);
  });

  it("solo plays only the soloed band", () => {
    const s = defaultMultiband();
    s.bands[2].solo = true;
    const low = applyMultiband(mono(sine(60, 0.5, 0.5)), s).audio.channels[0];
    expect(rmsDb(low, 8000)).toBeLessThan(-40);
  });

  it("compresses only the band that holds the loud content", () => {
    const s = defaultMultiband();
    s.bands[0] = { ...s.bands[0], aboveThreshold: -30, aboveRatio: 10, kneeDb: 0, attackMs: 1 };
    const lowTone = sine(60, 1, 0.8);
    const highTone = sine(6000, 1, 0.8);
    const lowOut = applyMultiband(mono(lowTone), s).audio.channels[0];
    const highOut = applyMultiband(mono(highTone), s).audio.channels[0];
    expect(rmsDb(lowTone, FS / 2) - rmsDb(lowOut, FS / 2)).toBeGreaterThan(15);
    expect(Math.abs(rmsDb(highTone, FS / 2) - rmsDb(highOut, FS / 2))).toBeLessThan(0.2);
  });
});
