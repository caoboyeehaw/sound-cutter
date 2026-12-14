import { SmartCutParams, DEFAULT_SMART_CUT } from "../dsp/smartcut";
import { LABEL_COLORS } from "../clips";
import type { Clip } from "../types";
import { Param, Toggle } from "./Param";

interface Props {
  params: SmartCutParams;
  onParams: (p: SmartCutParams) => void;
  prefix: string;
  onPrefix: (s: string) => void;
  clips: Clip[];
  sampleRate: number;
  activeClipId: string | null;
  onDetect: () => void;
  onClipsChange: (clips: Clip[], label: string) => void;
  onClipActivate: (id: string) => void;
  onClipPlay: (id: string) => void;
  onAddFromSelection: () => void;
  onRenameAll: () => void;
  hasSelection: boolean;
}

export function SmartCutPanel(p: Props) {
  const set = (patch: Partial<SmartCutParams>) => p.onParams({ ...p.params, ...patch });
  const checked = p.clips.filter((c) => c.checked).length;
  const update = (id: string, patch: Partial<Clip>, label: string) => p.onClipsChange(p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)), label);
  const counts = p.clips.reduce<Record<string, number>>((m, c) => ((m[c.label] = (m[c.label] ?? 0) + 1), m), {});
  return (
    <div className="panel smart-panel">
      <div className="panel-head">
        <h3>Smart cut</h3>
        <button onClick={() => p.onParams(DEFAULT_SMART_CUT)} title="Reset detection settings">Reset</button>
      </div>
      <Param label="Threshold" value={p.params.thresholdDb} min={-80} max={-6} step={1} unit="dB" digits={0} onChange={(v) => set({ thresholdDb: v })} title="Below the loudest part of the file. Lower finds quieter sounds." />
      <Param label="Min gap" value={p.params.minSilenceMs} min={10} max={2000} log unit="ms" digits={0} onChange={(v) => set({ minSilenceMs: v })} title="Silence needed between two sounds" />
      <Param label="Min clip" value={p.params.minClipMs} min={5} max={2000} log unit="ms" digits={0} onChange={(v) => set({ minClipMs: v })} />
      <Param label="Pre-roll" value={p.params.preRollMs} min={0} max={200} step={1} unit="ms" digits={0} onChange={(v) => set({ preRollMs: v })} />
      <Param label="Tail" value={p.params.postRollMs} min={0} max={2000} step={5} unit="ms" digits={0} onChange={(v) => set({ postRollMs: v })} title="Extra audio kept after each sound so tails are not cut" />
      <div className="row gap">
        <Toggle label="Split on transients" value={p.params.splitOnTransients} onChange={(v) => set({ splitOnTransients: v })} title="Also cut where a new hit starts while the last one still rings" />
      </div>
      <Param label="Sensitivity" value={p.params.transientSensitivity} min={0} max={1} step={0.01} digits={2} disabled={!p.params.splitOnTransients} onChange={(v) => set({ transientSensitivity: v })} />
      <Param label="Hit spacing" value={p.params.minTransientGapMs} min={20} max={1000} log unit="ms" digits={0} disabled={!p.params.splitOnTransients} onChange={(v) => set({ minTransientGapMs: v })} />
      <label className="param">
        <span className="param-label">Name prefix</span>
        <input className="text" value={p.prefix} placeholder="e.g. door" onChange={(e) => p.onPrefix(e.target.value)} />
      </label>
      <div className="row gap actions">
        <button className="primary" onClick={p.onDetect}>
          ✂ Detect clips
        </button>
        <button onClick={p.onAddFromSelection} disabled={!p.hasSelection} title="Make a clip from the current selection">
          + From selection
        </button>
      </div>

      <div className="clip-head">
        <span>
          {p.clips.length} clips{p.clips.length ? `, ${checked} to export` : ""}
        </span>
        {p.clips.length > 0 && (
          <span className="row gap">
            <button className="link" onClick={() => p.onClipsChange(p.clips.map((c) => ({ ...c, checked: checked < p.clips.length })), "Toggle clips")}>
              {checked < p.clips.length ? "All" : "None"}
            </button>
            <button className="link" onClick={p.onRenameAll} title="Name every clip again from what it sounds like">
              Rename all
            </button>
            <button className="link danger" onClick={() => p.onClipsChange([], "Clear clips")}>
              Clear
            </button>
          </span>
        )}
      </div>
      {p.clips.length > 0 && (
        <div className="label-summary">
          {Object.entries(counts).map(([label, n]) => (
            <span key={label} className="chip" style={{ borderColor: LABEL_COLORS[label] }}>
              {label} {n}
            </span>
          ))}
        </div>
      )}
      <div className="clip-list">
        {p.clips.map((c) => (
          <div key={c.id} className={`clip-row${c.id === p.activeClipId ? " active" : ""}`} onClick={() => p.onClipActivate(c.id)}>
            <input type="checkbox" checked={c.checked} onClick={(e) => e.stopPropagation()} onChange={(e) => update(c.id, { checked: e.target.checked }, "Toggle clip")} />
            <span className="dot" style={{ background: LABEL_COLORS[c.label] ?? "#5fa8d3" }} title={c.tags.join(", ")} />
            <input className="clip-name" value={c.name} title={c.name} onChange={(e) => update(c.id, { name: e.target.value }, "Rename clip")} />
            <span className="dur">{((c.end - c.start) / p.sampleRate).toFixed(2)}s</span>
            <button
              className="icon"
              title="Play clip"
              onClick={(e) => {
                e.stopPropagation();
                p.onClipPlay(c.id);
              }}
            >
              ▶
            </button>
            <button
              className="icon danger"
              title="Remove clip marker (audio stays)"
              onClick={(e) => {
                e.stopPropagation();
                p.onClipsChange(
                  p.clips.filter((x) => x.id !== c.id),
                  "Remove clip",
                );
              }}
            >
              ×
            </button>
          </div>
        ))}
        {!p.clips.length && <p className="hint">Detect clips to split the file into separate sounds. Each clip gets a name from what it sounds like (impact, whoosh, click, tone with its note, and so on). Drag clip edges in the waveform to adjust them.</p>}
      </div>
    </div>
  );
}
