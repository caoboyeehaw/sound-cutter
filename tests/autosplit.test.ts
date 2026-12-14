import { describe, expect, it } from "vitest";
import { folderNameFor, joinPath, linksInText, planSplit, stemOf } from "../src/autosplit";
import { DEFAULT_SMART_CUT } from "../src/dsp/smartcut";
import { concat, decay, mono, noise, silenceOf, sine } from "./helpers";

describe("auto split", () => {
  it("finds links in dropped and pasted text", () => {
    expect(linksInText("https://example.com/a.mp3")).toEqual(["https://example.com/a.mp3"]);
    expect(linksInText("# comment\r\nhttps://a.com/x.wav\r\nhttps://b.org/page")).toEqual(["https://a.com/x.wav", "https://b.org/page"]);
    expect(linksInText("see <https://a.com/x.wav>, and (http://b.org/y).")).toEqual(["https://a.com/x.wav", "http://b.org/y"]);
    expect(linksInText("https://a.com/x https://a.com/x")).toEqual(["https://a.com/x"]);
    expect(linksInText("just words, ftp://nope.com and file:///etc/passwd")).toEqual([]);
    expect(linksInText("")).toEqual([]);
  });

  it("makes safe folder names and joins paths", () => {
    expect(stemOf("Big Hits (1).mp3")).toBe("Big Hits (1)");
    expect(folderNameFor("Big Hits (1).mp3")).toBe("big-hits-1");
    expect(folderNameFor("../../.mp3")).toBe("audio");
    expect(folderNameFor("...mp3")).toBe("audio");
    expect(folderNameFor(".hidden.wav")).toBe("hidden");
    expect(folderNameFor("???.wav")).toBe("audio");
    expect(joinPath("/home/me/Sounds/", "hits")).toBe("/home/me/Sounds/hits");
    expect(joinPath("C:\\Users\\me\\Sounds", "hits")).toBe("C:\\Users\\me\\Sounds\\hits");
  });

  it("plans one clip per sound, named after the source", () => {
    const x = concat(silenceOf(0.2), decay(noise(0.3, 0.8, 1), 0.05), silenceOf(0.5), decay(noise(0.4, 0.5, 2), 0.08), silenceOf(0.5), sine(500, 0.3, 0.3), silenceOf(0.3));
    const plan = planSplit(mono(x), "Door Hits.mp3", DEFAULT_SMART_CUT);
    expect(plan.folder).toBe("door-hits");
    expect(plan.clips.length).toBe(3);
    for (const c of plan.clips) expect(c.name.startsWith("door-hits_")).toBe(true);
    expect(new Set(plan.clips.map((c) => c.name)).size).toBe(3);
  });

  it("plans nothing for silence", () => {
    expect(planSplit(mono(silenceOf(1)), "quiet.wav", DEFAULT_SMART_CUT).clips).toEqual([]);
  });
});
