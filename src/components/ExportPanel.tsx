import type { WavFormat } from "../dsp/wav";
import { isTauri } from "../platform";
import { Param, Toggle } from "./Param";

export interface ExportOptions {
  format: WavFormat;
  normalize: boolean;
  normalizeDb: number;
  declick: boolean;
  trimSilence: boolean;
  applyEq: boolean;
  applyMultiband: boolean;
  applyRack: boolean;
  sampleRate: number; // 0 = keep
  mono: boolean;
  overwrite: boolean;
}

export const DEFAULT_EXPORT: ExportOptions = {
  format: "pcm24",
  normalize: false,
  normalizeDb: -1,
  declick: true,
  trimSilence: false,
  applyEq: false,
  applyMultiband: false,
  applyRack: false,
  sampleRate: 0,
  mono: false,
  overwrite: false,
};

interface Props {
  opts: ExportOptions;
  onChange: (o: ExportOptions) => void;
  folder: string;
  onPickFolder: () => void;
  clipCount: number;
  onExportClips: () => void;
  onExportSelection: () => void;
  onExportFile: () => void;
  hasSelection: boolean;
  busy: string | null;
  lastExport: string[];
}

export function ExportPanel(p: Props) {
  const set = (patch: Partial<ExportOptions>) => p.onChange({ ...p.opts, ...patch });
  return (
    <div className="panel export-panel">
      <div className="panel-head">
        <h3>Export</h3>
      </div>
      <div className="row gap">
        <label className="field">
          Format
          <select value={p.opts.format} onChange={(e) => set({ format: e.target.value as WavFormat })}>
            <option value="pcm16">WAV 16-bit</option>
            <option value="pcm24">WAV 24-bit</option>
            <option value="float32">WAV 32-bit float</option>
          </select>
        </label>
        <label className="field">
          Sample rate
          <select value={p.opts.sampleRate} onChange={(e) => set({ sampleRate: +e.target.value })}>
            <option value={0}>Keep</option>
            <option value={22050}>22.05 kHz</option>
            <option value={44100}>44.1 kHz</option>
            <option value={48000}>48 kHz</option>
            <option value={96000}>96 kHz</option>
          </select>
        </label>
      </div>
      <div className="toggles">
        <Toggle label="Declick ends" value={p.opts.declick} onChange={(v) => set({ declick: v })} title="2 ms fades so clips never start or stop with a click" />
        <Toggle label="Trim silence" value={p.opts.trimSilence} onChange={(v) => set({ trimSilence: v })} title="Remove silence at the start and end of each clip" />
        <Toggle label="Mono" value={p.opts.mono} onChange={(v) => set({ mono: v })} />
        <Toggle label="Normalize" value={p.opts.normalize} onChange={(v) => set({ normalize: v })} />
        <Toggle label="Through EQ" value={p.opts.applyEq} onChange={(v) => set({ applyEq: v })} title="Render each clip through the current EQ settings" />
        <Toggle label="Through multiband" value={p.opts.applyMultiband} onChange={(v) => set({ applyMultiband: v })} title="Render each clip through the current multiband settings" />
        <Toggle label="Through rack" value={p.opts.applyRack} onChange={(v) => set({ applyRack: v })} title="Render each clip through the device rack, with its tail" />
        {isTauri && <Toggle label="Overwrite" value={p.opts.overwrite} onChange={(v) => set({ overwrite: v })} title="Replace files with the same name instead of adding -2, -3" />}
      </div>
      {p.opts.normalize && <Param label="Peak" value={p.opts.normalizeDb} min={-24} max={0} step={0.1} unit="dBFS" onChange={(v) => set({ normalizeDb: v })} />}
      <div className="folder">
        {isTauri ? (
          <>
            <span className="path" title={p.folder}>
              {p.folder || "No folder chosen"}
            </span>
            <button onClick={p.onPickFolder}>Choose folder…</button>
          </>
        ) : (
          <span className="hint">In the browser, files go to your Downloads folder.</span>
        )}
      </div>
      <div className="col gap actions">
        <button className="primary" disabled={!p.clipCount || !!p.busy} onClick={p.onExportClips}>
          Export {p.clipCount} checked clip{p.clipCount === 1 ? "" : "s"}
        </button>
        <div className="row gap">
          <button disabled={!p.hasSelection || !!p.busy} onClick={p.onExportSelection}>
            Export selection
          </button>
          <button disabled={!!p.busy} onClick={p.onExportFile}>
            Export whole file
          </button>
        </div>
      </div>
      {p.busy && <p className="hint">{p.busy}</p>}
      {p.lastExport.length > 0 && (
        <div className="export-log">
          <strong>Wrote {p.lastExport.length} file{p.lastExport.length === 1 ? "" : "s"}</strong>
          <ul>
            {p.lastExport.slice(0, 50).map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
