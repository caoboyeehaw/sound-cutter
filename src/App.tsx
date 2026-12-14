import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AutoSplitOptions, AutoSplitResult, joinPath, linksInText, loadAutoSplit, planSplit, saveAutoSplit, stemOf } from "./autosplit";
import { decodeAudio } from "./audio/decode";
import { player } from "./audio/player";
import { clipsFromRegions, cropClips, relabel, shiftClips, uniqueNames } from "./clips";
import { AudioData, durationOf, lengthOf, measure, mixToMono } from "./dsp/audio";
import { sanitizePart } from "./dsp/classify";
import * as E from "./dsp/edit";
import { EqSettings, applyEq, defaultEq, isEqActive } from "./dsp/eq";
import { averageSpectrumDb } from "./dsp/fft";
import { MultibandSettings, applyMultiband, defaultMultiband } from "./dsp/multiband";
import { Rack, emptyRack, isRackActive, runRack } from "./dsp/rack";
import { DEFAULT_SMART_CUT, SmartCutParams, smartCut } from "./dsp/smartcut";
import { encodeWav } from "./dsp/wav";
import { EqPanel } from "./components/EqPanel";
import { GeneratePanel } from "./components/GeneratePanel";
import { DEFAULT_EXPORT, ExportOptions, ExportPanel } from "./components/ExportPanel";
import { IncomingLinks, LinksPanel } from "./components/LinksPanel";
import { MultibandPanel } from "./components/MultibandPanel";
import { RackPanel } from "./components/RackPanel";
import { SmartCutPanel } from "./components/SmartCutPanel";
import { Overview, Waveform, formatTime } from "./components/Waveform";
import { LoadedFile, isTauri, listenForDrops, pickAudioFiles, pickExportFolder, startupFiles, writeAudio } from "./platform";
import { Clip, Doc, Range, uid } from "./types";

type RightTab = "cut" | "eq" | "dyn" | "rack" | "gen" | "export";
type LeftTab = "files" | "links";
const HISTORY = 40;

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

