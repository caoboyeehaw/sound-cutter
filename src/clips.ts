import type { AudioData } from "./dsp/audio";
import { extractFeatures } from "./dsp/analysis";
import { baseName, classify, numberNames } from "./dsp/classify";
import type { Region } from "./dsp/smartcut";
import { Clip, uid } from "./types";

/** Turn detected regions into named clips. */
export function clipsFromRegions(audio: AudioData, regions: Region[], prefix: string): Clip[] {
  const described = regions.map((r) => {
    const c = classify(extractFeatures(audio, r.start, r.end));
    return { r, c, base: baseName(c, prefix) };
  });
  const names = numberNames(described.map((d) => d.base));
  return described.map((d, i) => ({ id: uid(), start: d.r.start, end: d.r.end, name: names[i], label: d.c.label, tags: d.c.tags, checked: true }));
}

/** Re-describe one clip (after its edges move). */
export function relabel(audio: AudioData, clip: Clip, prefix: string): Clip {
  const c = classify(extractFeatures(audio, clip.start, clip.end));
  return { ...clip, label: c.label, tags: c.tags, name: baseName(c, prefix) };
}

/** Give clips unique names, keeping names that are already unique. */
export function uniqueNames(clips: Clip[]): Clip[] {
  const seen = new Map<string, number>();
  return clips.map((c) => {
    const n = seen.get(c.name) ?? 0;
    seen.set(c.name, n + 1);
    return n === 0 ? c : { ...c, name: `${c.name}-${n + 1}` };
  });
}

/**
 * Move clip boundaries after an edit replaced [at, at + removed) with `inserted` samples.
 * Positions inside the edited range are scaled into the new range; clips that shrink to
 * almost nothing are dropped.
 */
export function shiftClips(clips: Clip[], at: number, removed: number, inserted: number): Clip[] {
  const end = at + removed;
  const map = (pos: number) => {
    if (pos < at) return pos;
    if (pos >= end) return pos + inserted - removed;
    return at + Math.round(((pos - at) * inserted) / Math.max(1, removed));
  };
  return clips
    .map((c) => ({ ...c, start: map(c.start), end: c.end === end && removed > 0 ? at + inserted : map(c.end) }))
    .filter((c) => c.end - c.start > 16);
}

/** Keep only clips inside [start, end) and move them to the new origin. */
export function cropClips(clips: Clip[], start: number, end: number): Clip[] {
  return clips
    .map((c) => ({ ...c, start: Math.max(c.start, start) - start, end: Math.min(c.end, end) - start }))
    .filter((c) => c.end - c.start > 16);
}

export const LABEL_COLORS: Record<string, string> = {
  click: "#f4d35e",
  thud: "#c08552",
  impact: "#ff7b54",
  boom: "#e63946",
  hit: "#ff9f1c",
  pluck: "#7bd389",
  tone: "#4ecdc4",
  whoosh: "#a28bfe",
  riser: "#c77dff",
  downer: "#7b6cf6",
  noise: "#9aa5b1",
  rumble: "#8d6e63",
  texture: "#5fa8d3",
  manual: "#e0e0e0",
};
