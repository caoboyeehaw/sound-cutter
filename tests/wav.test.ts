import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav, isWav } from "../src/dsp/wav";
import { FS, sine } from "./helpers";

describe("wav", () => {
  const audio = { sampleRate: FS, channels: [sine(440, 0.1, 0.8), sine(660, 0.1, -0.4)] };

  for (const [fmt, tol] of [["pcm16", 1 / 20000], ["pcm24", 1 / 8000000], ["float32", 1e-7]] as const) {
    it(`round trips ${fmt}`, () => {
      const bytes = encodeWav(audio, fmt);
      expect(isWav(bytes)).toBe(true);
      const back = decodeWav(bytes);
      expect(back.sampleRate).toBe(FS);
      expect(back.channels.length).toBe(2);
      expect(back.channels[0].length).toBe(audio.channels[0].length);
      for (let c = 0; c < 2; c++)
        for (let i = 0; i < back.channels[c].length; i += 37) expect(Math.abs(back.channels[c][i] - audio.channels[c][i])).toBeLessThan(tol);
    });
  }

  it("clips integer formats instead of wrapping", () => {
    const loud = { sampleRate: FS, channels: [Float32Array.from([1.5, -1.5, 0.25])] };
    const back = decodeWav(encodeWav(loud, "pcm16"));
    expect(back.channels[0][0]).toBeCloseTo(1, 3);
    expect(back.channels[0][1]).toBeCloseTo(-1, 3);
    expect(back.channels[0][2]).toBeCloseTo(0.25, 3);
  });

  it("rejects files that are not WAV", () => {
    expect(() => decodeWav(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toThrow();
  });
});
