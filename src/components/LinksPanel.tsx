import { useEffect, useMemo, useRef, useState } from "react";
import { AutoSplitOptions, AutoSplitResult, linksInText } from "../autosplit";
import { LoadedFile, PullStatus, isTauri, linksFileLocation, loadLinks, openExternal, pickSplitFolder, pullLink, pulledFolder, readPaths, revealFolder, saveLinks } from "../platform";
import { Link, uid } from "../types";
import { Toggle } from "./Param";

type PullState =
  | { state: "working"; message?: string }
  | { state: PullStatus; message: string; count: number; skipped: string[]; folders?: string[] };

/** Links handed in from outside the panel (dropped or pasted on the window). `key` makes each hand-off new. */
export interface IncomingLinks {
  urls: string[];
  key: number;
}

interface Props {
  /** Open pulled files in the editor as they are (when auto split is off). */
  onPulled: (files: LoadedFile[]) => void | Promise<void>;
  auto: AutoSplitOptions;
  onAutoChange: (o: AutoSplitOptions) => void;
  /** Split pulled files into separate sounds in `folder`. */
  onSplit: (files: LoadedFile[], folder: string) => Promise<AutoSplitResult>;
  incoming: IncomingLinks | null;
}

const STATUS_CLASS: Record<PullStatus, string> = { ok: "ok", blocked: "warn", login: "warn", noAudio: "warn", error: "bad" };

/**
 * The link pool. Paste links, and Sound Cutter pulls the audio behind them: the file itself when a link
 * is an audio file, or the audio files a page serves directly. Streaming platforms are refused.
 * With auto split on, each pulled file is cut into separate sounds and saved to the chosen folder.
 */
