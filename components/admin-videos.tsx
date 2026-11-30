"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { adminVideoHeaders, type ClubVideo, type VideoUploadTicket } from "@/lib/videos";

function directUpload(file: File, ticket: VideoUploadTicket, progress: (value: number) => void, signal: AbortSignal) {
  return new Promise<{ storageKey: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.open("PUT", ticket.url);
    xhr.setRequestHeader("Authorization", `Bearer ${ticket.token}`);
    xhr.setRequestHeader("Content-Type", ticket.type);
    xhr.timeout = 30 * 60 * 1000;
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)); };
    const finish = () => signal.removeEventListener("abort", abort);
    xhr.onload = () => {
      finish();
      let result; try { result = JSON.parse(xhr.responseText); } catch { reject(new Error("El servidor devolvió una respuesta inválida.")); return; }
      if (xhr.status >= 200 && xhr.status < 300 && result.storageKey === ticket.storageKey) resolve(result);
      else reject(new Error(result.error || "No se pudo subir el archivo."));
    };
    xhr.onerror = () => { finish(); reject(new Error("No se pudo conectar con el servidor multimedia.")); };
    xhr.ontimeout = () => { finish(); reject(new Error("La carga agotó el tiempo disponible.")); };
    xhr.onabort = () => { finish(); reject(new Error("Carga cancelada. Podés eliminar la reserva incompleta de la lista.")); };
    if (signal.aborted) { finish(); reject(new Error("Carga cancelada.")); return; }
    xhr.send(file);
  });
}

