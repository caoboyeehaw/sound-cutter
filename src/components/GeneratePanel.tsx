import { useEffect, useMemo, useState } from "react";
import { PROMPT_GROUPS, PROMPT_PRESETS, DEFAULT_NEGATIVE } from "../ai/prompts";
import { decodeAudio } from "../audio/decode";
import { AudioData, lengthOf } from "../dsp/audio";
import * as E from "../dsp/edit";
import { DEFAULT_NOISE, EnvelopeShape, FilterMode, NOISE_PRESETS, NoiseColor, NoiseParams, generateNoise } from "../dsp/noise";
import { AiHealth, AiSettings, aiGenerate, aiHealth, generatedFolder, isTauri, loadAiSettings, saveAiSettings } from "../platform";
import { Param, Toggle } from "./Param";

interface Props {
  /** Open the sound as a new document. */
  onCreate: (name: string, audio: AudioData) => void;
  /** Play a sound without opening it. */
  onPreview: (audio: AudioData) => void;
  say: (text: string, error?: boolean) => void;
}

type Mode = "noise" | "ai";

const newSeed = () => Math.floor(Math.random() * 1_000_000);
const slug = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? ["sound"]).slice(0, 6).join("_");

export function GeneratePanel(p: Props) {
  const [mode, setMode] = useState<Mode>("noise");
  return (
    <div className="panel gen-panel">
      <div className="seg wide">
        <button className={mode === "noise" ? "sel" : ""} onClick={() => setMode("noise")}>
          Noise & textures
        </button>
        <button className={mode === "ai" ? "sel" : ""} onClick={() => setMode("ai")}>
          AI sounds
        </button>
      </div>
      {mode === "noise" ? <NoiseSection {...p} /> : <AiSection {...p} />}
    </div>
  );
}

// ---------------------------------------------------------------- Noise

