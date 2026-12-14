import { Features, noteName } from "./analysis";

export type SoundLabel =
  | "click"
  | "thud"
  | "impact"
  | "boom"
  | "hit"
  | "pluck"
  | "tone"
  | "whoosh"
  | "riser"
  | "downer"
  | "noise"
  | "rumble"
  | "texture";

export interface Classification {
  label: SoundLabel;
  brightness: "dark" | "mid" | "bright";
  length: "short" | "medium" | "long";
  note: string; // e.g. "A4" for pitched sounds, else ""
  tags: string[];
}

/** Rule-based description of a clip from its features. */
export function classify(f: Features): Classification {
  const brightness = f.centroid < 900 ? "dark" : f.centroid > 3500 ? "bright" : "mid";
  const length = f.duration < 0.25 ? "short" : f.duration > 2 ? "long" : "medium";
  const pitched = f.pitchClarity > 0.85 && f.flatness < 0.12 && f.pitchHz > 40;
  const note = pitched ? noteName(f.pitchHz) : "";
  const fastAttack = f.attackMs < 20;
  const noisy = f.flatness > 0.25;

  let label: SoundLabel;
  if (f.duration < 0.12 && !pitched) {
    label = f.centroid > 1500 ? "click" : "thud";
  } else if (pitched) {
    label = fastAttack && f.decayMs < 700 ? "pluck" : "tone";
  } else if (!fastAttack && f.attackMs > 80 && (noisy || f.flatness > 0.12)) {
    if (f.centroidSlope > 0.6 && f.loudnessSlope > 3) label = "riser";
    else if (f.centroidSlope < -0.6 && f.loudnessSlope < -3) label = "downer";
    else label = "whoosh";
  } else if (fastAttack && f.crestDb > 9) {
    if (f.lowRatio > 0.5 || f.centroid < 250) label = "boom";
    else if (f.centroid < 1500) label = "impact";
    else label = "hit";
  } else if (f.lowRatio > 0.6 || f.centroid < 200) {
    label = "rumble";
  } else if (noisy) {
    label = "noise";
  } else {
    label = "texture";
  }

  const tags = [label, brightness, length];
  if (note) tags.push(note);
  if (fastAttack) tags.push("transient");
  if (noisy) tags.push("noisy");
  return { label, brightness, length, note, tags };
}

/** File system friendly base name, e.g. "door_impact_dark". */
export function baseName(c: Classification, prefix = ""): string {
  const parts = [prefix, c.label, c.note, c.brightness].filter(Boolean).map(sanitizePart);
  return parts.join("_");
}

export function sanitizePart(s: string): string {
  return s
    .trim()
    .replace(/#/g, "s")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

/** Append 01, 02 ... to names so every clip name is unique. */
export function numberNames(bases: string[]): string[] {
  const totals = new Map<string, number>();
  for (const b of bases) totals.set(b, (totals.get(b) ?? 0) + 1);
  const counters = new Map<string, number>();
  return bases.map((b) => {
    const i = (counters.get(b) ?? 0) + 1;
    counters.set(b, i);
    const width = Math.max(2, String(totals.get(b)).length);
    return `${b}_${String(i).padStart(width, "0")}`;
  });
}