export function LinksPanel({ onPulled, auto, onAutoChange, onSplit, incoming }: Props) {
  const [links, setLinks] = useState<Link[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [tags, setTags] = useState("");
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [where, setWhere] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [pulls, setPulls] = useState<Record<string, PullState>>({});
  const [pulledDir, setPulledDir] = useState("");
  const busy = useRef(false);
  const [running, setRunning] = useState(false);
  const [quick, setQuick] = useState("");
  const linksRef = useRef<Link[]>([]);
  linksRef.current = links;

  useEffect(() => {
    loadLinks()
      .then((l) => setLinks(l))
      .catch((e) => setError(String(e)))
      .finally(() => setLoaded(true));
    linksFileLocation().then(setWhere).catch(() => {});
    pulledFolder().then(setPulledDir).catch(() => {});
  }, []);

  const persist = (next: Link[]) => {
    setLinks(next);
    saveLinks(next).catch((e) => setError(`Could not save links: ${e}`));
  };

  /** Make sure there is a folder for split sounds. Returns it, or null if the user cancelled. */
  const splitFolder = async (): Promise<string | null> => {
    if (!auto.enabled) return "";
    if (auto.folder) return auto.folder;
    const f = await pickSplitFolder();
    if (f) onAutoChange({ ...auto, folder: f });
    return f;
  };

  /** Pull the given links one at a time, then split or open what they bring in. */
  const pullAll = async (targets: Link[]) => {
    if (busy.current || !targets.length) return;
    const folder = await splitFolder();
    if (folder === null) {
      setError("Choose a folder for the split sounds, or turn off Split into sounds.");
      return;
    }
    busy.current = true;
    setRunning(true);
    try {
      for (const l of targets) {
        setPulls((p) => ({ ...p, [l.id]: { state: "working" } }));
        let next: PullState;
        try {
          const r = await pullLink(l.url);
          next = { state: r.status, message: r.message, count: r.files.length, skipped: r.skipped };
          if (r.files.length) {
            const loaded = await readPaths(r.files.map((f) => f.path));
            if (folder) {
              setPulls((p) => ({ ...p, [l.id]: { state: "working", message: "Splitting into sounds…" } }));
              const res = await onSplit(loaded, folder);
              const what = res.sounds ? `Split into ${res.sounds} sound${res.sounds === 1 ? "" : "s"}` : "No separate sounds found, saved the whole file";
              next = { ...next, message: `${r.message} ${what}.`, folders: res.folders };
            } else {
              await onPulled(loaded);
            }
          }
        } catch (e) {
          next = { state: "error", message: String(e), count: 0, skipped: [] };
        }
        setPulls((p) => ({ ...p, [l.id]: next }));
      }
    } finally {
      busy.current = false;
      setRunning(false);
    }
  };

  /** Save links to the pool (once) and pull them right away. */
  const dropLinks = (urls: string[]) => {
    if (!urls.length) return;
    const current = linksRef.current;
    const byUrl = new Map(current.map((l) => [l.url, l]));
    const now = Date.now();
    const fresh: Link[] = [];
    const targets: Link[] = [];
    urls.forEach((u, i) => {
      const old = byUrl.get(u);
      if (old) targets.push(old);
      else {
        const l: Link = { id: uid(), url: u, title: "", note: "", tags: [], addedAt: now + i };
        fresh.push(l);
        targets.push(l);
      }
    });
    if (fresh.length) persist([...fresh, ...current]);
    setError(null);
    void pullAll(targets);
  };

  const lastIncoming = useRef<number | null>(null);
  useEffect(() => {
    if (!incoming || !loaded || lastIncoming.current === incoming.key) return;
    lastIncoming.current = incoming.key;
    dropLinks(incoming.urls);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming, loaded]);

  const quickGo = (text: string) => {
    const urls = linksInText(text);
    if (!urls.length) {
      if (text.trim()) setError("That isn't a link. Links start with http:// or https://");
      return;
    }
    setQuick("");
    dropLinks(urls);
  };

  const add = (pull: boolean) => {
    // Accept several pasted links at once, one per line or separated by spaces.
    const urls = url.split(/\s+/).map((u) => u.trim()).filter(Boolean);
    const valid = urls.filter((u) => /^https?:\/\/\S+$/i.test(u));
    if (!valid.length) {
      setError("Paste a link that starts with http:// or https://");
      return;
    }
    const existing = new Set(links.map((l) => l.url));
    const fresh = valid.filter((u) => !existing.has(u));
    const tagList = tags.split(",").map((t) => t.trim()).filter(Boolean);
    const now = Date.now();
    const added: Link[] = fresh.map((u, i) => ({ id: uid(), url: u, title: fresh.length === 1 ? title.trim() : "", note: note.trim(), tags: tagList, addedAt: now + i }));
    persist([...added, ...links]);
    if (pull) void pullAll(added);
    setUrl("");
    setTitle("");
    setNote("");
    setTags("");
    setError(valid.length > fresh.length ? `${valid.length - fresh.length} link(s) were already saved` : null);
  };

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return links;
    return links.filter((l) => [l.url, l.title, l.note, ...l.tags].join(" ").toLowerCase().includes(q));
  }, [links, filter]);

  const hostOf = (u: string) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  };

  return (
    <div className="panel links-panel">
      <div className="panel-head">
        <h3>Link pool</h3>
        <span className="muted">{links.length}</span>
      </div>
      <div className={`quick-drop${running ? " busy" : ""}`}>
        <input
          className="text"
          placeholder={isTauri ? "Drop or paste a link here" : "Pulling links works in the desktop app"}
          value={quick}
          disabled={!loaded || !isTauri}
          onChange={(e) => setQuick(e.target.value)}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (linksInText(text).length) {
              e.preventDefault();
              quickGo(text);
            }
          }}
          onDrop={(e) => {
            const text = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
            if (linksInText(text).length) {
              e.preventDefault();
              quickGo(text);
            }
          }}
          onKeyDown={(e) => e.key === "Enter" && quickGo(quick)}
        />
        <span className="hint small">
          {auto.enabled
            ? "Pulls the audio, splits it into separate sounds and saves them. You can also drop a link anywhere on the window or press Ctrl+V."
            : "Pulls the audio and opens it. You can also drop a link anywhere on the window or press Ctrl+V."}
        </span>
      </div>
      <div className="auto-split">
        <Toggle label="Split into sounds" value={auto.enabled} onChange={(v) => onAutoChange({ ...auto, enabled: v })} />
        {auto.enabled && (
          <>
            <div className="row gap folder-row">
              <span className={`folder-path${auto.folder ? " set" : ""}`} title={auto.folder}>
                {auto.folder ? `\u200e${auto.folder}\u200e` : "No folder chosen yet"}
              </span>
              <button
                onClick={async () => {
                  const f = await pickSplitFolder();
                  if (f) onAutoChange({ ...auto, folder: f });
                }}
                disabled={!isTauri}
              >
                {auto.folder ? "Change" : "Choose folder"}
              </button>
              {auto.folder && (
                <button className="icon" title="Show folder" onClick={() => revealFolder(auto.folder).catch((e) => setError(String(e)))}>
                  ↗
                </button>
              )}
            </div>
            <Toggle label="Keep the full file as WAV" value={auto.saveFull} onChange={(v) => onAutoChange({ ...auto, saveFull: v })} />
            <Toggle label="Open in editor" value={auto.openInEditor} onChange={(v) => onAutoChange({ ...auto, openInEditor: v })} />
            <p className="hint small">Each file gets its own sub-folder. Splitting uses your Cut settings, and files are written with your Export settings.</p>
          </>
        )}
      </div>
      <p className="hint">
        Paste links to audio files, or to pages that have audio files on them, and Sound Cutter pulls the audio in ready to cut. Streaming sites like YouTube,
        SoundCloud and Spotify don't allow downloads, so they're skipped. Only pull audio you have the right to use.
      </p>
      <textarea placeholder="Paste one or more links" value={url} rows={2} onChange={(e) => setUrl(e.target.value)} />
      <input className="text" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input className="text" placeholder="Note, e.g. good metal hits at 2:10" value={note} onChange={(e) => setNote(e.target.value)} />
      <input className="text" placeholder="Tags, comma separated" value={tags} onChange={(e) => setTags(e.target.value)} />
      <div className="row gap">
        <button className="primary grow" onClick={() => add(true)} disabled={!loaded || !isTauri} title={isTauri ? "" : "Pulling audio works in the desktop app"}>
          Add & pull audio
        </button>
        <button onClick={() => add(false)} disabled={!loaded}>
          Save only
        </button>
      </div>
      {links.length > 0 && isTauri && (
        <button onClick={() => pullAll(shown.filter((l) => pulls[l.id]?.state !== "ok"))} disabled={running}>
          {running ? "Pulling…" : `Pull audio from ${filter.trim() ? "shown" : "all"} links`}
        </button>
      )}
      {error && <p className="error">{error}</p>}
      <input className="text search" placeholder="Search links" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="link-list">
        {shown.map((l) => (
          <div key={l.id} className="link-row">
            {editing === l.id ? (
              <div className="col gap">
                <input className="text" value={l.title} placeholder="Title" onChange={(e) => persist(links.map((x) => (x.id === l.id ? { ...x, title: e.target.value } : x)))} />
                <input className="text" value={l.note} placeholder="Note" onChange={(e) => persist(links.map((x) => (x.id === l.id ? { ...x, note: e.target.value } : x)))} />
                <input
                  className="text"
                  value={l.tags.join(", ")}
                  placeholder="Tags"
                  onChange={(e) => persist(links.map((x) => (x.id === l.id ? { ...x, tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) } : x)))}
                />
                <button onClick={() => setEditing(null)}>Done</button>
              </div>
            ) : (
              <>
                <div className="link-main" onClick={() => openExternal(l.url).catch((e) => setError(String(e)))} title={`Open ${l.url}`}>
                  <span className="link-title">{l.title || l.url}</span>
                  <span className="muted">{hostOf(l.url)}</span>
                  {l.note && <span className="link-note">{l.note}</span>}
                  {pulls[l.id] && <PullLine p={pulls[l.id]} onReveal={(f) => revealFolder(f).catch((e) => setError(String(e)))} />}
                  {l.tags.length > 0 && (
                    <span className="tags">
                      {l.tags.map((t) => (
                        <span key={t} className="chip">
                          {t}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
                <div className="link-actions">
                  {isTauri && (
                    <button className="icon" title="Pull audio from this link" disabled={running} onClick={() => pullAll([l])}>
                      ⇩
                    </button>
                  )}
                  <button className="icon" title="Copy link" onClick={() => navigator.clipboard?.writeText(l.url)}>
                    ⧉
                  </button>
                  <button className="icon" title="Edit" onClick={() => setEditing(l.id)}>
                    ✎
                  </button>
                  <button className="icon danger" title="Delete" onClick={() => persist(links.filter((x) => x.id !== l.id))}>
                    ×
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
        {loaded && !links.length && <p className="hint">No links yet.</p>}
      </div>
      {where && <p className="hint small">Links are stored in {where}</p>}
      {pulledDir && <p className="hint small">Pulled audio is saved in {pulledDir}</p>}
    </div>
  );
}

function PullLine({ p, onReveal }: { p: PullState; onReveal: (folder: string) => void }) {
  if (p.state === "working") return <span className="pull-status">{p.message ?? "Pulling audio…"}</span>;
  const folder = p.folders?.[0];
  return (
    <span className={`pull-status ${STATUS_CLASS[p.state]}`} title={p.skipped.join("\n")}>
      {p.message}
      {folder && (
        <>
          {" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onReveal(folder);
            }}
          >
            Show folder
          </a>
        </>
      )}
    </span>
  );
}

