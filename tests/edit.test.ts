import { describe, expect, it } from "vitest";
import { lengthOf, measure } from "../src/dsp/audio";
import { conform, declick, deleteRange, fadeIn, insert, normalize, reverse, slice, trimSilence, varispeed } from "../src/dsp/edit";
import { FS, concat, mono, sine, silenceOf } from "./helpers";

const ramp = (n: number) => mono(Float32Array.from({ length: n }, (_, i) => i / n));

describe("edit operations", () => {
  it("slice, delete and insert keep samples in order", () => {
    const a = ramp(100);
    const s = slice(a, 10, 20);
    expect(lengthOf(s)).toBe(10);
    expect(s.channels[0][0]).toBeCloseTo(0.1);
    const d = deleteRange(a, 10, 20);
    expect(lengthOf(d)).toBe(90);
    expect(d.channels[0][10]).toBeCloseTo(0.2);
    const back = insert(d, 10, s);
    expect(Array.from(back.channels[0])).toEqual(Array.from(a.channels[0]));
  });

  it("normalize hits the target peak", () => {
    const n = normalize(mono(sine(100, 0.2, 0.1)), 0, FS, -1);
    expect(measure(n).peakDb).toBeCloseTo(-1, 2);
  });

  it("fades start at zero", () => {
    const f = fadeIn(mono(new Float32Array(100).fill(1)), 0, 50);
    expect(f.channels[0][0]).toBe(0);
    expect(f.channels[0][49]).toBeCloseTo(1);
    expect(f.channels[0][99]).toBe(1);
  });

  it("reverse only touches the range", () => {
    const r = reverse(ramp(10), 2, 5);
    expect(Array.from(r.channels[0].slice(0, 6)).map((v) => +v.toFixed(1))).toEqual([0, 0.1, 0.4, 0.3, 0.2, 0.5]);
  });

  it("varispeed up an octave halves the length", () => {
    const v = varispeed(mono(sine(100, 1)), 0, FS, 12);
    expect(lengthOf(v)).toBe(FS / 2);
  });

  it("conform converts rate and channels", () => {
    const c = conform(mono(sine(100, 1, 0.5, 48000), 48000), 44100, 2);
    expect(c.channels.length).toBe(2);
    expect(lengthOf(c)).toBe(44100);
  });

  it("trims leading and trailing silence", () => {
    const t = trimSilence(mono(concat(silenceOf(0.5), sine(200, 0.25), silenceOf(0.5))), -60, 0);
    expect(lengthOf(t) / FS).toBeCloseTo(0.25, 2);
  });

  it("declick zeroes the ends", () => {
    const d = declick(mono(new Float32Array(1000).fill(0.5)));
    expect(d.channels[0][0]).toBe(0);
    expect(d.channels[0][999]).toBe(0);
    expect(d.channels[0][500]).toBe(0.5);
  });
});

import { cropClips, shiftClips } from "../src/clips";
import type { Clip } from "../src/types";

describe("clip bookkeeping", () => {
  const clip = (start: number, end: number): Clip => ({ id: `${start}`, start, end, name: "c", label: "hit", tags: [], checked: true });

  it("moves clips after a deleted range and drops clips inside it", () => {
    const out = shiftClips([clip(0, 100), clip(200, 300), clip(500, 600)], 150, 200, 0);
    expect(out.map((c) => [c.start, c.end])).toEqual([[0, 100], [300, 400]]);
  });

  it("stretches a clip that contains an insertion", () => {
    const out = shiftClips([clip(100, 300)], 200, 0, 50);
    expect([out[0].start, out[0].end]).toEqual([100, 350]);
  });

  it("scales clips inside a time stretched range", () => {
    const out = shiftClips([clip(100, 200)], 0, 400, 200);
    expect([out[0].start, out[0].end]).toEqual([50, 100]);
  });

  it("crops clips to a range", () => {
    const out = cropClips([clip(0, 100), clip(150, 400)], 200, 500);
    expect(out.map((c) => [c.start, c.end])).toEqual([[0, 200]]);
  });
});
