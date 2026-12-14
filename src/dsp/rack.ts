/**
 * A device chain, like a track's device view in a DAW. Audio runs through the devices top to bottom.
 */
import { AudioData, createAudio, lengthOf } from "./audio";
import { EqSettings, applyEq, defaultEq, isEqActive } from "./eq";
import { MultibandSettings, applyMultiband, defaultMultiband } from "./multiband";
import * as FX from "./fx";

export type DeviceKind =
  | "eq"
  | "filter"
  | "compressor"
  | "multiband"
  | "transient"
  | "saturator"
  | "gate"
  | "limiter"
  | "utility"
  | "reverb"
  | "delay"
  | "bitcrush";

interface ParamsOf {
  eq: EqSettings;
  filter: FX.FilterParams;
  compressor: FX.CompressorParams;
  multiband: MultibandSettings;
  transient: FX.TransientParams;
  saturator: FX.SaturatorParams;
  gate: FX.GateParams;
  limiter: FX.LimiterParams;
  utility: FX.UtilityParams;
  reverb: FX.ReverbParams;
  delay: FX.DelayParams;
  bitcrush: FX.BitcrushParams;
}

export type Device = { [K in DeviceKind]: { id: string; kind: K; on: boolean; params: ParamsOf[K] } }[DeviceKind];

export interface Rack {
  devices: Device[];
  /** Seconds of silence added after the sound when processing a whole file or exporting, so reverb and delay tails ring out. */
  tailSec: number;
}

export const DEVICE_INFO: Record<DeviceKind, { name: string; blurb: string }> = {
  eq: { name: "EQ Eight", blurb: "8-band parametric EQ" },
  filter: { name: "Filter", blurb: "Low-pass, high-pass or band-pass" },
  compressor: { name: "Compressor", blurb: "Evens out level, adds punch or glue" },
  multiband: { name: "Multiband", blurb: "3-band upward and downward compression" },
  transient: { name: "Transient Shaper", blurb: "More or less attack and sustain" },
  saturator: { name: "Saturator", blurb: "Drive, warmth, grit and folding" },
  gate: { name: "Gate", blurb: "Cuts noise and tails below a threshold" },
  limiter: { name: "Limiter", blurb: "Loud without going over the ceiling" },
  utility: { name: "Utility", blurb: "Gain, width, pan and mono bass" },
  reverb: { name: "Reverb", blurb: "Room and hall tails" },
  delay: { name: "Delay", blurb: "Echoes with damping and ping-pong" },
  bitcrush: { name: "Bitcrusher", blurb: "Lo-fi bit depth and sample rate" },
};

let counter = 0;
const newId = () => `dev${Date.now().toString(36)}${(counter++).toString(36)}`;

export function defaultParams<K extends DeviceKind>(kind: K): ParamsOf[K] {
  const d: { [P in DeviceKind]: () => ParamsOf[P] } = {
    eq: defaultEq,
    filter: () => ({ ...FX.DEFAULT_FILTER }),
    compressor: () => ({ ...FX.DEFAULT_COMPRESSOR }),
    multiband: defaultMultiband,
    transient: () => ({ ...FX.DEFAULT_TRANSIENT }),
    saturator: () => ({ ...FX.DEFAULT_SATURATOR }),
    gate: () => ({ ...FX.DEFAULT_GATE }),
    limiter: () => ({ ...FX.DEFAULT_LIMITER }),
    utility: () => ({ ...FX.DEFAULT_UTILITY }),
    reverb: () => ({ ...FX.DEFAULT_REVERB }),
    delay: () => ({ ...FX.DEFAULT_DELAY }),
    bitcrush: () => ({ ...FX.DEFAULT_BITCRUSH }),
  };
  return d[kind]() as ParamsOf[K];
}

export function makeDevice<K extends DeviceKind>(kind: K, params?: Partial<ParamsOf[K]>): Device {
  return { id: newId(), kind, on: true, params: { ...defaultParams(kind), ...(params ?? {}) } } as unknown as Device;
}