function NoiseSection(p: Props) {
  const [params, setParams] = useState<NoiseParams>({ ...DEFAULT_NOISE });
  const [preset, setPreset] = useState("White noise");
  const set = (patch: Partial<NoiseParams>) => setParams((x) => ({ ...x, ...patch }));
  const groups = useMemo(() => [...new Set(NOISE_PRESETS.map((x) => x.group))], []);
  const choose = (name: string) => {
    const pr = NOISE_PRESETS.find((x) => x.name === name);
    if (!pr) return;
    setPreset(name);
    setParams({ ...DEFAULT_NOISE, ...pr.params, seed: params.seed });
  };
  const render = () => generateNoise(params);
  const sweep = params.freqStart !== params.freqEnd;

  return (
    <>
      <label className="field">
        Preset
        <select value={preset} onChange={(e) => choose(e.target.value)}>
          {groups.flatMap((g) => [
            // Disabled header rows instead of <optgroup>: some WebKitGTK versions draw optgroup labels wrong.
            <option key={`g-${g}`} disabled>
              — {g} —
            </option>,
            ...NOISE_PRESETS.filter((x) => x.group === g).map((x) => <option key={x.name}>{x.name}</option>),
          ])}
        </select>
      </label>
      <div className="row gap wrap">
        <label className="field">
          Colour
          <select value={params.color} onChange={(e) => set({ color: e.target.value as NoiseColor })}>
            {(["white", "pink", "brown", "blue", "violet", "velvet"] as NoiseColor[]).map((c) => (
              <option key={c} value={c}>
                {c[0].toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Filter
          <select value={params.filter} onChange={(e) => set({ filter: e.target.value as FilterMode })}>
            <option value="none">None</option>
            <option value="lowpass">Low-pass</option>
            <option value="highpass">High-pass</option>
            <option value="bandpass">Band-pass</option>
          </select>
        </label>
        <label className="field">
          Shape
          <select value={params.envelope} onChange={(e) => set({ envelope: e.target.value as EnvelopeShape })}>
            <option value="flat">Flat</option>
            <option value="decay">Decay</option>
            <option value="burst">Burst</option>
            <option value="swell">Swell</option>
            <option value="swellDecay">Swell and fall</option>
          </select>
        </label>
      </div>
      <Param label="Length" value={params.seconds} min={0.05} max={60} log unit="s" digits={2} onChange={(seconds) => set({ seconds })} />
      <Param label="Level" value={params.levelDb} min={-48} max={0} step={0.1} unit="dB" onChange={(levelDb) => set({ levelDb })} title="Peak level" />
      {params.filter !== "none" && (
        <>
          <Param label={sweep ? "Freq start" : "Freq"} value={params.freqStart} min={20} max={20000} log unit="Hz" digits={0} onChange={(v) => set(sweep ? { freqStart: v } : { freqStart: v, freqEnd: v })} />
          <Param label="Freq end" value={params.freqEnd} min={20} max={20000} log unit="Hz" digits={0} onChange={(freqEnd) => set({ freqEnd })} title="Set different from the start for a filter sweep (risers, whooshes)" />
          <Param label="Res" value={params.q} min={0.3} max={20} log digits={2} onChange={(q) => set({ q })} title="Resonance (Q)" />
        </>
      )}
      {(params.envelope === "decay" || params.envelope === "burst" || params.envelope === "swellDecay") && (
        <Param label="Decay" value={params.decaySec} min={0.01} max={20} log unit="s" digits={2} onChange={(decaySec) => set({ decaySec })} title="Time to fall 60 dB" />
      )}
      <Param label="Flutter" value={params.lfoHz} min={0} max={40} step={0.05} unit="Hz" digits={2} onChange={(lfoHz) => set({ lfoHz })} title="Tremolo speed: around 15-25 Hz sounds like rotor blades" />
      {params.lfoHz > 0 && <Param label="Depth" value={Math.round(params.lfoDepth * 100)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set({ lfoDepth: v / 100 })} />}
      <Param label="Gusts" value={Math.round(params.wander * 100)} min={0} max={100} step={1} unit="%" digits={0} onChange={(v) => set({ wander: v / 100 })} title="Slow random swells in level, like wind" />
      <Param label="Crackle" value={params.crackle} min={0} max={2000} step={1} unit="/s" digits={0} onChange={(crackle) => set({ crackle })} title="Random clicks per second: fire, rain, static" />
      <div className="toggles">
        <Toggle label="Stereo" value={params.stereo} onChange={(stereo) => set({ stereo })} />
        <Toggle label="Loop" value={params.loop} onChange={(loop) => set({ loop })} title="Crossfade the end into the start so it repeats without a click" />
        <button onClick={() => set({ seed: newSeed() })} title={`Seed ${params.seed}`}>
          🎲 New variation
        </button>
      </div>
      <div className="row gap actions">
        <button onClick={() => p.onPreview(render())}>▶ Preview</button>
        <button className="primary" onClick={() => p.onCreate(`${slug(preset)}_${params.seed}`, render())}>
          Create sound
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- AI

interface Made {
  name: string;
  seconds: number;
}

function AiSection(p: Props) {
  const [settings, setSettings] = useState<AiSettings>(loadAiSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [health, setHealth] = useState<AiHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [preset, setPreset] = useState("");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState(DEFAULT_NEGATIVE);
  const [seconds, setSeconds] = useState(4);
  const [steps, setSteps] = useState(100);
  const [cfg, setCfg] = useState(4);
  const [seed, setSeed] = useState<number | null>(null);
  const [count, setCount] = useState(1);
  const [trim, setTrim] = useState(true);
  const [normalize, setNormalize] = useState(true);
  const [loop, setLoop] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [made, setMade] = useState<Made[]>([]);
  const [folder, setFolder] = useState("");

  useEffect(() => {
    generatedFolder().then(setFolder).catch(() => {});
  }, []);

  const check = async (s = settings) => {
    setHealthError(null);
    try {
      setHealth(await aiHealth(s));
    } catch (e) {
      setHealth(null);
      setHealthError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSettings = (s: AiSettings) => {
    setSettings(s);
    saveAiSettings(s);
  };

  const choose = (name: string) => {
    setPreset(name);
    const pr = PROMPT_PRESETS.find((x) => x.name === name);
    if (!pr) return;
    setPrompt(pr.prompt);
    setSeconds(pr.seconds);
    setLoop(!!pr.loop);
  };

  const maxSeconds = health?.maxSeconds ?? 30;

  const post = (a: AudioData) => {
    let out = a;
    if (trim) out = E.trimSilence(out, -60, 5);
    if (loop && lengthOf(out) > out.sampleRate * 0.5) out = E.makeLoop(out, 0, lengthOf(out), Math.min(500, (lengthOf(out) / out.sampleRate) * 125));
    if (normalize && lengthOf(out)) out = E.normalize(out, 0, lengthOf(out), -1);
    if (!loop) out = E.declick(out, 2);
    return out;
  };

  const generate = async () => {
    if (!prompt.trim()) return p.say("Describe the sound first.", true);
    const base = seed ?? newSeed();
    const ok: Made[] = [];
    try {
      for (let i = 0; i < count; i++) {
        setBusy(count > 1 ? `Generating ${i + 1} of ${count}…` : "Generating…");
        const file = await aiGenerate(settings, { prompt: prompt.trim(), negativePrompt: negative.trim(), seconds: Math.min(seconds, maxSeconds), steps, cfg, seed: base + i });
        const audio = post(await decodeAudio(file.bytes));
        const name = `${slug(preset || prompt)}_${base + i}`;
        p.onCreate(name, audio);
        ok.push({ name, seconds: lengthOf(audio) / audio.sampleRate });
      }
      p.say(`Generated ${ok.length} sound${ok.length === 1 ? "" : "s"}`);
    } catch (e) {
      p.say(e instanceof Error ? e.message : String(e), true);
      check();
    } finally {
      setMade((m) => [...ok.reverse(), ...m].slice(0, 30));
      setBusy(null);
    }
  };

  return (
    <>
      <div className={`ai-status${health ? " ok" : healthError ? " bad" : ""}`}>
        {health ? (
          <span>
            Connected: <strong>{health.model}</strong>
            {health.license ? ` · ${health.license}` : ""}
          </span>
        ) : healthError ? (
          <span>{healthError}</span>
        ) : (
          <span>Checking the AI server…</span>
        )}
        <span className="row gap">
          <button onClick={() => check()}>Check</button>
          <button onClick={() => setShowSettings((v) => !v)}>{showSettings ? "Hide settings" : "Settings"}</button>
        </span>
      </div>
      {showSettings && (
        <div className="ai-settings col gap">
          <label className="field">
            Server
            <input className="text" value={settings.server} onChange={(e) => saveSettings({ ...settings, server: e.target.value })} onBlur={() => check()} spellCheck={false} />
          </label>
          <label className="field">
            Token
            <input className="text" type="password" value={settings.token} placeholder="Only if you started the server with --token" onChange={(e) => saveSettings({ ...settings, token: e.target.value })} onBlur={() => check()} />
          </label>
          <p className="hint">
            The AI server runs a Hugging Face model on your own GPU (or a GPU computer you point this at). Start it with <code>ai-server/start</code>; the setup is in <code>ai-server/README.md</code>.
          </p>
        </div>
      )}

      <label className="field">
        Game sound
        <select value={preset} onChange={(e) => choose(e.target.value)}>
          <option value="">Custom prompt…</option>
          {PROMPT_GROUPS.flatMap((g) => [
            <option key={`g-${g}`} disabled>
              — {g} —
            </option>,
            ...PROMPT_PRESETS.filter((x) => x.group === g).map((x) => <option key={x.name}>{x.name}</option>),
          ])}
        </select>
      </label>
      <label className="field">
        Describe the sound
        <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. heavy tank cannon firing, big low boom, metallic ring, outdoors" />
      </label>
      <label className="field">
        Avoid
        <input className="text" value={negative} onChange={(e) => setNegative(e.target.value)} title="Used by models that support a negative prompt" />
      </label>
      <Param label="Length" value={Math.min(seconds, maxSeconds)} min={0.5} max={maxSeconds} step={0.5} unit="s" onChange={setSeconds} />
      <Param label="Steps" value={steps} min={10} max={250} step={1} digits={0} onChange={setSteps} title="More steps: slower, sometimes cleaner" />
      <Param label="Guidance" value={cfg} min={1} max={12} step={0.1} onChange={setCfg} title="How closely to follow the prompt" />
      <Param label="Variations" value={count} min={1} max={6} step={1} digits={0} onChange={setCount} />
      <div className="row gap">
        <label className="field grow">
          Seed
          <input className="text" value={seed ?? ""} placeholder="Random" onChange={(e) => setSeed(e.target.value.trim() === "" || !Number.isFinite(+e.target.value) ? null : Math.floor(+e.target.value))} />
        </label>
        <button onClick={() => setSeed(newSeed())}>🎲</button>
      </div>
      <div className="toggles">
        <Toggle label="Trim silence" value={trim} onChange={setTrim} />
        <Toggle label="Normalize" value={normalize} onChange={setNormalize} title="Peak at -1 dB" />
        <Toggle label="Make loop" value={loop} onChange={setLoop} title="Crossfade the end into the start: for engine, rotor and ambience loops" />
      </div>
      <div className="row gap actions">
        <button className="primary" onClick={generate} disabled={!!busy || !prompt.trim()}>
          {busy ?? `Generate${count > 1 ? ` ${count}` : ""}`}
        </button>
      </div>
      {busy && <p className="hint">The first sound after starting the server can take a few minutes while the model loads.</p>}
      {made.length > 0 && (
        <div className="export-log">
          <strong>Made this session</strong>
          <ul>
            {made.map((m, i) => (
              <li key={i}>
                {m.name} · {m.seconds.toFixed(1)} s
              </li>
            ))}
          </ul>
          {isTauri && folder && <p className="hint">Originals are saved in {folder}</p>}
        </div>
      )}
    </>
  );
}
