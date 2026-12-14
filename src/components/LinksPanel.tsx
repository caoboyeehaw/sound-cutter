import { useEffect, useMemo, useState } from "react";
import { linksFileLocation, loadLinks, openExternal, saveLinks } from "../platform";
import { Link, uid } from "../types";

/** Reference links (videos, packs, articles). Links are only saved and opened in the browser. */
export function LinksPanel() {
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

  useEffect(() => {
    loadLinks()
      .then((l) => setLinks(l))
      .catch((e) => setError(String(e)))
      .finally(() => setLoaded(true));
    linksFileLocation().then(setWhere).catch(() => {});
  }, []);

  const persist = (next: Link[]) => {
    setLinks(next);
    saveLinks(next).catch((e) => setError(`Could not save links: ${e}`));
  };

  const add = () => {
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
        <h3>Saved links</h3>
        <span className="muted">{links.length}</span>
      </div>
      <p className="hint">Keep reference links here. They're saved as a list only; to cut audio, load files you have on disk.</p>
      <textarea placeholder="Paste one or more links" value={url} rows={2} onChange={(e) => setUrl(e.target.value)} />
      <input className="text" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input className="text" placeholder="Note, e.g. good metal hits at 2:10" value={note} onChange={(e) => setNote(e.target.value)} />
      <input className="text" placeholder="Tags, comma separated" value={tags} onChange={(e) => setTags(e.target.value)} />
      <button className="primary" onClick={add} disabled={!loaded}>
        Save link
      </button>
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
      {where && <p className="hint small">Stored in {where}</p>}
    </div>
  );
}
