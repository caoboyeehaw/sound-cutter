import { useState } from "react";
import { DEVICE_INFO, Device, DeviceKind, RACK_PRESETS, Rack, makeDevice } from "../dsp/rack";
import { EqPanel } from "./EqPanel";
import { MultibandPanel } from "./MultibandPanel";
import { Param, Toggle } from "./Param";

interface Props {
  rack: Rack;
  onChange: (r: Rack) => void;
  sampleRate: number;
  /** Most gain reduction per device id from the last preview or apply. */
  reduction: Record<string, number>;
  onPreview: () => void;
  onApply: () => void;
  bypass: boolean;
  onBypass: (b: boolean) => void;
  targetLabel: string;
  /** True when the tail will be added (whole file selected). */
  tailApplies: boolean;
}

const ADD_ORDER: DeviceKind[] = ["eq", "filter", "compressor", "transient", "multiband", "saturator", "gate", "limiter", "utility", "reverb", "delay", "bitcrush"];

/** Device chain like a DAW's track device view: add, reorder and switch devices, then preview or apply. */
export function RackPanel(p: Props) {
  const [open, setOpen] = useState<string | null>(p.rack.devices[0]?.id ?? null);
  const devices = p.rack.devices;
  const setDevices = (d: Device[]) => p.onChange({ ...p.rack, devices: d });
  const update = (id: string, patch: Partial<Device>) => setDevices(devices.map((d) => (d.id === id ? ({ ...d, ...patch } as Device) : d)));
  const setParams = <D extends Device>(d: D, params: Partial<D["params"]>) => update(d.id, { params: { ...d.params, ...params } } as Partial<Device>);
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= devices.length) return;
    const next = devices.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setDevices(next);
  };
  const add = (kind: DeviceKind) => {
    const d = makeDevice(kind);
    setDevices([...devices, d]);
    setOpen(d.id);
  };
  const loadPreset = (name: string) => {
    const pr = RACK_PRESETS.find((x) => x.name === name);
    if (!pr) return;
    if (devices.length && !confirm(`Replace the current rack with “${pr.name}”?`)) return;
    const r = pr.make();
    p.onChange(r);
    setOpen(null);
  };

  return (
    <div className="panel rack-panel">
      <div className="panel-head">
        <h3>Rack</h3>
        <div className="row gap">
          <Toggle label="Bypass" value={p.bypass} onChange={p.onBypass} />
          <select value="" onChange={(e) => loadPreset(e.target.value)} title="Load a whole chain">
            <option value="">Chains…</option>
            {RACK_PRESETS.map((r) => (
              <option key={r.name} value={r.name} title={r.blurb}>
                {r.name}
              </option>
            ))}
          </select>
          <button onClick={() => devices.length && confirm("Remove every device?") && p.onChange({ ...p.rack, devices: [] })} disabled={!devices.length}>
            Clear
          </button>
        </div>
      </div>

      {devices.length === 0 && <p className="hint">The rack is empty. Add devices below, or load a chain like “Punchy impact” or “Radio voice”.</p>}

      <div className="devices">
        {devices.map((d, i) => {
          const info = DEVICE_INFO[d.kind];
          const gr = p.reduction[d.id];
          const isOpen = open === d.id;
          return (
            <div key={d.id} className={`device${d.on ? "" : " off"}${isOpen ? " open" : ""}`}>
              <div className="device-head">
                <button className={`power${d.on ? " on" : ""}`} onClick={() => update(d.id, { on: !d.on })} title={d.on ? "Switch off" : "Switch on"} aria-pressed={d.on}>
                  ⏻
                </button>
                <button className="device-name" onClick={() => setOpen(isOpen ? null : d.id)} title={info.blurb}>
                  <span className="caret">{isOpen ? "▾" : "▸"}</span> {info.name}
                </button>
                {gr !== undefined && (
                  <span className="gr mini" title="Most gain reduction in the last preview or apply">
                    <span className="gr-bar" style={{ width: `${Math.min(100, (gr / 24) * 100)}%` }} />
                    <span>-{gr.toFixed(1)}</span>
                  </span>
                )}
                <span className="device-tools">
                  <button onClick={() => move(i, -1)} disabled={i === 0} title="Move up">
                    ▲
                  </button>
                  <button onClick={() => move(i, 1)} disabled={i === devices.length - 1} title="Move down">
                    ▼
                  </button>
                  <button onClick={() => setDevices(devices.filter((x) => x.id !== d.id))} title="Remove">
                    ✕
                  </button>
                </span>
              </div>
              {isOpen && <div className="device-body">{deviceEditor(d, setParams, p.sampleRate)}</div>}
            </div>
          );
        })}
      </div>

      <div className="add-devices">
        {ADD_ORDER.map((k) => (
          <button key={k} onClick={() => add(k)} title={DEVICE_INFO[k].blurb}>
            + {DEVICE_INFO[k].name}
          </button>
        ))}
      </div>

      <Param
        label="Tail"
        value={p.rack.tailSec}
        min={0}
        max={10}
        step={0.1}
        unit="s"
        onChange={(v) => p.onChange({ ...p.rack, tailSec: v })}
        title="Silence added after the sound so reverb and delay can ring out. Used when you apply to the whole file and when you export through the rack."
      />
      {p.rack.tailSec > 0 && !p.tailApplies && <p className="hint">The tail is added when you apply to the whole file or export, not to a selection.</p>}

      <div className="row gap actions">
        <button onClick={p.onPreview} disabled={!devices.some((d) => d.on)}>
          ▶ Preview
        </button>
        <button className="primary" onClick={p.onApply} disabled={!devices.some((d) => d.on) || p.bypass}>
          Apply to {p.targetLabel}
        </button>
      </div>
    </div>
  );
}

