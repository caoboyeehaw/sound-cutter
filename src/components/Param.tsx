import { useEffect, useState } from "react";

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  log?: boolean;
  digits?: number;
  onChange: (v: number) => void;
  title?: string;
  disabled?: boolean;
}

const fmt = (v: number, digits: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)}k` : v.toFixed(digits));

/** Slider + editable number. `log` maps the slider logarithmically (for Hz and ms). */
export function Param({ label, value, min, max, step = 0.01, unit = "", log = false, digits = 1, onChange, title, disabled }: Props) {
  const toSlider = (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const fromSlider = (t: number) => (log ? min * Math.pow(max / min, t) : min + t * (max - min));
  const [text, setText] = useState(fmt(value, digits));
  useEffect(() => setText(fmt(value, digits)), [value, digits]);
  const commit = () => {
    let s = text.trim().toLowerCase();
    let mult = 1;
    if (s.endsWith("k")) {
      mult = 1000;
      s = s.slice(0, -1);
    }
    const v = parseFloat(s) * mult;
    if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
    else setText(fmt(value, digits));
  };
  return (
    <label className={`param${disabled ? " disabled" : ""}`} title={title}>
      <span className="param-label">{label}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={log ? 0.001 : step / (max - min)}
        value={toSlider(value)}
        disabled={disabled}
        onChange={(e) => {
          let v = fromSlider(parseFloat(e.target.value));
          if (!log && step) v = Math.round(v / step) * step;
          onChange(+v.toFixed(6));
        }}
        onDoubleClick={(e) => e.currentTarget.blur()}
      />
      <span className="param-value">
        <input
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
        <em>{unit}</em>
      </span>
    </label>
  );
}

export function Toggle({ label, value, onChange, title }: { label: string; value: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <button type="button" className={`toggle${value ? " on" : ""}`} onClick={() => onChange(!value)} title={title} aria-pressed={value}>
      {label}
    </button>
  );
}
