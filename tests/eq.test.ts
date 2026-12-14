import { describe, expect, it } from "vitest";
import { magnitude, design } from "../src/dsp/biquad";
import { applyEq, defaultEq, eqResponseDb } from "../src/dsp/eq";
import { FS, mono, rmsDb, sine } from "./helpers";

const db = (x: number) => 20 * Math.log10(x);

describe("biquad design", () => {
  it("peaking filter has the requested gain at its centre and none far away", () => {
    const c = design("peaking", 1000, 1, 6, FS);
    expect(db(magnitude(c, 1000, FS))).toBeCloseTo(6, 2);
    expect(Math.abs(db(magnitude(c, 20, FS)))).toBeLessThan(0.1);
  });

  it("butterworth low pass is -3 dB at cutoff", () => {
    const c = design("lowpass", 2000, Math.SQRT1_2, 0, FS);
    expect(db(magnitude(c, 2000, FS))).toBeCloseTo(-3.01, 1);
  });

  it("shelves reach their gain on the shelf side", () => {
    expect(db(magnitude(design("lowshelf", 200, 0.71, -9, FS), 20, FS))).toBeCloseTo(-9, 0);
    expect(db(magnitude(design("highshelf", 4000, 0.71, 5, FS), 18000, FS))).toBeCloseTo(5, 0);
  });
});

describe("parametric eq", () => {
  it("is flat when every band is off", () => {
    const r = eqResponseDb(defaultEq(), [50, 500, 5000, 15000], FS);
    for (const v of r) expect(Math.abs(v)).toBeLessThan(1e-9);
  });

  it("cut slopes get steeper with the slope setting", () => {
    const at = (slope: 12 | 24 | 48) => {
      const eq = defaultEq();
      eq.bands[0] = { ...eq.bands[0], enabled: true, type: "lowCut", freq: 1000, q: 0.71, slope };
      return eqResponseDb(eq, [250], FS)[0]; // two octaves below
    };
    expect(at(12)).toBeLessThan(-20);
    expect(at(24)).toBeLessThan(-44);
    expect(at(48)).toBeLessThan(-90);
  });

  it("processing matches the drawn response", () => {
    const eq = defaultEq();
    eq.bands[3] = { ...eq.bands[3], enabled: true, type: "bell", freq: 1000, gain: -12, q: 2 };
    eq.outputGain = 3;
    const input = sine(1000, 0.5, 0.25);
    const out = applyEq(mono(input), eq).channels[0];
    const measured = rmsDb(out, 4000) - rmsDb(input, 4000);
    expect(measured).toBeCloseTo(eqResponseDb(eq, [1000], FS)[0], 1);
    expect(measured).toBeCloseTo(-9, 1);
  });
});
