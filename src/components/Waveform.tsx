import { useEffect, useMemo, useRef, useState } from "react";
import { AudioData, lengthOf } from "../dsp/audio";
import { player } from "../audio/player";
import { LABEL_COLORS } from "../clips";
import type { Clip, Range } from "../types";

interface Props {
  audio: AudioData;
  clips: Clip[];
  selection: Range | null;
  cursor: number;
  view: Range;
  activeClipId: string | null;
  onSelect: (sel: Range | null, cursor: number) => void;
  onView: (v: Range) => void;
  onClipEdge: (id: string, edge: "start" | "end", pos: number, done: boolean) => void;
  onClipClick: (id: string) => void;
  onSeek: (pos: number) => void;
}

const RULER = 20;
const LANE = 22;
const BLOCK = 256;

interface Peaks {
  min: Float32Array[];
  max: Float32Array[];
}

function buildPeaks(a: AudioData): Peaks {
  const n = lengthOf(a);
  const blocks = Math.ceil(n / BLOCK);
  const min: Float32Array[] = [];
  const max: Float32Array[] = [];
  for (const ch of a.channels) {
    const mn = new Float32Array(blocks);
    const mx = new Float32Array(blocks);
    for (let b = 0; b < blocks; b++) {
      let lo = 1, hi = -1;
      const e = Math.min(n, (b + 1) * BLOCK);
      for (let i = b * BLOCK; i < e; i++) {
        const v = ch[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      mn[b] = lo;
      mx[b] = hi;
    }
    min.push(mn);
    max.push(mx);
  }
  return { min, max };
}

function niceStep(seconds: number) {
  const steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  return steps.find((s) => s >= seconds) ?? 600;
}

export function formatTime(seconds: number, precise = true) {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(precise ? 3 : 1).padStart(precise ? 6 : 4, "0")}`;
}

export function Waveform(p: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 300 });
  const peaks = useMemo(() => buildPeaks(p.audio), [p.audio]);
  const n = lengthOf(p.audio);
  const fs = p.audio.sampleRate;
  const latest = useRef(p);
  latest.current = p;

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const spp = Math.max(1e-3, (p.view.end - p.view.start) / size.w); // samples per pixel
  const xOf = (s: number) => (s - p.view.start) / spp;
  const sOf = (x: number) => Math.round(p.view.start + x * spp);

  // Static layer: ruler, clip lane, waveform, clips, selection.
  useEffect(() => {
    const c = base.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { w, h } = size;
    g.fillStyle = "#14161c";
    g.fillRect(0, 0, w, h);

    // Ruler.
    g.fillStyle = "#1c1f27";
    g.fillRect(0, 0, w, RULER);
    const secPerPx = spp / fs;
    const step = niceStep(secPerPx * 90);
    const t0 = Math.floor(p.view.start / fs / step) * step;
    g.font = "10px ui-monospace, monospace";
    for (let t = t0; t * fs < p.view.end; t += step) {
      const x = xOf(t * fs);
      if (x < -50) continue;
      g.fillStyle = "#3a3f4b";
      g.fillRect(Math.round(x), RULER - 6, 1, 6);
      g.fillStyle = "#8b93a5";
      g.fillText(step < 0.01 ? `${(t * 1000).toFixed(0)}ms` : formatTime(t, step < 1), x + 3, 12);
    }

    // Clip lane.
    const laneY = RULER;
    g.fillStyle = "#191b22";
    g.fillRect(0, laneY, w, LANE);
    const waveTop = RULER + LANE;
    const waveH = h - waveTop;
    const chans = p.audio.channels.length;
    const chH = waveH / chans;

    for (const clip of p.clips) {
      const x0 = xOf(clip.start), x1 = xOf(clip.end);
      if (x1 < 0 || x0 > w) continue;
      const col = LABEL_COLORS[clip.label] ?? "#5fa8d3";
      const active = clip.id === p.activeClipId;
      g.globalAlpha = active ? 0.22 : 0.1;
      g.fillStyle = col;
      g.fillRect(x0, waveTop, x1 - x0, waveH);
      g.globalAlpha = clip.checked ? 1 : 0.4;
      g.fillRect(x0, laneY + 2, Math.max(2, x1 - x0), LANE - 4);
      g.globalAlpha = 1;
      g.fillStyle = "#101216";
      g.save();
      g.beginPath();
      g.rect(x0 + 3, laneY, Math.max(0, x1 - x0 - 6), LANE);
      g.clip();
      g.font = "11px system-ui, sans-serif";
      g.fillText(clip.name, x0 + 4, laneY + 15);
      g.restore();
      g.fillStyle = col;
      g.fillRect(x0, waveTop, 1, waveH);
      g.fillRect(x1 - 1, waveTop, 1, waveH);
      if (active) {
        g.strokeStyle = "#fff";
        g.strokeRect(x0 + 0.5, laneY + 1.5, x1 - x0 - 1, LANE - 3);
      }
    }

    // Waveform.
    for (let ch = 0; ch < chans; ch++) {
      const mid = waveTop + chH * ch + chH / 2;
      const amp = chH / 2 - 4;
      g.fillStyle = "#232733";
      g.fillRect(0, Math.round(mid), w, 1);
      if (ch > 0) {
        g.fillStyle = "#2b2f3b";
        g.fillRect(0, Math.round(waveTop + chH * ch), w, 1);
      }
      g.fillStyle = "#5ec8f8";
      g.strokeStyle = "#5ec8f8";
      const data = p.audio.channels[ch];
      if (spp < 1.5) {
        // Draw individual samples as a line.
        g.beginPath();
        const s0 = Math.max(0, Math.floor(p.view.start) - 1);
        const s1 = Math.min(n, Math.ceil(p.view.end) + 1);
        for (let i = s0; i < s1; i++) {
          const x = xOf(i), y = mid - data[i] * amp;
          if (i === s0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
        if (spp < 0.15) for (let i = s0; i < s1; i++) g.fillRect(xOf(i) - 1.5, mid - data[i] * amp - 1.5, 3, 3);
      } else {
        for (let x = 0; x < w; x++) {
          const a = Math.max(0, Math.floor(p.view.start + x * spp));
          const b = Math.min(n, Math.floor(p.view.start + (x + 1) * spp));
          if (a >= n) break;
          let lo = 1, hi = -1;
          if (spp >= BLOCK * 2) {
            const ba = Math.floor(a / BLOCK), bb = Math.max(ba + 1, Math.floor(b / BLOCK));
            for (let k = ba; k < bb && k < peaks.min[ch].length; k++) {
              if (peaks.min[ch][k] < lo) lo = peaks.min[ch][k];
              if (peaks.max[ch][k] > hi) hi = peaks.max[ch][k];
            }
          } else {
            for (let i = a; i <= b && i < n; i++) {
              const v = data[i];
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
          }
          if (hi < lo) continue;
          const y0 = mid - hi * amp, y1 = mid - lo * amp;
          g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
        }
      }
    }

    // Selection.
    if (p.selection && p.selection.end > p.selection.start) {
      const x0 = xOf(p.selection.start), x1 = xOf(p.selection.end);
      g.fillStyle = "rgba(255, 196, 70, 0.18)";
      g.fillRect(x0, RULER, x1 - x0, h - RULER);
      g.fillStyle = "#ffc446";
      g.fillRect(x0, RULER, 1, h - RULER);
      g.fillRect(x1 - 1, RULER, 1, h - RULER);
    }
    // Cursor.
    g.fillStyle = "#ffffffaa";
    g.fillRect(Math.round(xOf(p.cursor)), RULER, 1, h - RULER);
  }, [p.audio, p.clips, p.selection, p.cursor, p.view, p.activeClipId, size, peaks]);

  // Playhead layer, animated while playing.
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = overlay.current;
      if (c) {
        const dpr = window.devicePixelRatio || 1;
        if (c.width !== size.w * dpr) {
          c.width = size.w * dpr;
          c.height = size.h * dpr;
        }
        const g = c.getContext("2d")!;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, size.w, size.h);
        const cur = latest.current;
        const pos = player.position();
        if (pos >= 0 && player.playing === cur.audio) {
          const sppNow = (cur.view.end - cur.view.start) / size.w;
          const x = (pos - cur.view.start) / sppNow;
          g.fillStyle = "#ff5a5a";
          g.fillRect(Math.round(x), 0, 2, size.h);
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size]);

  // Mouse: drag to select, drag clip edges, click lane to pick a clip, click ruler to seek.
  const drag = useRef<{ mode: "select" | "edge"; anchor: number; id?: string; edge?: "start" | "end" } | null>(null);

  const hitEdge = (x: number, y: number) => {
    if (y < RULER) return null;
    for (const c of p.clips) {
      if (Math.abs(xOf(c.start) - x) < 5) return { id: c.id, edge: "start" as const };
      if (Math.abs(xOf(c.end) - x) < 5) return { id: c.id, edge: "end" as const };
    }
    return null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const s = Math.max(0, Math.min(n, sOf(x)));
    if (y < RULER) {
      p.onSeek(s);
      return;
    }
    const edge = hitEdge(x, y);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (edge) {
      drag.current = { mode: "edge", anchor: s, ...edge };
      return;
    }
    if (y < RULER + LANE) {
      const clip = p.clips.find((c) => s >= c.start && s < c.end);
      if (clip) {
        p.onClipClick(clip.id);
        return;
      }
    }
    if (e.shiftKey && p.selection) {
      const a = Math.abs(s - p.selection.start) > Math.abs(s - p.selection.end) ? p.selection.start : p.selection.end;
      drag.current = { mode: "select", anchor: a };
      p.onSelect({ start: Math.min(a, s), end: Math.max(a, s) }, Math.min(a, s));
      return;
    }
    drag.current = { mode: "select", anchor: s };
    p.onSelect(null, s);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - r.left;
    const s = Math.max(0, Math.min(n, sOf(x)));
    const d = drag.current;
    const el = e.currentTarget as HTMLElement;
    if (!d) {
      el.style.cursor = hitEdge(x, e.clientY - r.top) ? "ew-resize" : e.clientY - r.top < RULER ? "pointer" : "text";
      return;
    }
    if (d.mode === "edge") p.onClipEdge(d.id!, d.edge!, s, false);
    else if (Math.abs(s - d.anchor) > spp * 2) p.onSelect({ start: Math.min(d.anchor, s), end: Math.max(d.anchor, s) }, Math.min(d.anchor, s));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.mode === "edge") {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      p.onClipEdge(d.id!, d.edge!, Math.max(0, Math.min(n, sOf(e.clientX - r.left))), true);
    }
  };

  // Wheel: scroll, ctrl/cmd + wheel: zoom around the mouse.
  useEffect(() => {
    const el = wrap.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cur = latest.current;
      const total = lengthOf(cur.audio);
      const span = cur.view.end - cur.view.start;
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const at = cur.view.start + ((e.clientX - r.left) / r.width) * span;
        const factor = Math.exp(e.deltaY * 0.0025);
        const newSpan = Math.min(total, Math.max(32, span * factor));
        let start = at - ((at - cur.view.start) / span) * newSpan;
        start = Math.max(0, Math.min(total - newSpan, start));
        cur.onView({ start, end: start + newSpan });
      } else {
        const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (span / r.width);
        const start = Math.max(0, Math.min(total - span, cur.view.start + d));
        cur.onView({ start, end: start + span });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div className="waveform" ref={wrap} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
      <canvas ref={base} style={{ width: size.w, height: size.h }} />
      <canvas ref={overlay} className="overlay" style={{ width: size.w, height: size.h }} />
    </div>
  );
}

/** Thin overview of the whole file with the visible window marked; drag to move the view. */
export function Overview({ audio, view, onView }: { audio: AudioData; view: Range; onView: (v: Range) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const peaks = useMemo(() => buildPeaks(audio), [audio]);
  const n = lengthOf(audio);
  useEffect(() => {
    const c = ref.current!;
    const w = c.clientWidth, h = c.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#101216";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#3b6f8f";
    const blocks = peaks.max[0].length;
    for (let x = 0; x < w; x++) {
      const a = Math.floor((x / w) * blocks), b = Math.max(a + 1, Math.floor(((x + 1) / w) * blocks));
      let hi = 0;
      for (const mx of peaks.max) for (let k = a; k < b; k++) hi = Math.max(hi, Math.abs(mx[k] ?? 0));
      for (const mn of peaks.min) for (let k = a; k < b; k++) hi = Math.max(hi, Math.abs(mn[k] ?? 0));
      g.fillRect(x, h / 2 - (hi * h) / 2, 1, Math.max(1, hi * h));
    }
    const x0 = (view.start / n) * w, x1 = (view.end / n) * w;
    g.fillStyle = "rgba(255,255,255,0.12)";
    g.fillRect(x0, 0, Math.max(2, x1 - x0), h);
    g.strokeStyle = "#ffffff55";
    g.strokeRect(x0 + 0.5, 0.5, Math.max(2, x1 - x0) - 1, h - 1);
  }, [audio, view, peaks, n]);
  const move = (e: React.PointerEvent) => {
    if (e.buttons !== 1 && e.type !== "pointerdown") return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const span = view.end - view.start;
    const center = ((e.clientX - r.left) / r.width) * n;
    const start = Math.max(0, Math.min(n - span, center - span / 2));
    onView({ start, end: start + span });
  };
  return <canvas ref={ref} className="overview" onPointerDown={move} onPointerMove={move} />;
}
