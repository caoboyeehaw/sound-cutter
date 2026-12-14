import { describe, expect, it } from "vitest";
import { extractFeatures, noteName } from "../src/dsp/analysis";
import { baseName, classify, numberNames } from "../src/dsp/classify";
import { DEFAULT_SMART_CUT, smartCut } from "../src/dsp/smartcut";
import { FS, concat, decay, mono, noise, silenceOf, sine } from "./helpers";

describe("smart cut", () => {
  it("finds sounds separated by silence", () => {
    const x = concat(silenceOf(0.2), decay(noise(0.3, 0.8, 1), 0.05), silenceOf(0.5), decay(noise(0.4, 0.5, 2), 0.08), silenceOf(0.5), sine(500, 0.3, 0.3), silenceOf(0.3));
    const regions = smartCut(mono(x), { ...DEFAULT_SMART_CUT, splitOnTransients: false });
    expect(regions.length).toBe(3);
    expect(regions[0].start / FS).toBeCloseTo(0.2, 1);
    expect(regions[1].start / FS).toBeCloseTo(1.0, 1);
    expect(regions[2].start / FS).toBeCloseTo(1.9, 1);
    for (let i = 1; i < regions.length; i++) expect(regions[i].start).toBeGreaterThanOrEqual(regions[i - 1].end);
  });

  it("splits hits that ring into each other when transient splitting is on", () => {
    const hit = (seed: number) => decay(noise(0.25, 0.9, seed), 0.06);
    // Second hit starts while the first still rings (no silence gap).
    const x = concat(silenceOf(0.1), hit(3), hit(4), hit(5), silenceOf(0.4));
    const off = smartCut(mono(x), { ...DEFAULT_SMART_CUT, splitOnTransients: false });
    expect(off.length).toBe(1);
    const on = smartCut(mono(x), DEFAULT_SMART_CUT);
    expect(on.length).toBe(3);
    expect(on[1].start / FS).toBeCloseTo(0.35, 1);
    expect(on[2].start / FS).toBeCloseTo(0.6, 1);
  });

  it("returns nothing for silence", () => {
    expect(smartCut(mono(silenceOf(1)))).toEqual([]);
  });

  it("drops clips shorter than the minimum", () => {
    const x = concat(silenceOf(0.2), noise(0.01, 0.5), silenceOf(0.5), noise(0.3, 0.5), silenceOf(0.2));
    const regions = smartCut(mono(x), { ...DEFAULT_SMART_CUT, minClipMs: 50, postRollMs: 0, preRollMs: 0, splitOnTransients: false });
    expect(regions.length).toBe(1);
  });
});

describe("classification", () => {
  const label = (x: Float32Array) => classify(extractFeatures(mono(x), 0, x.length));

  it("names a steady sine as a tone with its note", () => {
    const c = label(sine(440, 1, 0.5));
    expect(c.label).toBe("tone");
    expect(c.note).toBe("A4");
  });

  it("names a plucked tone as a pluck", () => {
    expect(label(decay(sine(220, 0.6, 0.8), 0.08)).label).toBe("pluck");
  });

  it("names a short bright burst as a click", () => {
    expect(label(decay(noise(0.04, 0.9, 9), 0.005)).label).toBe("click");
  });

  it("names a decaying noise burst as a percussive hit", () => {
    expect(["impact", "hit", "boom"]).toContain(label(decay(noise(0.6, 0.9, 11), 0.05)).label);
  });

  it("names a slow swelling noise as a whoosh or riser", () => {
    const n = noise(1.5, 0.8, 12);
    const swell = n.map((v, i) => v * Math.sin((Math.PI * i) / n.length) ** 2);
    expect(["whoosh", "riser", "downer"]).toContain(label(swell).label);
  });

  it("builds unique, file safe names", () => {
    const c = label(sine(277.18, 1, 0.5));
    expect(baseName(c, "My Synth!")).toBe(`my-synth_tone_cs4_${c.brightness}`);
    expect(numberNames(["a", "b", "a"])).toEqual(["a_01", "b_01", "a_02"]);
  });

  it("note names", () => {
    expect(noteName(440)).toBe("A4");
    expect(noteName(261.63)).toBe("C4");
  });
});
