import type { AudioData } from "./dsp/audio";

export interface Link {
  id: string;
  url: string;
  title: string;
  note: string;
  tags: string[];
  addedAt: number;
}

export interface Clip {
  id: string;
  start: number;
  end: number;
  name: string;
  label: string;
  tags: string[];
  checked: boolean;
}

export interface Snapshot {
  audio: AudioData;
  clips: Clip[];
  label: string;
}

export interface Doc {
  id: string;
  name: string; // file name without extension
  path?: string;
  audio: AudioData;
  clips: Clip[];
  undo: Snapshot[];
  redo: Snapshot[];
  dirty: boolean;
}

export interface Range {
  start: number;
  end: number;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
