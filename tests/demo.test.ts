import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clipsFromRegions } from "../src/clips";
import { DEFAULT_SMART_CUT, smartCut } from "../src/dsp/smartcut";
import { decodeWav } from "../src/dsp/wav";

describe("demo file end to end", () => {
  it("cuts the demo strip into its sounds and names them", () => {
    const out = join(mkdtempSync(join(tmpdir(), "sc-")), "demo.wav");
    execFileSync("node", ["scripts/make-demo-wav.mjs", out]);
    const audio = decodeWav(readFileSync(out));
    const clips = clipsFromRegions(audio, smartCut(audio, DEFAULT_SMART_CUT), "demo");
    const labels = clips.map((c) => c.label);
    expect(clips.length).toBe(9);
    expect(labels[1]).toBe("click");
    expect(labels).toContain("whoosh");
    expect(labels).toContain("riser");
    expect(labels[0]).toBe("boom");
    expect(labels.filter((l) => l === "hit").length).toBe(3);
    expect(clips.some((c) => c.name.includes("e4"))).toBe(true);
    expect(clips.some((c) => c.name.includes("a4"))).toBe(true);
  });
});
