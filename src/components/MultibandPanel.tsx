import { useEffect, useRef, useState } from "react";
import { DynamicsParams, staticCurve } from "../dsp/dynamics";
import { BAND_NAMES, BandSettings, MultibandSettings, defaultMultiband } from "../dsp/multiband";
import { Param, Toggle } from "./Param";

interface Props {
  mb: MultibandSettings;
  onChange: (mb: MultibandSettings) => void;
  reduction: [number, number, number] | null;
  onPreview?: () => void;
  onApply?: () => void;
  bypass?: boolean;
  onBypass?: (b: boolean) => void;
  targetLabel?: string;
  /** Inside a rack device: no bypass, preview or apply of its own. */
  embedded?: boolean;
}

const COLORS = ["#ff8a5b", "#ffd166", "#5ec8f8"];

const PRESETS: Record<string, (m: MultibandSettings) => MultibandSettings> = {
  Neutral: () => defaultMultiband(),
  "Glue (gentle)": (m) => ({
    ...m,
    bands: m.bands.map((b) => ({ ...b, aboveThreshold: -20, aboveRatio: 2, kneeDb: 8, attackMs: 20, releaseMs: 150, belowRatio: 1, makeupDb: 2 })) as MultibandSettings["bands"],
  }),
  "Punch (transients)": (m) => ({
    ...m,
    bands: m.bands.map((b, i) => ({ ...b, aboveThreshold: -24, aboveRatio: 3, kneeDb: 4, attackMs: i === 0 ? 30 : 15, releaseMs: 80, belowRatio: 1, makeupDb: 3 })) as MultibandSettings["bands"],
  }),
  "Squash (OTT style)": (m) => ({
    ...m,
    lowCrossover: 88,
    highCrossover: 2500,
    bands: m.bands.map((b) => ({ ...b, aboveThreshold: -32, aboveRatio: 66, kneeDb: 0, belowThreshold: -40, belowRatio: 4.2, maxUpwardDb: 24, attackMs: 4, releaseMs: 90, makeupDb: 6 })) as MultibandSettings["bands"],
  }),
  "Tame highs (de-ess)": (m) => ({
    ...m,
    highCrossover: 5000,
    bands: m.bands.map((b, i) => ({ ...b, aboveRatio: i === 2 ? 6 : 1, aboveThreshold: -30, attackMs: 1, releaseMs: 60, belowRatio: 1, makeupDb: 0 })) as MultibandSettings["bands"],
  }),
};

function Curve({ band, color }: { band: DynamicsParams; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const s = c.clientWidth;
    const dpr = window.devicePixelRatio || 1;
    c.width = s * dpr;
    c.height = s * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#121419";
    g.fillRect(0, 0, s, s);
    const map = (db: number) => ((db + 72) / 72) * s;
    g.strokeStyle = "#2a2e39";
    for (let d = -60; d < 0; d += 12) {
      g.beginPath();
      g.moveTo(map(d), 0);
      g.lineTo(map(d), s);
      g.moveTo(0, s - map(d));
      g.lineTo(s, s - map(d));
      g.stroke();
    }
    g.strokeStyle = "#444";
    g.beginPath();
    g.moveTo(0, s);
    g.lineTo(s, 0);
    g.stroke();
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.beginPath();
    for (let x = 0; x <= s; x++) {
      const inDb = (x / s) * 72 - 72;
      const out = staticCurve(inDb, band) + band.makeupDb;
      const y = s - map(Math.max(-72, Math.min(6, out)));
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }, [band, color]);
  return <canvas ref={ref} className="dyn-curve" title="Input level (across) to output level (up)" />;
}