export default function App() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selection, setSelection] = useState<Range | null>(null);
  const [cursor, setCursor] = useState(0);
  const [view, setView] = useState<Range>({ start: 0, end: 1 });
  const [rightTab, setRightTab] = useState<RightTab>("cut");
  const [leftTab, setLeftTab] = useState<LeftTab>("files");
  const [eq, setEq] = useState<EqSettings>(defaultEq);
  const [eqBypass, setEqBypass] = useState(false);
  const [mb, setMb] = useState<MultibandSettings>(defaultMultiband);
  const [mbBypass, setMbBypass] = useState(false);
  const [mbReduction, setMbReduction] = useState<[number, number, number] | null>(null);
  const [rack, setRack] = useState<Rack>(emptyRack);
  const [rackBypass, setRackBypass] = useState(false);
  const [rackReduction, setRackReduction] = useState<Record<string, number>>({});
  const [smart, setSmart] = useState<SmartCutParams>(DEFAULT_SMART_CUT);
  const [prefixes, setPrefixes] = useState<Record<string, string>>({});
  const [exportOpts, setExportOpts] = useState<ExportOptions>(DEFAULT_EXPORT);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<string[]>([]);
  const [clipboard, setClipboard] = useState<AudioData | null>(null);
  const [loop, setLoop] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [gainDb, setGainDb] = useState(3);
  const [fadeCurve, setFadeCurve] = useState<E.FadeCurve>("scurve");
  const [semitones, setSemitones] = useState(-12);
  const [normDb, setNormDb] = useState(-1);
  const [autoSplit, setAutoSplitState] = useState<AutoSplitOptions>(loadAutoSplit);
  const [incoming, setIncoming] = useState<IncomingLinks | null>(null);
  const views = useRef(new Map<string, Range>());

  const doc = docs.find((d) => d.id === activeId) ?? null;
  const audio = doc?.audio ?? null;
  const n = audio ? lengthOf(audio) : 0;
  const prefix = doc ? (prefixes[doc.id] ?? sanitizePart(stem(doc.name))) : "";
  const hasSel = !!selection && selection.end - selection.start > 1;
  const target: [number, number] = hasSel ? [selection!.start, selection!.end] : [0, n];
  const targetLabel = hasSel ? "selection" : "whole file";

  const say = useCallback((text: string, error = false) => {
    setToast({ text, error });
    window.clearTimeout((say as unknown as { t?: number }).t);
    (say as unknown as { t?: number }).t = window.setTimeout(() => setToast(null), error ? 6000 : 2500);
  }, []);

  useEffect(() => {
    player.onEnded = () => setPlaying(false);
  }, []);

  // ---------- Files ----------
  const addFiles = useCallback(
    async (files: LoadedFile[]) => {
      if (!files.length) return;
      let firstId: string | null = null;
      for (const f of files) {
        try {
          const a = await decodeAudio(f.bytes);
          const d: Doc = { id: uid(), name: f.name, path: f.path, audio: a, clips: [], undo: [], redo: [], dirty: false };
          firstId ??= d.id;
          setDocs((ds) => [...ds, d]);
        } catch (e) {
          say(`Couldn't open ${f.name}: ${e instanceof Error ? e.message : e}`, true);
        }
      }
      if (firstId) setActiveId(firstId);
    },
    [say],
  );

  /** Open generated audio as a new, unsaved document. */
  const createDoc = useCallback((name: string, a: AudioData) => {
    const d: Doc = { id: uid(), name, audio: a, clips: [], undo: [], redo: [], dirty: true };
    setDocs((ds) => [...ds, d]);
    setActiveId(d.id);
  }, []);

  const setAutoSplit = (o: AutoSplitOptions) => {
    setAutoSplitState(o);
    saveAutoSplit(o);
  };

  /** Links dropped or pasted on the window go to the link pool, which pulls (and splits) them. */
  const takeLinks = useCallback((urls: string[]) => {
    if (!urls.length) return;
    setLeftTab("links");
    setIncoming({ urls, key: Date.now() + Math.random() });
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    listenForDrops(addFiles, setDropping, takeLinks).then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, [addFiles, takeLinks]);

  // Ctrl+V outside a text box: a link on the clipboard is pulled, otherwise copied audio is pasted.
  const pasteAudio = useRef<() => void>(() => {});
  // True after audio is copied in the editor, until the user copies text or leaves the window.
  // Then Ctrl+V pastes that audio even if an older link is still on the system clipboard.
  const audioCopied = useRef(false);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const urls = linksInText(e.clipboardData?.getData("text") ?? "");
      e.preventDefault();
      if (urls.length && !audioCopied.current) takeLinks(urls);
      else pasteAudio.current();
    };
    const textCopied = () => (audioCopied.current = false);
    window.addEventListener("paste", onPaste);
    window.addEventListener("copy", textCopied);
    window.addEventListener("cut", textCopied);
    window.addEventListener("blur", textCopied);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("copy", textCopied);
      window.removeEventListener("cut", textCopied);
      window.removeEventListener("blur", textCopied);
    };
  }, [takeLinks]);

  const launched = useRef(false);
  useEffect(() => {
    if (launched.current) return;
    launched.current = true;
    startupFiles().then(addFiles).catch((e) => say(String(e), true));
  }, [addFiles, say]);

  const open = async () => {
    try {
      await addFiles(await pickAudioFiles());
    } catch (e) {
      say(String(e), true);
    }
  };

  // Restore or reset the view when the active document changes.
  useEffect(() => {
    if (!doc) return;
    const v = views.current.get(doc.id);
    setView(v && v.end <= lengthOf(doc.audio) ? v : { start: 0, end: Math.max(32, lengthOf(doc.audio)) });
    setSelection(null);
    setCursor(0);
    setActiveClipId(null);
    player.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const changeView = (v: Range) => {
    setView(v);
    if (doc) views.current.set(doc.id, v);
  };

  const closeDoc = (id: string) => {
    const d = docs.find((x) => x.id === id);
    if (d?.dirty && !confirm(`Close ${d.name}? Unexported edits will be lost.`)) return;
    player.stop();
    const rest = docs.filter((x) => x.id !== id);
    setDocs(rest);
    if (activeId === id) setActiveId(rest[0]?.id ?? null);
  };

  // ---------- History ----------
  const commit = useCallback(
    (label: string, nextAudio: AudioData, nextClips: Clip[]) => {
      if (!doc) return;
      player.stop();
      setDocs((ds) =>
        ds.map((d) =>
          d.id !== doc.id
            ? d
            : {
                ...d,
                audio: nextAudio,
                clips: nextClips,
                undo: [...d.undo.slice(-HISTORY + 1), { audio: d.audio, clips: d.clips, label }],
                redo: [],
                dirty: true,
              },
        ),
      );
      const len = lengthOf(nextAudio);
      if (view.end > len) changeView({ start: Math.max(0, len - (view.end - view.start)), end: len });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [doc, view],
  );

  const setClips = (clips: Clip[], label: string) => {
    if (!doc) return;
    setDocs((ds) => ds.map((d) => (d.id !== doc.id ? d : { ...d, clips, undo: [...d.undo.slice(-HISTORY + 1), { audio: d.audio, clips: d.clips, label }], redo: [] })));
  };

  const undo = () => {
    if (!doc?.undo.length) return;
    player.stop();
    const snap = doc.undo[doc.undo.length - 1];
    setDocs((ds) => ds.map((d) => (d.id !== doc.id ? d : { ...d, audio: snap.audio, clips: snap.clips, undo: d.undo.slice(0, -1), redo: [...d.redo, { audio: d.audio, clips: d.clips, label: snap.label }] })));
    say(`Undid ${snap.label}`);
  };
  const redo = () => {
    if (!doc?.redo.length) return;
    player.stop();
    const snap = doc.redo[doc.redo.length - 1];
    setDocs((ds) => ds.map((d) => (d.id !== doc.id ? d : { ...d, audio: snap.audio, clips: snap.clips, redo: d.redo.slice(0, -1), undo: [...d.undo, { audio: d.audio, clips: d.clips, label: snap.label }] })));
    say(`Redid ${snap.label}`);
  };

  // ---------- Edits ----------
  /** Same-length edit over the target range. */
  const edit = (label: string, fn: (a: AudioData, s: number, e: number) => AudioData) => {
    if (!audio || !doc) return;
    const [s, e] = target;
    commit(label, fn(audio, s, e), doc.clips);
  };

  /** Edit that may change the length of the target range. */
  const editRange = (label: string, fn: (part: AudioData) => AudioData) => {
    if (!audio || !doc) return;
    const [s, e] = target;
    const part = fn(E.slice(audio, s, e));
    commit(label, E.replaceRange(audio, s, e, part), shiftClips(doc.clips, s, e - s, lengthOf(part)));
    if (hasSel) setSelection({ start: s, end: s + lengthOf(part) });
  };

  const copy = () => {
    if (!audio || !hasSel) return;
    audioCopied.current = true;
    setClipboard(E.slice(audio, selection!.start, selection!.end));
    say("Copied");
  };
  const cut = () => {
    if (!audio || !doc || !hasSel) return;
    const { start, end } = selection!;
    audioCopied.current = true;
    setClipboard(E.slice(audio, start, end));
    commit("Cut", E.deleteRange(audio, start, end), shiftClips(doc.clips, start, end - start, 0));
    setSelection(null);
    setCursor(start);
  };
  const del = () => {
    if (!audio || !doc || !hasSel) return;
    const { start, end } = selection!;
    commit("Delete", E.deleteRange(audio, start, end), shiftClips(doc.clips, start, end - start, 0));
    setSelection(null);
    setCursor(start);
  };
  const paste = () => {
    if (!audio || !doc || !clipboard) return;
    const [s, e] = hasSel ? [selection!.start, selection!.end] : [cursor, cursor];
    const part = E.conform(clipboard, audio.sampleRate, audio.channels.length);
    commit("Paste", E.replaceRange(audio, s, e, part), shiftClips(doc.clips, s, e - s, lengthOf(part)));
    setSelection({ start: s, end: s + lengthOf(part) });
  };
  pasteAudio.current = paste;
  const crop = () => {
    if (!audio || !doc || !hasSel) return;
    const { start, end } = selection!;
    commit("Trim to selection", E.crop(audio, start, end), cropClips(doc.clips, start, end));
    setSelection(null);
    setCursor(0);
    changeView({ start: 0, end: end - start });
  };
  const autoTrim = () => {
    if (!audio || !doc) return;
    const [s, e] = E.audibleRange(audio, -60, 5);
    if (e <= s) return say("The file is silent", true);
    commit("Trim silence", E.crop(audio, s, e), cropClips(doc.clips, s, e));
    changeView({ start: 0, end: e - s });
  };
  const changeChannels = (mono: boolean) => {
    if (!audio || !doc) return;
    commit(mono ? "Make mono" : "Make stereo", mono ? E.toMono(audio) : E.toStereo(audio), doc.clips);
  };

  // ---------- Effects ----------
  const process = useCallback(
    (part: AudioData, useEq: boolean, useMb: boolean) => {
      let out = part;
      if (useEq && !eqBypass && isEqActive(eq)) out = applyEq(out, eq);
      if (useMb && !mbBypass) {
        const r = applyMultiband(out, mb);
        setMbReduction(r.reductionDb);
        out = r.audio;
      }
      return out;
    },
    [eq, eqBypass, mb, mbBypass],
  );

  const preview = (useEq: boolean, useMb: boolean) => {
    if (!audio) return;
    if (player.previewing) {
      player.stop();
      return;
    }
    const [s, e] = target;
    const part = process(E.slice(audio, s, e), useEq, useMb);
    player.play(part, 0, lengthOf(part), loop, true);
    setPlaying(true);
  };

  const applyFx = (useEq: boolean, useMb: boolean, label: string) => {
    edit(label, (a, s, e) => E.mapRange(a, s, e, (part) => process(part, useEq, useMb)));
  };

  const runRackOn = (part: AudioData, withTail: boolean) => {
    const r = runRack(rack, part, withTail);
    setRackReduction(r.reduction);
    return r.audio;
  };

  const previewRack = () => {
    if (!audio) return;
    if (player.previewing) {
      player.stop();
      return;
    }
    const [s, e] = target;
    const part = E.slice(audio, s, e);
    const out = rackBypass ? part : runRackOn(part, !hasSel);
    player.play(out, 0, lengthOf(out), loop, true);
    setPlaying(true);
  };

  const applyRack = () => {
    if (!audio || !doc || rackBypass || !isRackActive(rack)) return;
    if (!hasSel && rack.tailSec > 0) {
      // Whole file with a tail: the file gets longer so reverb and delay can ring out.
      commit("Rack", runRackOn(audio, true), doc.clips);
    } else {
      edit("Rack", (a, s, e) => E.mapRange(a, s, e, (part) => runRackOn(part, false)));
    }
  };

  const makeLoop = () => {
    if (!audio || !doc) return;
    const [s, e] = target;
    if (e - s < audio.sampleRate * 0.1) return say("Select at least 0.1 s to make a loop", true);
    const xfade = Math.min(500, ((e - s) / audio.sampleRate) * 125);
    const out = E.makeLoop(audio, s, e, xfade);
    commit("Make loop", out, cropClips(doc.clips, s, s + lengthOf(out)));
    setSelection(null);
    setCursor(0);
    changeView({ start: 0, end: lengthOf(out) });
    setLoop(true);
    say(`Loop ready (${(lengthOf(out) / audio.sampleRate).toFixed(2)} s). Press L to loop playback.`);
  };

  const previewSound = (a: AudioData) => {
    player.stop();
    player.play(a, 0, lengthOf(a), false, true);
    setPlaying(true);
  };

  // ---------- Transport ----------
  const play = () => {
    if (!audio) return;
    if (player.playing) {
      player.stop();
      setPlaying(false);
      return;
    }
    const [s, e] = hasSel ? [selection!.start, selection!.end] : [cursor >= n - 1 ? 0 : cursor, n];
    player.play(audio, s, e, loop && hasSel);
    setPlaying(true);
  };
  const playRange = (s: number, e: number) => {
    if (!audio) return;
    player.play(audio, s, e, false);
    setPlaying(true);
  };

  const zoom = (factor: number) => {
    if (!audio) return;
    const span = view.end - view.start;
    const center = player.playing === audio ? player.position() : hasSel ? (selection!.start + selection!.end) / 2 : (view.start + view.end) / 2;
    const ns = Math.min(n, Math.max(32, span * factor));
    const start = Math.max(0, Math.min(n - ns, center - ns / 2));
    changeView({ start, end: start + ns });
  };
  const zoomToSelection = () => {
    if (!hasSel) return;
    const pad = (selection!.end - selection!.start) * 0.05;
    changeView({ start: Math.max(0, selection!.start - pad), end: Math.min(n, selection!.end + pad) });
  };
  const zoomFit = () => audio && changeView({ start: 0, end: n });

  // ---------- Clips ----------
  const detect = () => {
    if (!audio || !doc) return;
    setBusy("Detecting…");
    setTimeout(() => {
      try {
        const regions = smartCut(audio, smart);
        const clips = clipsFromRegions(audio, regions, prefix);
        setClips(clips, "Detect clips");
        say(clips.length ? `Found ${clips.length} clip${clips.length === 1 ? "" : "s"}` : "No sounds found; try a lower threshold", !clips.length);
      } finally {
        setBusy(null);
      }
    }, 10);
  };
  const addClipFromSelection = () => {
    if (!audio || !doc || !hasSel) return;
    const c = relabel(audio, { id: uid(), start: selection!.start, end: selection!.end, name: "", label: "", tags: [], checked: true }, prefix);
    const clips = uniqueNames([...doc.clips, { ...c, name: `${c.name}_${String(doc.clips.length + 1).padStart(2, "0")}` }].sort((a, b) => a.start - b.start));
    setClips(clips, "Add clip");
    setActiveClipId(c.id);
  };
  const splitClipAtCursor = () => {
    if (!doc) return;
    const c = doc.clips.find((x) => cursor > x.start + 16 && cursor < x.end - 16);
    if (!c) return say("Put the cursor inside a clip to split it", true);
    const a = { ...c, end: cursor };
    const b = { ...c, id: uid(), start: cursor, name: `${c.name}_b` };
    setClips(uniqueNames(doc.clips.flatMap((x) => (x.id === c.id ? [a, b] : [x]))), "Split clip");
  };
  const renameAll = () => {
    if (!audio || !doc) return;
    const renamed = clipsFromRegions(audio, doc.clips, prefix).map((c, i) => ({ ...c, id: doc.clips[i].id, checked: doc.clips[i].checked }));
    setClips(renamed, "Rename clips");
  };
  const activateClip = (id: string) => {
    const c = doc?.clips.find((x) => x.id === id);
    if (!c) return;
    setActiveClipId(id);
    setSelection({ start: c.start, end: c.end });
    setCursor(c.start);
    if (c.start < view.start || c.end > view.end) {
      const span = Math.max(view.end - view.start, (c.end - c.start) * 1.2);
      const start = Math.max(0, Math.min(n - span, c.start - span * 0.1));
      changeView({ start, end: Math.min(n, start + span) });
    }
  };
  const dragEdge = useRef<Clip[] | null>(null);
  const moveClipEdge = (id: string, edge: "start" | "end", pos: number, done: boolean) => {
    if (!doc) return;
    dragEdge.current ??= doc.clips;
    const next = doc.clips.map((c) => {
      if (c.id !== id) return c;
      const v = edge === "start" ? { ...c, start: Math.min(pos, c.end - 16) } : { ...c, end: Math.max(pos, c.start + 16) };
      return v;
    });
    if (done) {
      const before = dragEdge.current;
      dragEdge.current = null;
      setDocs((ds) => ds.map((d) => (d.id !== doc.id ? d : { ...d, clips: next, undo: [...d.undo.slice(-HISTORY + 1), { audio: d.audio, clips: before, label: "Move clip edge" }], redo: [] })));
    } else {
      setDocs((ds) => ds.map((d) => (d.id !== doc.id ? d : { ...d, clips: next })));
    }
  };

  // ---------- Export ----------
  const render = (part: AudioData) => {
    let a = part;
    if (exportOpts.applyEq || exportOpts.applyMultiband) a = process(a, exportOpts.applyEq, exportOpts.applyMultiband);
    if (exportOpts.applyRack && !rackBypass && isRackActive(rack)) a = runRack(rack, a, true).audio;
    if (exportOpts.trimSilence) a = E.trimSilence(a, -60, 3);
    if (exportOpts.mono && a.channels.length > 1) a = E.toMono(a);
    if (exportOpts.sampleRate && exportOpts.sampleRate !== a.sampleRate) a = E.convertSampleRate(a, exportOpts.sampleRate);
    if (exportOpts.normalize && lengthOf(a)) a = E.normalize(a, 0, lengthOf(a), exportOpts.normalizeDb);
    if (exportOpts.declick) a = E.declick(a, 2);
    return encodeWav(a, exportOpts.format);
  };

  const ensureFolder = async (): Promise<string | null> => {
    if (!isTauri) return "";
    if (folder) return folder;
    const f = await pickExportFolder();
    if (f) setFolder(f);
    return f;
  };

  const runExport = async (items: { name: string; start: number; end: number }[]) => {
    if (!audio) return;
    const dir = await ensureFolder();
    if (dir === null) return;
    const written: string[] = [];
    try {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        setBusy(`Exporting ${i + 1} of ${items.length}…`);
        const bytes = render(E.slice(audio, it.start, it.end));
        written.push(await writeAudio(dir, it.name, bytes, exportOpts.overwrite));
      }
      setLastExport(written);
      setDocs((ds) => ds.map((d) => (d.id === doc?.id ? { ...d, dirty: false } : d)));
      say(`Exported ${written.length} file${written.length === 1 ? "" : "s"}`);
    } catch (e) {
      setLastExport(written);
      say(`Export stopped: ${e instanceof Error ? e.message : e}`, true);
    } finally {
      setBusy(null);
    }
  };

  /**
   * Split pulled files into separate sounds: each file gets a sub-folder of `folder` holding one WAV
   * per sound (and the whole file as WAV if asked), written with the Export settings.
   */
  const splitToFolder = async (files: LoadedFile[], folder: string): Promise<AutoSplitResult> => {
    const result: AutoSplitResult = { files: 0, sounds: 0, folders: [] };
    for (const f of files) {
      let a: AudioData;
      try {
        a = await decodeAudio(f.bytes);
      } catch (e) {
        say(`Couldn't read ${f.name}: ${e instanceof Error ? e.message : e}`, true);
        continue;
      }
      setBusy(`Splitting ${f.name}…`);
      await new Promise((r) => setTimeout(r, 10)); // let the busy note paint
      try {
        const plan = planSplit(a, f.name, smart);
        const dir = joinPath(folder, plan.folder);
        if (autoSplit.saveFull || !plan.clips.length) await writeAudio(dir, `${plan.folder}_full`, render(a));
        for (let i = 0; i < plan.clips.length; i++) {
          const c = plan.clips[i];
          setBusy(`Saving ${f.name}: ${i + 1} of ${plan.clips.length}…`);
          await writeAudio(dir, c.name, render(E.slice(a, c.start, c.end)));
        }
        result.files++;
        result.sounds += plan.clips.length;
        result.folders.push(dir);
        if (autoSplit.openInEditor) {
          const d: Doc = { id: uid(), name: f.name, path: f.path, audio: a, clips: plan.clips, undo: [], redo: [], dirty: false };
          setDocs((ds) => [...ds, d]);
          setActiveId(d.id);
          setPrefixes((p) => ({ ...p, [d.id]: plan.folder }));
        }
      } finally {
        setBusy(null);
      }
    }
    if (result.files) say(`Saved ${result.sounds} sound${result.sounds === 1 ? "" : "s"} from ${stemOf(files[0].name)}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`);
    return result;
  };

  // ---------- Keyboard ----------
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const run = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (k === " ") return run(play);
    if (mod && k === "z" && !e.shiftKey) return run(undo);
    if ((mod && k === "y") || (mod && e.shiftKey && k === "z")) return run(redo);
    if (mod && k === "x") return run(cut);
    if (mod && k === "c") return run(copy);
    if (mod && k === "v") return; // handled by the paste event, which can also carry a link
    if (mod && k === "a") return run(() => audio && setSelection({ start: 0, end: n }));
    if (mod && k === "o") return run(open);
    if (k === "delete" || k === "backspace") return run(del);
    if (k === "escape") return run(() => setSelection(null));
    if (mod) return;
    if (k === "=" || k === "+") return run(() => zoom(0.5));
    if (k === "-") return run(() => zoom(2));
    if (k === "z") return run(zoomToSelection);
    if (k === "f") return run(zoomFit);
    if (k === "l") return run(() => setLoop((v) => !v));
    if (k === "d") return run(detect);
    if (k === "s") return run(splitClipAtCursor);
    if (k === "c") return run(addClipFromSelection);
    if (k === "home") return run(() => setCursor(0));
    if (k === "end") return run(() => setCursor(n));
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // ---------- Derived ----------
  const levels = useMemo(() => (audio ? measure(audio, target[0], target[1]) : null), [audio, target[0], target[1]]);
  const spectrum = useMemo(() => {
    if (!audio || rightTab !== "eq") return null;
    const m = mixToMono(audio);
    return averageSpectrumDb(m, target[0], Math.max(target[0] + 4096, target[1]));
  }, [audio, target[0], target[1], rightTab]);
  const checkedClips = doc?.clips.filter((c) => c.checked) ?? [];
  const fs = audio?.sampleRate ?? 44100;
  const sec = (s: number) => s / fs;

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">
          <span className="logo">✂</span> Sound Cutter
        </div>
        <button onClick={open} title="Open audio files (Ctrl+O)">
          Open…
        </button>
        <div className="sep" />
        <button onClick={undo} disabled={!doc?.undo.length} title={doc?.undo.length ? `Undo ${doc.undo[doc.undo.length - 1].label} (Ctrl+Z)` : "Undo"}>
          ↶
        </button>
        <button onClick={redo} disabled={!doc?.redo.length} title="Redo (Ctrl+Shift+Z)">
          ↷
        </button>
        <div className="sep" />
        <button className={`play${playing ? " on" : ""}`} onClick={play} disabled={!audio} title="Play / stop (Space)">
          {playing ? "■" : "▶"}
        </button>
        <button className={`toggle${loop ? " on" : ""}`} onClick={() => setLoop((v) => !v)} title="Loop selection (L)">
          ⟲ Loop
        </button>
        <div className="sep" />
        <button onClick={() => zoom(0.5)} disabled={!audio} title="Zoom in (+)">
          ＋
        </button>
        <button onClick={() => zoom(2)} disabled={!audio} title="Zoom out (-)">
          －
        </button>
        <button onClick={zoomToSelection} disabled={!hasSel} title="Zoom to selection (Z)">
          ⤢ Sel
        </button>
        <button onClick={zoomFit} disabled={!audio} title="Show whole file (F)">
          ⇔ Fit
        </button>
        <div className="spacer" />
        {audio && levels && (
          <div className="readout">
            <span>{audio.channels.length === 1 ? "Mono" : `${audio.channels.length} ch`}</span>
            <span>{(fs / 1000).toFixed(1)} kHz</span>
            <span>{formatTime(durationOf(audio))}</span>
            <span title="Cursor">@ {formatTime(sec(cursor))}</span>
            {hasSel && <span title="Selection length">⟷ {formatTime(sec(selection!.end - selection!.start))}</span>}
            <span title={`Peak and RMS of the ${targetLabel}`}>
              pk {levels.peakDb.toFixed(1)} · rms {levels.rmsDb.toFixed(1)} dB
            </span>
          </div>
        )}
      </header>

      <aside className="left">
        <div className="tabs">
          <button className={leftTab === "files" ? "sel" : ""} onClick={() => setLeftTab("files")}>
            Files {docs.length ? `(${docs.length})` : ""}
          </button>
          <button className={leftTab === "links" ? "sel" : ""} onClick={() => setLeftTab("links")}>
            Links
          </button>
        </div>
        {leftTab === "files" ? (
          <div className="panel files">
            {docs.map((d) => (
              <div key={d.id} className={`file-row${d.id === activeId ? " active" : ""}`} onClick={() => setActiveId(d.id)} title={d.path ?? d.name}>
                <span className="file-name">
                  {d.dirty && <span className="dirty">●</span>}
                  {d.name}
                </span>
                <span className="muted">
                  {durationOf(d.audio).toFixed(1)}s{d.clips.length ? ` · ${d.clips.length} clips` : ""}
                </span>
                <button
                  className="icon danger"
                  title="Close"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeDoc(d.id);
                  }}
                >
                  ×
                </button>
              </div>
            ))}
            {!docs.length && (
              <p className="hint">Open or drop audio files (WAV, AIFF, FLAC, MP3, OGG) to start. Everything stays on your computer.</p>
            )}
          </div>
        ) : (
          <LinksPanel onPulled={addFiles} auto={autoSplit} onAutoChange={setAutoSplit} onSplit={splitToFolder} incoming={incoming} />
        )}
      </aside>

      <main className="center">
        {audio && doc ? (
          <>
            <Overview audio={audio} view={view} onView={changeView} />
            <Waveform
              audio={audio}
              clips={doc.clips}
              selection={selection}
              cursor={cursor}
              view={view}
              activeClipId={activeClipId}
              onSelect={(s, c) => {
                setSelection(s);
                setCursor(c);
                setActiveClipId(null);
              }}
              onView={changeView}
              onClipEdge={moveClipEdge}
              onClipClick={activateClip}
              onSeek={(s) => {
                setCursor(s);
                if (player.playing === audio) playRange(s, hasSel && s < selection!.end ? selection!.end : n);
              }}
            />
            <div className="editbar">
              <div className="group">
                <span className="group-label">Edit</span>
                <button onClick={cut} disabled={!hasSel} title="Ctrl+X">Cut</button>
                <button onClick={copy} disabled={!hasSel} title="Ctrl+C">Copy</button>
                <button onClick={paste} disabled={!clipboard} title="Ctrl+V">Paste</button>
                <button onClick={del} disabled={!hasSel} title="Delete">Delete</button>
                <button onClick={crop} disabled={!hasSel} title="Keep only the selection">Trim to sel</button>
                <button onClick={autoTrim} title="Remove silence at the start and end of the file">Trim silence</button>
                <button onClick={makeLoop} title="Crop to the selection (or keep the whole file) and crossfade the end into the start so it repeats without a click">
                  Make loop
                </button>
              </div>
              <div className="group">
                <span className="group-label">Shape · {targetLabel}</span>
                <select value={fadeCurve} onChange={(e) => setFadeCurve(e.target.value as E.FadeCurve)} title="Fade curve">
                  <option value="scurve">S-curve</option>
                  <option value="linear">Linear</option>
                  <option value="exponential">Exponential</option>
                  <option value="logarithmic">Logarithmic</option>
                </select>
                <button onClick={() => edit("Fade in", (a, s, e) => E.fadeIn(a, s, e, fadeCurve))}>Fade in</button>
                <button onClick={() => edit("Fade out", (a, s, e) => E.fadeOut(a, s, e, fadeCurve))}>Fade out</button>
                <button onClick={() => edit("Silence", E.silence)} disabled={!hasSel}>Silence</button>
                <button onClick={() => edit("Reverse", E.reverse)}>Reverse</button>
                <button onClick={() => edit("Invert", E.invert)} title="Flip polarity">Invert</button>
                <button onClick={() => edit("Remove DC", E.removeDC)} title="Remove DC offset">DC</button>
              </div>
              <div className="group">
                <span className="group-label">Level</span>
                <input className="num" type="number" step={0.5} value={gainDb} onChange={(e) => setGainDb(+e.target.value)} />
                <button onClick={() => edit(`Gain ${gainDb} dB`, (a, s, e) => E.gain(a, s, e, gainDb))}>Gain dB</button>
                <input className="num" type="number" step={0.1} max={0} value={normDb} onChange={(e) => setNormDb(+e.target.value)} />
                <button onClick={() => edit("Normalize", (a, s, e) => E.normalize(a, s, e, normDb))}>Normalize</button>
              </div>
              <div className="group">
                <span className="group-label">Pitch / channels</span>
                <input className="num" type="number" step={1} min={-36} max={36} value={semitones} onChange={(e) => setSemitones(+e.target.value)} />
                <button onClick={() => editRange(`Pitch ${semitones} st`, (part) => E.resampleBy(part, Math.pow(2, semitones / 12)))} title="Tape-style: pitch and length change together">
                  Varispeed st
                </button>
                <button onClick={() => changeChannels(true)} disabled={audio.channels.length === 1}>Mono</button>
                <button onClick={() => changeChannels(false)} disabled={audio.channels.length === 2}>Stereo</button>
                <button onClick={() => commit("Swap L/R", E.swapChannels(audio), doc.clips)} disabled={audio.channels.length < 2}>Swap L/R</button>
              </div>
              <div className="group">
                <span className="group-label">Clips</span>
                <button onClick={addClipFromSelection} disabled={!hasSel} title="C">+ Clip</button>
                <button onClick={splitClipAtCursor} title="S">Split at cursor</button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty" onClick={open}>
            <div className="empty-inner">
              <div className="big">✂</div>
              <h2>Drop audio files or a link here</h2>
              <p>or click to open. Detect separate sounds, name them by what they sound like, shape them with EQ and multiband dynamics, and export a folder of clips. Drop or paste a link and its sounds are pulled, split and saved to your folder.</p>
              <p className="muted small">Space play · drag to select · Ctrl+wheel zoom · D detect clips · Ctrl+Z undo</p>
            </div>
          </div>
        )}
      </main>

      <aside className="right">
        <div className="tabs">
          <button className={rightTab === "cut" ? "sel" : ""} onClick={() => setRightTab("cut")}>Cut</button>
          <button className={rightTab === "eq" ? "sel" : ""} onClick={() => setRightTab("eq")}>EQ</button>
          <button className={rightTab === "dyn" ? "sel" : ""} onClick={() => setRightTab("dyn")}>Multiband</button>
          <button className={rightTab === "rack" ? "sel" : ""} onClick={() => setRightTab("rack")}>Rack</button>
          <button className={rightTab === "gen" ? "sel" : ""} onClick={() => setRightTab("gen")}>Generate</button>
          <button className={rightTab === "export" ? "sel" : ""} onClick={() => setRightTab("export")}>Export</button>
        </div>
        <div className="right-body">
          {rightTab === "gen" ? (
            <GeneratePanel onCreate={createDoc} onPreview={previewSound} say={say} />
          ) : !audio && rightTab !== "export" ? (
            <p className="hint pad">Open a file to use these tools.</p>
          ) : rightTab === "cut" && doc ? (
            <SmartCutPanel
              params={smart}
              onParams={setSmart}
              prefix={prefix}
              onPrefix={(s) => setPrefixes((p) => ({ ...p, [doc.id]: s }))}
              clips={doc.clips}
              sampleRate={fs}
              activeClipId={activeClipId}
              onDetect={detect}
              onClipsChange={setClips}
              onClipActivate={activateClip}
              onClipPlay={(id) => {
                const c = doc.clips.find((x) => x.id === id);
                if (c) playRange(c.start, c.end);
              }}
              onAddFromSelection={addClipFromSelection}
              onRenameAll={renameAll}
              hasSelection={hasSel}
            />
          ) : rightTab === "eq" ? (
            <EqPanel
              eq={eq}
              sampleRate={fs}
              staticSpectrum={spectrum}
              onChange={setEq}
              onPreview={() => preview(true, false)}
              onApply={() => applyFx(true, false, "EQ")}
              bypass={eqBypass}
              onBypass={setEqBypass}
              targetLabel={targetLabel}
            />
          ) : rightTab === "rack" ? (
            <RackPanel
              rack={rack}
              onChange={setRack}
              sampleRate={fs}
              reduction={rackReduction}
              onPreview={previewRack}
              onApply={applyRack}
              bypass={rackBypass}
              onBypass={setRackBypass}
              targetLabel={targetLabel}
              tailApplies={!hasSel}
            />
          ) : rightTab === "dyn" ? (
            <MultibandPanel
              mb={mb}
              onChange={setMb}
              reduction={mbReduction}
              onPreview={() => preview(false, true)}
              onApply={() => applyFx(false, true, "Multiband")}
              bypass={mbBypass}
              onBypass={setMbBypass}
              targetLabel={targetLabel}
            />
          ) : (
            <ExportPanel
              opts={exportOpts}
              onChange={setExportOpts}
              folder={folder}
              onPickFolder={async () => {
                const f = await pickExportFolder();
                if (f) setFolder(f);
              }}
              clipCount={checkedClips.length}
              onExportClips={() => runExport(checkedClips)}
              onExportSelection={() => hasSel && runExport([{ name: `${prefix || "selection"}_selection`, start: selection!.start, end: selection!.end }])}
              onExportFile={() => runExport([{ name: `${prefix || "audio"}_edit`, start: 0, end: n }])}
              hasSelection={hasSel}
              busy={busy}
              lastExport={lastExport}
            />
          )}
        </div>
      </aside>

      {dropping && <div className="drop-overlay">Drop audio files to open them, or a link to pull its sounds</div>}
      {busy && rightTab !== "export" && <div className="busy">{busy}</div>}
      {toast && <div className={`toast${toast.error ? " error" : ""}`}>{toast.text}</div>}
    </div>
  );
}
