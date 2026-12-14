import { useEffect, useMemo, useRef, useState } from "react";
import { player } from "../audio/player";
import { EQ_TYPES, EqBand, EqBandType, EqSettings, bandResponseDb, bandUsesGain, defaultEq, eqResponseDb } from "../dsp/eq";
import { Param, Toggle } from "./Param";

interface Props {
  eq: EqSettings;
  sampleRate: number;
  staticSpectrum: Float64Array | null; // dB, bins of a 4096 point FFT
  onChange: (eq: EqSettings) => void;
  onPreview?: () => void;
  onApply?: () => void;
  bypass?: boolean;
  onBypass?: (b: boolean) => void;
  targetLabel?: string;
  /** Inside a rack device: no bypass, preview or apply of its own. */
  embedded?: boolean;
}

const BAND_COLORS = ["#ff6b6b", "#ffa94d", "#ffd43b", "#69db7c", "#38d9a9", "#4dabf7", "#9775fa", "#f783ac"];
const F_MIN = 20, F_MAX = 20000;
const N_POINTS = 360;
const PAD = { l: 34, r: 8, t: 8, b: 18 };

export function EqPanel(p: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [range, setRange] = useState(18); // +/- dB shown
  const [selected, setSelected] = useState(0);
  const freqs = useMemo(() => Float64Array.from({ length: N_POINTS }, (_, i) => F_MIN * Math.pow(F_MAX / F_MIN, i / (N_POINTS - 1))), []);
  const fs = p.sampleRate;
  const latest = useRef(p);
  latest.current = p;

  const setBand = (i: number, patch: Partial<EqBand>) => {
    const bands = p.eq.bands.map((b, k) => (k === i ? { ...b, ...patch } : b));
    p.onChange({ ...p.eq, bands });
  };

  // Geometry helpers shared by drawing and mouse handling.
  const geo = (w: number, h: number) => {
    const iw = w - PAD.l - PAD.r, ih = h - PAD.t - PAD.b;
    return {
      x: (f: number) => PAD.l + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * iw,
      f: (x: number) => F_MIN * Math.pow(F_MAX / F_MIN, (x - PAD.l) / iw),
      y: (db: number) => PAD.t + ih / 2 - (db / range) * (ih / 2),
      db: (y: number) => -((y - PAD.t - ih / 2) / (ih / 2)) * range,
      iw,
      ih,
    };
  };

  const nodeDb = (b: EqBand) => (bandUsesGain(b.type) ? b.gain : 0);

  useEffect(() => {
    let raf = 0;
    const spec = new Float32Array(player.analyserFftSize / 2);
    const draw = () => {
      const c = canvas.current;
      if (!c) return;
      const cur = latest.current;
      const w = c.clientWidth, h = c.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== w * dpr || c.height !== h * dpr) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      const g = c.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const G = geo(w, h);
      g.fillStyle = "#121419";
      g.fillRect(0, 0, w, h);

      // Grid.
      g.font = "9px ui-monospace, monospace";
      for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
        const x = G.x(f);
        g.fillStyle = "#232631";
        g.fillRect(Math.round(x), PAD.t, 1, G.ih);
        g.fillStyle = "#6b7280";
        g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x - 8, h - 5);
      }
      const dbStep = range > 12 ? 6 : 3;
      for (let d = -range; d <= range; d += dbStep) {
        const y = G.y(d);
        g.fillStyle = d === 0 ? "#3a3f4d" : "#1f222b";
        g.fillRect(PAD.l, Math.round(y), G.iw, 1);
        g.fillStyle = "#6b7280";
        g.fillText(`${d > 0 ? "+" : ""}${d}`, 4, y + 3);
      }

      // Spectrum: live while playing, otherwise the analysed selection.
      const live = player.spectrum(spec);
      const bins = live ? spec : cur.staticSpectrum;
      if (bins && bins.length) {
        const binHz = (live ? player.sampleRate : cur.sampleRate) / ((bins.length - (live ? 0 : 1)) * 2);
        g.beginPath();
        g.moveTo(PAD.l, PAD.t + G.ih);
        for (let x = PAD.l; x <= PAD.l + G.iw; x += 2) {
          const f = G.f(x);
          const k = Math.min(bins.length - 1, Math.max(1, Math.round(f / binHz)));
          // Map -96..0 dBFS (with a +4.5 dB/oct tilt so it reads like a pink-weighted analyser) onto the panel.
          const v = bins[k] + 4.5 * Math.log2(f / 1000);
          const t = Math.max(0, Math.min(1, (v + 96) / 96));
          g.lineTo(x, PAD.t + G.ih - t * G.ih);
        }
        g.lineTo(PAD.l + G.iw, PAD.t + G.ih);
        g.closePath();
        g.fillStyle = live ? "rgba(94, 200, 248, 0.22)" : "rgba(120, 130, 150, 0.18)";
        g.fill();
      }

      // Per band curves.
      cur.eq.bands.forEach((b, i) => {
        if (!b.enabled) return;
        const r = bandResponseDb(b, freqs, fs);
        g.beginPath();
        for (let k = 0; k < freqs.length; k++) {
          const x = G.x(freqs[k]), y = G.y(Math.max(-range * 1.5, Math.min(range * 1.5, r[k])));
          if (k === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.strokeStyle = BAND_COLORS[i] + "55";
        g.lineWidth = 1;
        g.stroke();
      });

      // Total.
      const total = eqResponseDb(cur.bypass ? defaultEq() : cur.eq, freqs, fs);
      g.beginPath();
      for (let k = 0; k < freqs.length; k++) {
        const x = G.x(freqs[k]), y = G.y(Math.max(-range * 1.5, Math.min(range * 1.5, total[k])));
        if (k === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.strokeStyle = cur.bypass ? "#666" : "#ffcf5a";
      g.lineWidth = 2;
      g.stroke();
      g.lineWidth = 1;

      // Nodes.
      cur.eq.bands.forEach((b, i) => {
        const x = G.x(b.freq), y = G.y(nodeDb(b));
        g.beginPath();
        g.arc(x, y, i === selected ? 9 : 7, 0, Math.PI * 2);
        g.fillStyle = b.enabled ? BAND_COLORS[i] : "#2a2e39";
        g.fill();
        g.strokeStyle = b.enabled ? "#fff" : BAND_COLORS[i];
        g.lineWidth = i === selected ? 2 : 1;
        g.stroke();
        g.lineWidth = 1;
        g.fillStyle = b.enabled ? "#111" : BAND_COLORS[i];
        g.font = "bold 9px system-ui";
        g.fillText(String(i + 1), x - 2.5, y + 3);
      });
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [freqs, fs, range, selected]);

  const drag = useRef<{ band: number } | null>(null);
  const local = (e: React.PointerEvent | React.WheelEvent | React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, G: geo(r.width, r.height) };
  };
  const nearest = (x: number, y: number, G: ReturnType<typeof geo>) => {
    let best = -1, bd = 14;
    p.eq.bands.forEach((b, i) => {
      const d = Math.hypot(G.x(b.freq) - x, G.y(nodeDb(b)) - y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  };

  const onDown = (e: React.PointerEvent) => {
    const { x, y, G } = local(e);
    const i = nearest(x, y, G);
    if (i < 0) return;
    setSelected(i);
    if (e.altKey) {
      setBand(i, { gain: 0 });
      return;
    }
    drag.current = { band: i };
    canvas.current!.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const { x, y, G } = local(e);
    const i = drag.current.band;
    const b = p.eq.bands[i];
    const freq = Math.round(Math.min(F_MAX, Math.max(F_MIN, G.f(x))));
    const patch: Partial<EqBand> = { freq, enabled: true };
    if (bandUsesGain(b.type)) patch.gain = Math.round(Math.max(-range, Math.min(range, G.db(y))) * 10) / 10;
    setBand(i, patch);
  };
  const onUp = () => (drag.current = null);
  const onWheel = (e: React.WheelEvent) => {
    const { x, y, G } = local(e);
    const i = nearest(x, y, G);
    if (i < 0) return;
    const b = p.eq.bands[i];
    setSelected(i);
    setBand(i, { q: Math.min(18, Math.max(0.1, +(b.q * Math.exp(-e.deltaY * 0.002)).toFixed(2))) });
  };
  const onDouble = (e: React.MouseEvent) => {
    const { x, y, G } = local(e);
    const i = nearest(x, y, G);
    if (i >= 0) {
      setBand(i, { enabled: !p.eq.bands[i].enabled });
      return;
    }
    // Double-click empty space: switch on the first unused bell at that spot.
    const free = p.eq.bands.findIndex((b) => !b.enabled && b.type === "bell");
    if (free >= 0) {
      setSelected(free);
      setBand(free, { enabled: true, freq: Math.round(G.f(x)), gain: Math.round(G.db(y) * 10) / 10 });
    }
  };

  const b = p.eq.bands[selected];
  return (
    <div className={`panel eq-panel${p.embedded ? " embedded" : ""}`}>
      <div className="panel-head">
        {!p.embedded && <h3>EQ Eight</h3>}
        <div className="row gap">
          {!p.embedded && <Toggle label="Bypass" value={!!p.bypass} onChange={(v) => p.onBypass?.(v)} />}
          <select value={range} onChange={(e) => setRange(+e.target.value)} title="Display range">
            <option value={6}>±6 dB</option>
            <option value={12}>±12 dB</option>
            <option value={18}>±18 dB</option>
            <option value={30}>±30 dB</option>
          </select>
          <button onClick={() => p.onChange(defaultEq())} title="Switch all bands off and reset them">Reset</button>
        </div>
      </div>
      <canvas
        ref={canvas}
        className="eq-canvas"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onWheel={onWheel}
        onDoubleClick={onDouble}
        title="Drag a node to move it, scroll on it to change Q, double-click to switch a band on or off, Alt-click to zero its gain"
      />
      <div className="band-tabs">
        {p.eq.bands.map((band, i) => (
          <button
            key={band.id}
            className={`band-tab${i === selected ? " sel" : ""}${band.enabled ? " on" : ""}`}
            style={{ borderColor: BAND_COLORS[i] }}
            onClick={() => setSelected(i)}
            onDoubleClick={() => setBand(i, { enabled: !band.enabled })}
          >
            <span className="dot" style={{ background: band.enabled ? BAND_COLORS[i] : "transparent", borderColor: BAND_COLORS[i] }} />
            {i + 1}
          </button>
        ))}
      </div>
      <div className="band-editor">
        <div className="row gap">
          <Toggle label={b.enabled ? "On" : "Off"} value={b.enabled} onChange={(v) => setBand(selected, { enabled: v })} />
          <select value={b.type} onChange={(e) => setBand(selected, { type: e.target.value as EqBandType })}>
            {EQ_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
          {(b.type === "lowCut" || b.type === "highCut") && (
            <select value={b.slope} onChange={(e) => setBand(selected, { slope: +e.target.value as 12 | 24 | 48 })}>
              <option value={12}>12 dB/oct</option>
              <option value={24}>24 dB/oct</option>
              <option value={48}>48 dB/oct</option>
            </select>
          )}
        </div>
        <Param label="Freq" value={b.freq} min={20} max={20000} log unit="Hz" digits={0} onChange={(v) => setBand(selected, { freq: Math.round(v), enabled: true })} />
        <Param label="Gain" value={b.gain} min={-24} max={24} step={0.1} unit="dB" disabled={!bandUsesGain(b.type)} onChange={(v) => setBand(selected, { gain: v, enabled: true })} />
        <Param label="Q" value={b.q} min={0.1} max={18} log unit="" digits={2} onChange={(v) => setBand(selected, { q: v })} />
        <Param label="Output" value={p.eq.outputGain} min={-24} max={24} step={0.1} unit="dB" onChange={(v) => p.onChange({ ...p.eq, outputGain: v })} />
      </div>
      {!p.embedded && (
      <div className="row gap actions">
        <button onClick={p.onPreview} title="Play the target through the EQ">▶ Preview</button>
        <button className="primary" onClick={p.onApply}>
          Apply to {p.targetLabel}
        </button>
      </div>
      )}
    </div>
  );
}
