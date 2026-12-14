// Writes demo/sfx-demo.wav: a strip of synthetic sound effects with gaps, for trying smart cut.
// Usage: node scripts/make-demo-wav.mjs [out.wav]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const fs = 48000;
let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const parts = [];
const sec = (s) => Math.round(s * fs);
const silence = (s) => parts.push(new Float32Array(sec(s)));
const make = (s, fn) => {
  const n = sec(s);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = fn(i / fs, i, n);
  parts.push(o);
};
// One pole low pass state helpers.
const lp = (a) => { let y = 0; return (x) => (y += a * (x - y)); };

silence(0.3);
{ const f = lp(0.04); make(0.9, (t) => f(rnd()) * 6 * Math.exp(-t / 0.12) + 0.6 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t / 0.2)); } // impact
silence(0.5);
make(0.05, (t) => rnd() * 0.8 * Math.exp(-t / 0.006)); // click
silence(0.4);
{ const f = lp(0.12); make(1.6, (t, i, n) => f(rnd()) * 1.6 * Math.sin((Math.PI * i) / n) ** 2); } // whoosh
silence(0.5);
make(0.9, (t) => 0.6 * Math.exp(-t / 0.12) * (Math.sin(2 * Math.PI * 329.63 * t) + 0.3 * Math.sin(2 * Math.PI * 659.26 * t))); // pluck E4
silence(0.5);
for (let k = 0; k < 3; k++) make(0.22, (t) => rnd() * 0.85 * Math.exp(-t / 0.04)); // three hits ringing into each other
silence(0.5);
make(1.2, (t) => 0.35 * Math.sin(2 * Math.PI * 440 * t) * Math.min(1, t / 0.02, (1.2 - t) / 0.05)); // tone A4
silence(0.5);
{ let ph = 0; make(2.0, (t) => { ph += (2 * Math.PI * (200 + 1800 * (t / 2) ** 2)) / fs; return (0.15 + 0.5 * (t / 2)) * (0.6 * rnd() * (t / 2) + 0.4 * Math.sin(ph)); }); } // riser
silence(0.4);

const n = parts.reduce((s, p) => s + p.length, 0);
const mono = new Float32Array(n);
let off = 0;
for (const p of parts) { mono.set(p, off); off += p.length; }
let peak = 0;
for (const v of mono) peak = Math.max(peak, Math.abs(v));
const buf = Buffer.alloc(44 + n * 4);
buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write("WAVE", 8); buf.write("fmt ", 12);
buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(fs, 24);
buf.writeUInt32LE(fs * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 4, 40);
for (let i = 0; i < n; i++) {
  const v = Math.round((mono[i] / peak) * 0.89 * 32767);
  buf.writeInt16LE(v, 44 + i * 4);
  buf.writeInt16LE(Math.round(v * 0.9), 46 + i * 4);
}
const out = process.argv[2] ?? "demo/sfx-demo.wav";
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, buf);
console.log(`wrote ${out} (${(n / fs).toFixed(2)} s)`);