export const emptyRack = (): Rack => ({ devices: [], tailSec: 0 });

export function runDevice(d: Device, a: AudioData): FX.FxResult {
  switch (d.kind) {
    case "eq":
      return { audio: isEqActive(d.params) ? applyEq(a, d.params) : a };
    case "multiband": {
      const r = applyMultiband(a, d.params);
      return { audio: r.audio, reductionDb: Math.max(...r.reductionDb) };
    }
    case "filter":
      return FX.filter(a, d.params);
    case "compressor":
      return FX.compressor(a, d.params);
    case "transient":
      return FX.transientShaper(a, d.params);
    case "saturator":
      return FX.saturator(a, d.params);
    case "gate":
      return FX.gate(a, d.params);
    case "limiter":
      return FX.limiter(a, d.params);
    case "utility":
      return FX.utility(a, d.params);
    case "reverb":
      return FX.reverb(a, d.params);
    case "delay":
      return FX.delay(a, d.params);
    case "bitcrush":
      return FX.bitcrush(a, d.params);
  }
}

export interface RackResult {
  audio: AudioData;
  /** Gain reduction per device id, for meters. */
  reduction: Record<string, number>;
}

/** Run the audio through every switched-on device. `withTail` appends the rack's tail first. */
export function runRack(rack: Rack, input: AudioData, withTail = false): RackResult {
  let a = input;
  const active = rack.devices.filter((d) => d.on);
  if (withTail && rack.tailSec > 0 && active.length) {
    const n = lengthOf(a);
    const extra = Math.round(rack.tailSec * a.sampleRate);
    const padded = createAudio(a.sampleRate, a.channels.length, n + extra);
    padded.channels.forEach((ch, c) => ch.set(a.channels[c]));
    a = padded;
  }
  const reduction: Record<string, number> = {};
  for (const d of active) {
    const r = runDevice(d, a);
    a = r.audio;
    if (r.reductionDb !== undefined) reduction[d.id] = r.reductionDb;
  }
  return { audio: a, reduction };
}

export const isRackActive = (rack: Rack) => rack.devices.some((d) => d.on);

// ---------------------------------------------------------------- Rack presets

const eqWith = (bands: Partial<EqSettings["bands"][number]>[]): EqSettings => {
  const eq = defaultEq();
  bands.forEach((b, i) => (eq.bands[i] = { ...eq.bands[i], ...b, enabled: true }));
  return eq;
};

