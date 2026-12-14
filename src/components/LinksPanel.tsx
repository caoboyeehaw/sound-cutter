import { useEffect, useMemo, useRef, useState } from "react";
import { LoadedFile, PullStatus, isTauri, linksFileLocation, loadLinks, openExternal, pullLink, pulledFolder, readPaths, saveLinks } from "../platform";
import { Link, uid } from "../types";

type PullState = { state: "working" } | { state: PullStatus; message: string; count: number; skipped: string[] };

const STATUS_CLASS: Record<PullStatus, string> = { ok: "ok", blocked: "warn", login: "warn", noAudio: "warn", error: "bad" };

/**
 * The link pool. Paste links, and Sound Cutter pulls the audio behind them: the file itself when a link
 * is an audio file, or the audio files a page serves directly. Streaming platforms are refused.
 */
export function LinksPanel({ onPulled }: { onPulled: (files: LoadedFile[]) => void | Promise<void> }) {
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

  /** Pull the given links one at a time and open what they bring in. */
  const pullAll = async (targets: Link[]) => {
    if (busy.current || !targets.length) return;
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
            await onPulled(loaded);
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
                  {pulls[l.id] && (
                    <span className={`pull-status ${pulls[l.id].state === "working" ? "" : STATUS_CLASS[pulls[l.id].state as PullStatus]}`} title={"skipped" in pulls[l.id] ? (pulls[l.id] as { skipped: string[] }).skipped.join("\n") : ""}>
                      {pulls[l.id].state === "working" ? "Pulling audio…" : (pulls[l.id] as { message: string }).message}
                    </span>
                  )}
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