export function AdminVideos({ username, password }: { username: string; password: string }) {
  const [videos, setVideos] = useState<ClubVideo[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [poster, setPoster] = useState<File | null>(null);
  const [editing, setEditing] = useState<ClubVideo | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [limits, setLimits] = useState({ maxVideoBytes: 512 * 1024 ** 2, maxPhotoBytes: 4 * 1024 ** 2 });
  const form = useRef<HTMLFormElement>(null), upload = useRef<AbortController | null>(null);
  const api = useCallback(async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`/api/admin/videos${path}`, { method, cache: "no-store", headers: { ...adminVideoHeaders(username, password), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "No se pudo completar la operación.");
    return result;
  }, [username, password]);
  const reload = useCallback(async () => {
    const result = await api(""); setVideos(result.videos); setLimits(result.limits);
  }, [api]);
  useEffect(() => { void reload().catch((failure) => setError(failure.message)); return () => upload.current?.abort(); }, [reload]);

  const reset = () => { setEditing(null); setTitle(""); setDescription(""); setFile(null); setPoster(null); setProgress(0); form.current?.reset(); };
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (busy) return;
    setError(""); setMessage(""); setBusy(true); setProgress(0);
    upload.current = new AbortController();
    const signal = upload.current.signal;
    try {
      if (poster && (poster.size > limits.maxPhotoBytes || !["image/jpeg", "image/png", "image/webp"].includes(poster.type))) throw new Error("La miniatura debe ser JPG, PNG o WebP y respetar el límite indicado.");
      if (editing) {
        let posterKey = editing.poster_key;
        if (poster) {
          const result = await api(`/${editing.id}`, "POST", { action: "poster", file: { type: poster.type, size: poster.size } });
          posterKey = (await directUpload(poster, result.upload, setProgress, signal)).storageKey;
        }
        await api(`/${editing.id}`, "PATCH", { title, description, posterKey, expectedRevision: editing.revision });
      } else {
        if (!file || !["video/mp4", "video/webm"].includes(file.type)) throw new Error("Seleccioná un video MP4 o WebM.");
        if (file.size > limits.maxVideoBytes) throw new Error("El video supera el límite configurado.");
        const reservation = await api("", "POST", { title, description, file: { type: file.type, size: file.size }, poster: poster ? { type: poster.type, size: poster.size } : null });
        await directUpload(file, reservation.upload, setProgress, signal);
        if (poster && reservation.posterUpload) await directUpload(poster, reservation.posterUpload, () => {}, signal);
        await api(`/${reservation.video.id}`, "PATCH", { action: "complete", expectedRevision: reservation.video.revision });
      }
      reset(); setMessage(editing ? "Video actualizado." : "Video guardado como oculto. Publicalo cuando esté listo.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "No se pudo guardar el video."); }
    finally { upload.current = null; setBusy(false); await reload().catch(() => {}); }
  };
  const change = async (video: ClubVideo, action: "publish" | "delete" | "complete") => {
    if (busy) return;
    if (action === "delete" && !window.confirm(`¿Eliminar “${video.title}” del catálogo? El original se conservará en el servidor.`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api(`/${video.id}`, action === "delete" ? "DELETE" : "PATCH", { expectedRevision: video.revision, ...(action === "complete" ? { action: "complete" } : { published: !video.published }) });
      if (editing?.id === video.id) reset();
      setMessage(result.message || (action === "complete" ? "Carga completada. El video permanece oculto." : video.published ? "Video oculto." : "Video publicado."));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "No se pudo guardar el cambio."); }
    finally { setBusy(false); await reload().catch(() => {}); }
  };
  return <section className="admin-section" id="gestionar-videos">
    <h2 className="section-title admin-title">Gestionar <span>videos</span></h2>
    <p className="small">MP4 o WebM, hasta {Math.floor(limits.maxVideoBytes / 1024 ** 2)} MiB. Miniaturas JPG, PNG o WebP, hasta {Math.floor(limits.maxPhotoBytes / 1024 ** 2)} MiB. Los videos nuevos se guardan ocultos.</p>
    <form ref={form} onSubmit={save}>
      <fieldset disabled={busy} className="video-form-fields">
        <label htmlFor="video-title">Título</label>
        <input id="video-title" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
        <label htmlFor="video-description">Descripción</label>
        <textarea id="video-description" maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} />
        {!editing && <><label htmlFor="video-file">Archivo de video</label><input id="video-file" type="file" accept="video/mp4,video/webm,.mp4,.webm" required onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></>}
        <label htmlFor="video-poster">{editing ? "Reemplazar miniatura (opcional)" : "Miniatura (opcional)"}</label>
        <input id="video-poster" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPoster(event.target.files?.[0] ?? null)} />
        <div className="video-actions"><button type="submit">{editing ? "Guardar cambios" : "Subir video"}</button>{editing && <button type="button" className="ghost-btn" onClick={reset}>Cancelar edición</button>}</div>
      </fieldset>
    </form>
    {busy && <div className="video-upload-progress"><progress max={100} value={progress} aria-label="Progreso de carga" /><span>{progress}%</span>{upload.current && <button type="button" className="ghost-btn" onClick={() => upload.current?.abort()}>Cancelar carga</button>}</div>}
    <p className="error" role="alert">{error}</p><p className="success" role="status">{message}</p>
    <div className="video-admin-list">{videos.map((video) => <article key={video.id} className="video-admin-card">
      <div><h3>{video.title}</h3><p className="small">{video.status === "uploading" ? "Carga pendiente" : video.published ? "Publicado" : "Oculto"} · {(video.size_bytes / 1024 ** 2).toFixed(1)} MiB</p><p>{video.description}</p></div>
      {video.published && <video className="club-video" controls playsInline preload="none" poster={video.poster_url ?? undefined} src={video.video_url} aria-label={video.title} />}
      <div className="video-actions">
        {video.status === "ready" ? <><button type="button" className="ghost-btn" disabled={busy} onClick={() => { reset(); setEditing(video); setTitle(video.title); setDescription(video.description); form.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>Editar</button><button type="button" disabled={busy} onClick={() => void change(video, "publish")}>{video.published ? "Ocultar" : "Publicar"}</button></> : <button type="button" className="ghost-btn" disabled={busy} onClick={() => void change(video, "complete")}>Comprobar carga</button>}
        <button type="button" className="danger-btn" disabled={busy} onClick={() => void change(video, "delete")}>Eliminar</button>
      </div>
    </article>)}</div>
    {!videos.length && !error && <p className="small">Todavía no hay videos cargados.</p>}
  </section>;
}
