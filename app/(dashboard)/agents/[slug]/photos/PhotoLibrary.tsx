"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/base-path";

const CATEGORIES = ["EXTERIOR", "INTERIOR", "COMMON_AREA", "ROOMS", "TEAMS", "AT_WORK", "PRODUCT", "ADDITIONAL"];
const label = (c: string) => c.charAt(0) + c.slice(1).toLowerCase().replace("_", " ");

interface Photo {
  id: string;
  url: string;
  caption: string;
  category: string;
  postCount: number;
  lastPostedAt: string | null;
  galleryUploadedAt: string | null;
  archived: boolean;
}

export default function PhotoLibrary() {
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState("");
  const [category, setCategory] = useState("ADDITIONAL");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileKey, setFileKey] = useState(0);

  const load = useCallback(async () => {
    const res = await apiFetch("/api/gbp-photos");
    if (res.ok) setPhotos(await res.json());
    else setError("Couldn't load the photo library.");
  }, []);
  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/gbp-photos")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("load"))))
      .then((rows: Photo[]) => { if (!cancelled) setPhotos(rows); })
      .catch(() => { if (!cancelled) setError("Couldn't load the photo library."); });
    return () => { cancelled = true; };
  }, []);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return setError("Choose a photo first.");
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.set("file", file);
    fd.set("caption", caption);
    fd.set("category", category);
    const res = await apiFetch("/api/gbp-photos", { method: "POST", body: fd });
    setBusy(false);
    if (!res.ok) {
      setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Upload failed.");
      return;
    }
    setFile(null);
    setCaption("");
    setFileKey((k) => k + 1);
    await load();
  }

  async function patch(id: string, body: Record<string, unknown>) {
    const res = await apiFetch(`/api/gbp-photos/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) setError("Couldn't save that change.");
    await load();
  }

  async function remove(id: string) {
    const res = await apiFetch(`/api/gbp-photos/${id}`, { method: "DELETE" });
    if (!res.ok) setError("Couldn't remove that photo.");
    await load();
  }

  const active = photos?.filter((p) => !p.archived) ?? [];
  const unused = active.filter((p) => p.postCount === 0).length;

  return (
    <>
      <form onSubmit={upload} className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ fontSize: 14, fontWeight: 600 }}>Add a photo</h2>
        <input key={fileKey} type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <input
          className="input"
          placeholder="What the photo shows, e.g. Resort-style pool at sunset with lounge chairs and the clubhouse behind"
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
        />
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <select className="input" value={category} onChange={(e) => setCategory(e.target.value)} style={{ maxWidth: 220 }}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}
          </select>
          <button className="btn btn-primary btn-sm" disabled={busy} type="submit">{busy ? "Uploading…" : "Upload"}</button>
        </div>
        {error && <p style={{ fontSize: 13, color: "var(--danger)" }}>{error}</p>}
      </form>

      <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
        {photos === null
          ? "Loading…"
          : `${active.length} photo${active.length === 1 ? "" : "s"} in rotation, ${unused} not posted yet. At two posts a week, add a few new photos a month so they don't repeat too often.`}
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 16 }}>
        {(photos ?? []).map((p) => (
          <div key={p.id} className="card" style={{ padding: 0, overflow: "hidden", opacity: p.archived ? 0.5 : 1 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={p.caption} style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", display: "block" }} />
            <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <textarea
                className="input"
                defaultValue={p.caption}
                rows={2}
                style={{ fontSize: 12 }}
                onBlur={(e) => e.target.value.trim() !== p.caption && void patch(p.id, { caption: e.target.value })}
              />
              <select className="input" value={p.category} onChange={(e) => void patch(p.id, { category: e.target.value })} style={{ fontSize: 12 }}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}
              </select>
              <div style={{ fontSize: 11, color: "var(--text-dim)" }}>
                Posted {p.postCount}×{p.lastPostedAt ? ` · last ${new Date(p.lastPostedAt).toLocaleDateString()}` : ""}
                {p.galleryUploadedAt ? ` · in gallery since ${new Date(p.galleryUploadedAt).toLocaleDateString()}` : ""}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                {p.archived ? (
                  <button className="btn btn-secondary btn-sm" type="button" onClick={() => void patch(p.id, { archived: false })}>Restore</button>
                ) : (
                  <button className="btn btn-secondary btn-sm" type="button" onClick={() => void remove(p.id)}>
                    {p.postCount > 0 || p.galleryUploadedAt ? "Stop using" : "Delete"}
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