export function MultibandPanel(p: Props) {
  const [sel, setSel] = useState(0);
  const setBand = (i: number, patch: Partial<BandSettings>) => {
    const bands = p.mb.bands.map((b, k) => (k === i ? { ...b, ...patch } : b)) as MultibandSettings["bands"];
    p.onChange({ ...p.mb, bands });
  };
  const b = p.mb.bands[sel];
  return (
    <div className={`panel mb-panel${p.embedded ? " embedded" : ""}`}>
      <div className="panel-head">
        {!p.embedded && <h3>Multiband</h3>}
        <div className="row gap">
          {!p.embedded && <Toggle label="Bypass" value={!!p.bypass} onChange={(v) => p.onBypass?.(v)} />}
          <select value="" onChange={(e) => e.target.value && p.onChange(PRESETS[e.target.value](p.mb))}>
            <option value="">Presets…</option>
            {Object.keys(PRESETS).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="crossovers">
        <Param label="Low / Mid" value={p.mb.lowCrossover} min={30} max={1000} log unit="Hz" digits={0} onChange={(v) => p.onChange({ ...p.mb, lowCrossover: Math.min(v, p.mb.highCrossover * 0.8) })} />
        <Param label="Mid / High" value={p.mb.highCrossover} min={500} max={15000} log unit="Hz" digits={0} onChange={(v) => p.onChange({ ...p.mb, highCrossover: Math.max(v, p.mb.lowCrossover * 1.25) })} />
        <Param label="Output" value={p.mb.outputDb} min={-24} max={24} step={0.1} unit="dB" onChange={(v) => p.onChange({ ...p.mb, outputDb: v })} />
      </div>
      <div className="band-cards">
        {p.mb.bands.map((band, i) => (
          <div key={i} className={`band-card${i === sel ? " sel" : ""}`} style={{ borderTopColor: COLORS[i] }} onClick={() => setSel(i)}>
            <div className="band-head">
              <strong style={{ color: COLORS[i] }}>{BAND_NAMES[i]}</strong>
              <span className="row" onClick={(e) => e.stopPropagation()}>
                <Toggle label="On" value={band.enabled} onChange={(v) => setBand(i, { enabled: v })} title="Process this band (off = passes through)" />
                <Toggle label="S" value={band.solo} onChange={(v) => setBand(i, { solo: v })} title="Solo" />
                <Toggle label="M" value={band.mute} onChange={(v) => setBand(i, { mute: v })} title="Mute" />
              </span>
            </div>
            <Curve band={band} color={COLORS[i]} />
            <div className="gr" title="Most gain reduction in the last preview or apply">
              <div className="gr-bar" style={{ width: `${Math.min(100, ((p.reduction?.[i] ?? 0) / 24) * 100)}%` }} />
              <span>{p.reduction ? `-${p.reduction[i].toFixed(1)} dB` : "GR"}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="band-editor" style={{ borderTop: `3px solid ${COLORS[sel]}` }}>
        <strong style={{ color: COLORS[sel] }}>{BAND_NAMES[sel]} band</strong>
        <Param label="Above" value={b.aboveThreshold} min={-60} max={0} step={0.5} unit="dB" onChange={(v) => setBand(sel, { aboveThreshold: v })} title="Compress levels above this threshold" />
        <Param label="Ratio" value={b.aboveRatio} min={1} max={100} log unit=":1" digits={1} onChange={(v) => setBand(sel, { aboveRatio: v })} />
        <Param label="Below" value={b.belowThreshold} min={-80} max={0} step={0.5} unit="dB" onChange={(v) => setBand(sel, { belowThreshold: v })} title="Act on levels below this threshold" />
        <Param label="Below ratio" value={b.belowRatio} min={0.25} max={8} log unit=":1" digits={2} onChange={(v) => setBand(sel, { belowRatio: v })} title="Above 1 lifts quiet parts (upward compression), below 1 pushes them down (expansion)" />
        <Param label="Attack" value={b.attackMs} min={0.1} max={300} log unit="ms" digits={1} onChange={(v) => setBand(sel, { attackMs: v })} />
        <Param label="Release" value={b.releaseMs} min={5} max={2000} log unit="ms" digits={0} onChange={(v) => setBand(sel, { releaseMs: v })} />
        <Param label="Knee" value={b.kneeDb} min={0} max={24} step={0.5} unit="dB" onChange={(v) => setBand(sel, { kneeDb: v })} />
        <Param label="Makeup" value={b.makeupDb} min={-12} max={24} step={0.1} unit="dB" onChange={(v) => setBand(sel, { makeupDb: v })} />
        <Param label="Output" value={b.outputDb} min={-24} max={12} step={0.1} unit="dB" onChange={(v) => setBand(sel, { outputDb: v })} />
      </div>
      {!p.embedded && (
      <div className="row gap actions">
        <button onClick={p.onPreview}>▶ Preview</button>
        <button className="primary" onClick={p.onApply}>
          Apply to {p.targetLabel}
        </button>
      </div>
      )}
    </div>
  );
}