/** Whole chains for common sound design jobs. */
export const RACK_PRESETS: { name: string; blurb: string; make: () => Rack }[] = [
  {
    name: "Punchy impact",
    blurb: "Sharper hit, tighter tail, loud and safe",
    make: () => ({
      tailSec: 0,
      devices: [
        makeDevice("eq", eqWith([{ type: "lowCut", freq: 30, slope: 24 }, { type: "bell", freq: 90, gain: 3, q: 1 }, { type: "bell", freq: 400, gain: -3, q: 1.2 }])),
        makeDevice("transient", { attack: 60, sustain: -30 }),
        makeDevice("saturator", { type: "tape", driveDb: 6, mix: 0.6 }),
        makeDevice("limiter", { inputDb: 4, ceilingDb: -1 }),
      ],
    }),
  },
  {
    name: "Gunshot crack",
    blurb: "Bright snap up front, short room after",
    make: () => ({
      tailSec: 0.6,
      devices: [
        makeDevice("eq", eqWith([{ type: "lowCut", freq: 60, slope: 24 }, { type: "bell", freq: 3500, gain: 4, q: 1.4 }])),
        makeDevice("transient", { attack: 80, sustain: -20, speedMs: 10 }),
        makeDevice("compressor", { threshold: -20, ratio: 6, attackMs: 3, releaseMs: 60 }),
        makeDevice("reverb", { size: 0.35, damping: 0.6, mix: 0.12, predelayMs: 5 }),
        makeDevice("limiter", { inputDb: 3, ceilingDb: -1 }),
      ],
    }),
  },
  {
    name: "Distant explosion",
    blurb: "Far away: dark, softer attack, big tail",
    make: () => ({
      tailSec: 3,
      devices: [
        makeDevice("filter", { type: "lowpass", freq: 2200, slope: 24 }),
        makeDevice("transient", { attack: -40, sustain: 30 }),
        makeDevice("reverb", { size: 0.92, damping: 0.7, mix: 0.45, predelayMs: 60, lowCut: 60 }),
        makeDevice("limiter", { ceilingDb: -1 }),
      ],
    }),
  },
  {
    name: "Radio voice",
    blurb: "300-3200 Hz radio band with a compressor, like the game's unit voices",
    make: () => ({
      tailSec: 0,
      devices: [
        makeDevice("eq", eqWith([{ type: "lowCut", freq: 300, slope: 48 }, { type: "highCut", freq: 3200, slope: 48 }, { type: "bell", freq: 1800, gain: 4, q: 1 }])),
        makeDevice("compressor", { threshold: -24, ratio: 6, attackMs: 2, releaseMs: 80, makeupDb: 6 }),
        makeDevice("saturator", { type: "hard", driveDb: 8, mix: 0.35 }),
        makeDevice("limiter", { ceilingDb: -1 }),
      ],
    }),
  },
  {
    name: "Heavy engine",
    blurb: "Fat low end and steady level for engine and rotor loops",
    make: () => ({
      tailSec: 0,
      devices: [
        makeDevice("eq", eqWith([{ type: "lowCut", freq: 25, slope: 24 }, { type: "lowShelf", freq: 120, gain: 4, q: 0.7 }, { type: "bell", freq: 2500, gain: -3, q: 0.8 }])),
        makeDevice("compressor", { threshold: -22, ratio: 3, attackMs: 30, releaseMs: 300, detector: "rms", makeupDb: 4 }),
        makeDevice("saturator", { type: "tube", driveDb: 8, mix: 0.5 }),
        makeDevice("utility", { bassMonoHz: 150 }),
        makeDevice("limiter", { ceilingDb: -1 }),
      ],
    }),
  },
  {
    name: "Clean UI click",
    blurb: "Short, clear and consistent for menus",
    make: () => ({
      tailSec: 0,
      devices: [
        makeDevice("eq", eqWith([{ type: "lowCut", freq: 150, slope: 24 }, { type: "highShelf", freq: 6000, gain: 2, q: 0.7 }])),
        makeDevice("gate", { threshold: -45, holdMs: 10, releaseMs: 40 }),
        makeDevice("transient", { attack: 30, sustain: -50 }),
        makeDevice("limiter", { ceilingDb: -3 }),
      ],
    }),
  },
  {
    name: "Loud master",
    blurb: "Glue, a little warmth and a safe ceiling",
    make: () => ({
      tailSec: 0,
      devices: [
        makeDevice("compressor", { threshold: -16, ratio: 2, attackMs: 20, releaseMs: 200, detector: "rms", sidechainHpf: 100 }),
        makeDevice("saturator", { type: "tape", driveDb: 4, mix: 0.4 }),
        makeDevice("limiter", { inputDb: 4, ceilingDb: -1 }),
      ],
    }),
  },
  {
    name: "Lo-fi glitch",
    blurb: "Crushed, folded and band-limited",
    make: () => ({
      tailSec: 0,
      devices: [
        makeDevice("bitcrush", { bits: 6, downsample: 6, mix: 0.8 }),
        makeDevice("saturator", { type: "fold", driveDb: 9, mix: 0.5 }),
        makeDevice("filter", { type: "bandpass", freq: 1500, q: 0.8, slope: 12 }),
        makeDevice("limiter", { ceilingDb: -1 }),
      ],
    }),
  },
];
