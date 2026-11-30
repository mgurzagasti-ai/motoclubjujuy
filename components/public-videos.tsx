"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { PublicVideo } from "@/lib/videos";

export function PublicVideos({ standalone = false }: { standalone?: boolean }) {
  const [videos, setVideos] = useState<PublicVideo[]>([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/videos", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "No se pudieron cargar los videos.");
      setVideos(result.videos || []);
    }).catch((failure) => { if (failure.name !== "AbortError") setError(failure.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);
  if (!standalone && (loading || error || !videos.length)) return null;
  return <section className="videos-section" id="videos" aria-labelledby="videos-title">
    {standalone ? <h1 className="section-title" id="videos-title">Videos del <span>club</span></h1> : <h2 className="section-title" id="videos-title">Videos del <span>club</span></h2>}
    <p>Encuentros, viajes y momentos de Moto Club Jujuy.</p>
    {loading && <p role="status">Cargando videos…</p>}{error && <p role="alert">{error}</p>}
    {!loading && !error && !videos.length && <p>Próximamente compartiremos nuevos videos.</p>}
    <div className="video-grid">{(standalone ? videos : videos.slice(0, 4)).map((video) => <article key={video.id} className="video-public-card">
      <video className="club-video" controls playsInline preload="none" poster={video.poster_url ?? undefined} aria-label={video.title}>
        <source src={video.video_url} type={video.content_type} />
        Tu navegador no puede reproducir este formato de video.
      </video>
      <div className="video-card-copy"><h3>{video.title}</h3>{video.description && <p>{video.description}</p>}</div>
    </article>)}</div>
    {!standalone && <Link className="btn btn-secondary" href="/videos">Ver todos los videos</Link>}
  </section>;
}