type SetParams = <D extends Device>(d: D, params: Partial<D["params"]>) => void;

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <label className="param">
      <span className="param-label">{label}</span>
      <span className="seg">
        {options.map(([v, text]) => (
          <button key={String(v)} className={v === value ? "sel" : ""} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </span>
      <span />
    </label>
  );
}

const pct = (v: number) => Math.round(v * 100);

function deviceEditor(d: Device, set: SetParams, sampleRate: number) {
  switch (d.kind) {
    case "eq":
      return <EqPanel eq={d.params} sampleRate={sampleRate} staticSpectrum={null} onChange={(eq) => set(d, eq)} embedded />;
    case "multiband":
      return <MultibandPanel mb={d.params} onChange={(mb) => set(d, mb)} reduction={null} embedded />;
    case "filter": {
      const q = d.params;
      return (
        <>
          <Choice label="Type" value={q.type} options={[["lowpass", "Low-pass"], ["highpass", "High-pass"], ["bandpass", "Band-pass"]]} onChange={(type) => set(d, { type })} />
          <Choice label="Slope" value={q.slope} options={[[12, "12 dB"], [24, "24 dB"]]} onChange={(slope) => set(d, { slope })} />
          <Param label="Freq" value={q.freq} min={20} max={20000} log unit="Hz" digits={0} onChange={(freq) => set(d, { freq })} />
          <Param label="Res" value={q.q} min={0.3} max={12} log digits={2} onChange={(v) => set(d, { q: v })} title="Resonance (Q)" />
        </>
      );
    }
    case "compressor": {
      const q = d.params;
      return (
        <>
          <Param label="Threshold" value={q.threshold} min={-60} max={0} step={0.5} unit="dB" onChange={(threshold) => set(d, { threshold })} />
          <Param label="Ratio" value={q.ratio} min={1} max={30} log unit=":1" digits={1} onChange={(ratio) => set(d, { ratio })} />
          <Param label="Attack" value={q.attackMs} min={0.05} max={200} log unit="ms" digits={2} onChange={(attackMs) => set(d, { attackMs })} />
          <Param label="Release" value={q.releaseMs} min={5} max={2000} log unit="ms" digits={0} onChange={(releaseMs) => set(d, { releaseMs })} />
          <Param label="Knee" value={q.kneeDb} min={0} max={24} step={0.5} unit="dB" onChange={(kneeDb) => set(d, { kneeDb })} />
          <Param label="Makeup" value={q.makeupDb} min={-12} max={24} step={0.1} unit="dB" onChange={(makeupDb) => set(d, { makeupDb })} />
          <Param label="SC low cut" value={Math.max(20, q.sidechainHpf)} min={20} max={1000} log unit="Hz" digits={0} onChange={(v) => set(d, { sidechainHpf: v <= 21 ? 0 : v })} title="Stops the low end from driving the compressor. Far left is off." />
          <Param label="Dry/Wet" value={pct(q.mix)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { mix: v / 100 })} title="Below 100% is parallel (New York) compression" />
          <Choice label="Detector" value={q.detector} options={[["peak", "Peak"], ["rms", "RMS"]]} onChange={(detector) => set(d, { detector })} />
        </>
      );
    }
    case "limiter": {
      const q = d.params;
      return (
        <>
          <Param label="Gain" value={q.inputDb} min={0} max={24} step={0.1} unit="dB" onChange={(inputDb) => set(d, { inputDb })} title="Push the sound into the limiter to make it louder" />
          <Param label="Ceiling" value={q.ceilingDb} min={-12} max={0} step={0.1} unit="dB" onChange={(ceilingDb) => set(d, { ceilingDb })} title="Peaks never go above this" />
          <Param label="Release" value={q.releaseMs} min={1} max={1000} log unit="ms" digits={0} onChange={(releaseMs) => set(d, { releaseMs })} />
          <Param label="Lookahead" value={q.lookaheadMs} min={0.1} max={10} log unit="ms" digits={1} onChange={(lookaheadMs) => set(d, { lookaheadMs })} />
        </>
      );
    }
    case "transient": {
      const q = d.params;
      return (
        <>
          <Param label="Attack" value={q.attack} min={-100} max={100} step={1} unit="%" digits={0} onChange={(attack) => set(d, { attack })} title="Up makes hits snappier, down softens them" />
          <Param label="Sustain" value={q.sustain} min={-100} max={100} step={1} unit="%" digits={0} onChange={(sustain) => set(d, { sustain })} title="Up brings out tails and room, down tightens them" />
          <Param label="Speed" value={q.speedMs} min={2} max={100} log unit="ms" digits={0} onChange={(speedMs) => set(d, { speedMs })} title="Shorter reacts to only the very first click" />
          <Param label="Output" value={q.outputDb} min={-24} max={12} step={0.1} unit="dB" onChange={(outputDb) => set(d, { outputDb })} />
          <Param label="Dry/Wet" value={pct(q.mix)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { mix: v / 100 })} />
          <div className="toggles">
            <Toggle label="Soft clip" value={q.clip} onChange={(clip) => set(d, { clip })} title="Round off boosted peaks so they don't go over 0 dB" />
          </div>
        </>
      );
    }
    case "saturator": {
      const q = d.params;
      return (
        <>
          <Choice label="Type" value={q.type} options={[["soft", "Soft"], ["tape", "Tape"], ["tube", "Tube"], ["hard", "Hard"], ["fold", "Fold"]]} onChange={(type) => set(d, { type })} />
          <Param label="Drive" value={q.driveDb} min={0} max={36} step={0.1} unit="dB" onChange={(driveDb) => set(d, { driveDb })} />
          <Param label="Tone" value={q.tone} min={-12} max={12} step={0.1} unit="dB" onChange={(tone) => set(d, { tone })} title="High shelf after the drive: darker to the left, brighter to the right" />
          <Param label="Output" value={q.outputDb} min={-24} max={12} step={0.1} unit="dB" onChange={(outputDb) => set(d, { outputDb })} />
          <Param label="Dry/Wet" value={pct(q.mix)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { mix: v / 100 })} />
        </>
      );
    }
    case "gate": {
      const q = d.params;
      return (
        <>
          <Param label="Threshold" value={q.threshold} min={-90} max={0} step={0.5} unit="dB" onChange={(threshold) => set(d, { threshold })} />
          <Param label="Range" value={q.rangeDb} min={-90} max={0} step={0.5} unit="dB" onChange={(rangeDb) => set(d, { rangeDb })} title="How far down a closed gate turns the sound" />
          <Param label="Attack" value={q.attackMs} min={0.05} max={50} log unit="ms" digits={2} onChange={(attackMs) => set(d, { attackMs })} />
          <Param label="Hold" value={q.holdMs} min={0} max={500} step={1} unit="ms" digits={0} onChange={(holdMs) => set(d, { holdMs })} />
          <Param label="Release" value={q.releaseMs} min={1} max={2000} log unit="ms" digits={0} onChange={(releaseMs) => set(d, { releaseMs })} />
        </>
      );
    }
    case "utility": {
      const q = d.params;
      return (
        <>
          <Param label="Gain" value={q.gainDb} min={-36} max={36} step={0.1} unit="dB" onChange={(gainDb) => set(d, { gainDb })} />
          <Param label="Width" value={q.width} min={0} max={200} step={1} unit="%" digits={0} onChange={(width) => set(d, { width })} title="0% is mono, 100% unchanged, 200% extra wide" />
          <Param label="Pan" value={q.pan} min={-100} max={100} step={1} digits={0} onChange={(pan) => set(d, { pan })} />
          <Param label="Bass mono" value={Math.max(20, q.bassMonoHz)} min={20} max={500} log unit="Hz" digits={0} onChange={(v) => set(d, { bassMonoHz: v <= 21 ? 0 : v })} title="Makes everything below this frequency mono. Far left is off." />
          <div className="toggles">
            <Toggle label="Invert" value={q.invert} onChange={(invert) => set(d, { invert })} title="Flip polarity" />
          </div>
        </>
      );
    }
    case "reverb": {
      const q = d.params;
      return (
        <>
          <Param label="Size" value={pct(q.size)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { size: v / 100 })} />
          <Param label="Damping" value={pct(q.damping)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { damping: v / 100 })} title="Higher makes the tail darker" />
          <Param label="Predelay" value={q.predelayMs} min={0} max={200} step={1} unit="ms" digits={0} onChange={(predelayMs) => set(d, { predelayMs })} />
          <Param label="Low cut" value={q.lowCut} min={20} max={1000} log unit="Hz" digits={0} onChange={(lowCut) => set(d, { lowCut })} title="Keeps the reverb from muddying the low end" />
          <Param label="Width" value={pct(q.width)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { width: v / 100 })} />
          <Param label="Dry/Wet" value={pct(q.mix)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { mix: v / 100 })} />
        </>
      );
    }
    case "delay": {
      const q = d.params;
      return (
        <>
          <Param label="Time" value={q.timeMs} min={1} max={2000} log unit="ms" digits={0} onChange={(timeMs) => set(d, { timeMs })} />
          <Param label="Feedback" value={pct(q.feedback)} min={0} max={95} step={1} unit="%" digits={0} onChange={(v) => set(d, { feedback: v / 100 })} />
          <Param label="High cut" value={q.highCut} min={500} max={20000} log unit="Hz" digits={0} onChange={(highCut) => set(d, { highCut })} />
          <Param label="Dry/Wet" value={pct(q.mix)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { mix: v / 100 })} />
          <div className="toggles">
            <Toggle label="Ping-pong" value={q.pingPong} onChange={(pingPong) => set(d, { pingPong })} />
          </div>
        </>
      );
    }
    case "bitcrush": {
      const q = d.params;
      return (
        <>
          <Param label="Bits" value={q.bits} min={1} max={24} step={1} digits={0} onChange={(bits) => set(d, { bits })} />
          <Param label="Downsample" value={q.downsample} min={1} max={64} step={1} unit="x" digits={0} onChange={(downsample) => set(d, { downsample })} />
          <Param label="Dry/Wet" value={pct(q.mix)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set(d, { mix: v / 100 })} />
        </>
      );
    }
  }
}

