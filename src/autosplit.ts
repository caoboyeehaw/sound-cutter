/**
 * Drop a link and get a folder of separate sounds: the pulled audio is decoded, cut into
 * separate sounds with the Smart cut settings, and each sound is written as its own WAV file
 * in a sub-folder named after the source file.
 */
import { clipsFromRegions } from "./clips";
import type { AudioData } from "./dsp/audio";
import { sanitizePart } from "./dsp/classify";
import { SmartCutParams, smartCut } from "./dsp/smartcut";
import type { Clip } from "./types";

export interface AutoSplitOptions {
  /** Split pulled audio into separate sounds and save them. */
  enabled: boolean;
  /** Folder the sounds go in. Each source file gets a sub-folder. */
  folder: string;
  /** Also save the whole source, converted to WAV, next to its sounds. */
  saveFull: boolean;
  /** Open each source in the editor with its sounds marked. */
  openInEditor: boolean;
}

export const DEFAULT_AUTO_SPLIT: AutoSplitOptions = { enabled: true, folder: "", saveFull: true, openInEditor: true };

const KEY = "sound-cutter.autosplit";

export function loadAutoSplit(): AutoSplitOptions {
  try {
    return { ...DEFAULT_AUTO_SPLIT, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULT_AUTO_SPLIT;
  }
}

export function saveAutoSplit(o: AutoSplitOptions) {
  try {
    localStorage.setItem(KEY, JSON.stringify(o));
  } catch {
    /* storage full or blocked: the setting just isn't remembered */
  }
}

export interface AutoSplitResult {
  /** Source files that were split. */
  files: number;
  /** Sounds written. */
  sounds: number;
  /** Sub-folders written to. */
  folders: string[];
}

/** File name without its extension. */
export const stemOf = (name: string) => name.replace(/\.[^./\\]+$/, "");

/** A safe folder name for a source file, e.g. "Big Hits (1).mp3" → "big-hits-1". */
export function folderNameFor(fileName: string): string {
  // No leading dots, so a name like ".." can never point outside the chosen folder.
  return sanitizePart(stemOf(fileName)).replace(/^[.-]+/, "").slice(0, 80) || "audio";
}

/** Join a folder and a name with the separator the folder already uses. */
export function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
}

/**
 * The http(s) links in dropped or pasted text. Handles text/uri-list (one per line, # comments)
 * and plain text with links separated by spaces. Duplicates are removed, order kept.
 */
export function linksInText(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith("#")) continue;
    for (const word of line.split(/\s+/)) {
      const w = word.trim().replace(/^[<("']+|[>)"',.;]+$/g, "");
      if (!/^https?:\/\/[^\s/$.?#].\S*$/i.test(w)) continue;
      try {
        const u = new URL(w).toString();
        if (!out.includes(u)) out.push(u);
      } catch {
        /* not a valid URL */
      }
    }
  }
  return out;
}

/** Find the separate sounds in one source and name them after it. */
export function planSplit(audio: AudioData, fileName: string, smart: SmartCutParams): { folder: string; clips: Clip[] } {
  const folder = folderNameFor(fileName);
  return { folder, clips: clipsFromRegions(audio, smartCut(audio, smart), folder) };
}
