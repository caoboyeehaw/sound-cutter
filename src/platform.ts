/**
 * Everything that touches the operating system goes through here, so the same UI runs
 * in the Tauri app (native dialogs, real folders) and in a plain browser (file inputs, downloads).
 */
import type { Link } from "./types";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface LoadedFile {
  name: string;
  path?: string;
  bytes: Uint8Array;
}

const AUDIO_EXTS = ["wav", "wave", "aif", "aiff", "flac", "mp3", "ogg", "oga", "opus", "m4a", "aac", "webm"];

export function isAudioName(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return AUDIO_EXTS.includes(ext);
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export async function readPaths(paths: string[]): Promise<LoadedFile[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  const out: LoadedFile[] = [];
  for (const path of paths.filter(isAudioName)) {
    const buf = await invoke<ArrayBuffer>("read_file", { path });
    out.push({ name: baseName(path), path, bytes: new Uint8Array(buf) });
  }
  return out;
}

export async function pickAudioFiles(): Promise<LoadedFile[]> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: true, directory: false, filters: [{ name: "Audio", extensions: AUDIO_EXTS }] });
    if (!picked) return [];
    return readPaths(Array.isArray(picked) ? picked : [picked]);
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = AUDIO_EXTS.map((e) => "." + e).join(",") + ",audio/*";
    input.onchange = async () => resolve(await filesFromList(input.files));
    input.click();
  });
}

export async function filesFromList(list: FileList | null): Promise<LoadedFile[]> {
  const out: LoadedFile[] = [];
  for (const f of Array.from(list ?? [])) {
    if (!isAudioName(f.name) && !f.type.startsWith("audio/")) continue;
    out.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  return out;
}

/** Returns a folder path, "" in the browser (files go to Downloads), or null if cancelled. */
export async function pickExportFolder(): Promise<string | null> {
  if (!isTauri) return "";
  const { open } = await import("@tauri-apps/plugin-dialog");
  const dir = await open({ directory: true, multiple: false, title: "Export clips to folder" });
  return typeof dir === "string" ? dir : null;
}

/** Write a WAV file. Returns the path written (or the file name in the browser). */
export async function writeAudio(dir: string, name: string, bytes: Uint8Array, overwrite = false): Promise<string> {
  if (isTauri && dir) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<string>("write_audio_file", bytes, {
      headers: { "x-dir": encodeURIComponent(dir), "x-name": encodeURIComponent(name), "x-overwrite": overwrite ? "1" : "0" },
    });
  }
  const fileName = name.toLowerCase().endsWith(".wav") ? name : `${name}.wav`;
  const blob = new Blob([bytes as BlobPart], { type: "audio/wav" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  await new Promise((r) => setTimeout(r, 120)); // browsers drop rapid repeated downloads
  return fileName;
}

const LINKS_KEY = "sound-cutter.links";

export async function loadLinks(): Promise<Link[]> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<Link[]>("load_links");
  }
  try {
    return JSON.parse(localStorage.getItem(LINKS_KEY) ?? "[]");
  } catch {
    return [];
  }
}

export async function saveLinks(links: Link[]): Promise<void> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("save_links", { links });
    return;
  }
  localStorage.setItem(LINKS_KEY, JSON.stringify(links));
}

export async function linksFileLocation(): Promise<string> {
  if (!isTauri) return "browser storage";
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("links_file");
}

export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) throw new Error("Only http and https links can be opened");
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export type PullStatus = "ok" | "blocked" | "login" | "noAudio" | "error";

export interface PullResult {
  url: string;
  status: PullStatus;
  message: string;
  files: { source: string; path: string; name: string; bytes: number }[];
  skipped: string[];
}

/**
 * Pull the audio behind a link into the pulled-audio folder: the file itself when the link is an
 * audio file, or the audio files a page serves directly. Streaming platforms are refused.
 */
export async function pullLink(url: string): Promise<PullResult> {
  if (!isTauri) {
    return { url, status: "error", message: "Pulling audio from links works in the desktop app.", files: [], skipped: [] };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<PullResult>("pull_link", { url, dir: null });
}

export async function pulledFolder(): Promise<string> {
  if (!isTauri) return "";
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("pulled_folder");
}

/** Files given on the command line when the app was launched (Tauri only). */
export async function startupFiles(): Promise<LoadedFile[]> {
  if (!isTauri) return [];
  const { invoke } = await import("@tauri-apps/api/core");
  return readPaths(await invoke<string[]>("startup_files"));
}

/** Calls `onFiles` when audio files are dropped on the window. Returns an unsubscribe function. */
export async function listenForDrops(onFiles: (files: LoadedFile[]) => void, onHover: (over: boolean) => void): Promise<() => void> {
  if (isTauri) {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    return getCurrentWebview().onDragDropEvent(async (e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") onHover(true);
      else if (p.type === "leave") onHover(false);
      else if (p.type === "drop") {
        onHover(false);
        onFiles(await readPaths(p.paths));
      }
    });
  }
  const over = (e: DragEvent) => {
    e.preventDefault();
    onHover(true);
  };
  const leave = (e: DragEvent) => {
    if (e.relatedTarget === null) onHover(false);
  };
  const drop = async (e: DragEvent) => {
    e.preventDefault();
    onHover(false);
    onFiles(await filesFromList(e.dataTransfer?.files ?? null));
  };
  window.addEventListener("dragover", over);
  window.addEventListener("dragleave", leave);
  window.addEventListener("drop", drop);
  return () => {
    window.removeEventListener("dragover", over);
    window.removeEventListener("dragleave", leave);
    window.removeEventListener("drop", drop);
  };
}
