import { randomUUID } from "node:crypto";
import { validateAdminCredentials } from "@/lib/supabase-admin";
import { getDataAdmin } from "@/lib/data-backend";
import { parseAdminPhotoAuthorization } from "@/lib/photo-security";
import { getMediaConfig } from "@/lib/media-storage";
import { sha256 } from "../media-server/protocol.mjs";
import { POSTER_TYPES, signCapability, UUID, VIDEO_TYPES, videoLimits } from "../media-server/video-protocol.mjs";
import type { ClubVideo } from "@/lib/videos";

export const videoError = (status: number, message: string) => Object.assign(new Error(message), { status });
export const videoJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export function videoFailure(error: unknown) {
  const status = error instanceof Error && "status" in error ? Number(error.status) : 500;
  return videoJson({ error: status === 500 ? "No se pudo completar la operación. Comprobá la conexión con el servidor de datos." : (error as Error).message }, status);
}
export function authorizeVideoAdmin(request: Request) {
  const credentials = parseAdminPhotoAuthorization(request.headers.get("authorization"));
  if (!credentials || !validateAdminCredentials(credentials.username, credentials.password)) throw videoError(401, "Solo ADMIN puede gestionar videos.");
  if (process.env.MEDIA_VIDEOS_ENABLED !== "true" || process.env.MEDIA_UPLOADS_ENABLED !== "true") throw videoError(503, "Las cargas locales todavía no están habilitadas en este entorno.");
  const config = getMediaConfig(), database = getDataAdmin();
  if (!config || !database) throw videoError(503, "Falta configurar la API multimedia y el backend de datos.");
  return { config, database };
}

export async function readVideoJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw videoError(415, "Se esperaba JSON.");
  const reader = request.body?.getReader();
  if (!reader) throw videoError(400, "Solicitud vacía.");
  const chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const item = await reader.read(); if (item.done) break;
    length += item.value.byteLength;
    if (length > 16384) { await reader.cancel(); throw videoError(413, "Solicitud demasiado grande."); }
    chunks.push(item.value);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || Array.isArray(body) || typeof body !== "object") throw new Error();
    return body;
  } catch { throw videoError(400, "JSON inválido."); }
}

export function videoText(value: unknown, max: number, required = false) {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) throw videoError(400, "Revisá el título y la descripción.");
  return value.trim();
}
export function uploadSpec(value: unknown, kind: "video" | "poster") {
  const file = value as { type?: string; size?: number } | null;
  const limits = videoLimits(), types = kind === "video" ? VIDEO_TYPES : POSTER_TYPES;
  if (!file || typeof file.type !== "string" || !Object.hasOwn(types, file.type)) throw videoError(415, "Seleccioná MP4/WebM o una miniatura JPG/PNG/WebP.");
  if (!Number.isSafeInteger(file.size) || !file.size || file.size < 1 || file.size > (kind === "video" ? limits.maxVideoBytes : limits.maxPhotoBytes)) throw videoError(413, "El archivo supera el límite configurado.");
  return { type: file.type, size: file.size, extension: types[file.type] };
}
export function ticketOrigin(request: Request) {
  const origin = request.headers.get("origin") || new URL(request.url).origin;
  const allowed = (process.env.MEDIA_ALLOWED_ORIGINS || "http://localhost:3005,http://127.0.0.1:3005").split(",").map((entry) => entry.trim());
  if (!allowed.includes(origin)) throw videoError(403, "Origen de ADMIN no autorizado para cargas directas.");
  return origin;
}
export function uploadTicket(config: NonNullable<ReturnType<typeof getMediaConfig>>, origin: string, videoId: string, spec: ReturnType<typeof uploadSpec>, kind: "video" | "poster", id = randomUUID()) {
  return { url: `${config.publicUrl}/v1/direct/${id}`, token: signCapability(config.secret, { action: "upload", id, videoId, kind, origin, type: spec.type, size: spec.size }), type: spec.type, size: spec.size, storageKey: `local/${id}` };
}
export function assetUrl(config: NonNullable<ReturnType<typeof getMediaConfig>>, kind: "video" | "poster", id: string, extension: string) {
  return `${config.publicUrl}/${kind === "video" ? "videos" : "video-posters"}/${id}.${extension}`;
}
export async function loadVideo(database: NonNullable<ReturnType<typeof getDataAdmin>>, id: string) {
  if (!UUID.test(id)) throw videoError(400, "Video inválido.");
  const { data, error } = await database.from("media_videos").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
  if (error) throw videoError(503, "No se pudo consultar el catálogo de videos en el servidor de datos.");
  if (!data) throw videoError(404, "Video no encontrado.");
  return data as ClubVideo;
}
type AssetRecord = { id: string; kind: string; videoId: string; filename: string; type: string; size: number; sha256: string };
export async function controlVideo(config: NonNullable<ReturnType<typeof getMediaConfig>>, id: string, sequence: number, published: boolean, options: { deleted?: boolean; posterId?: string | null } = {}) {
  const path = `/v1/video-state/${id}`;
  const bytes = Buffer.from(JSON.stringify({ sequence, published, ...options }));
  const token = signCapability(config.secret, { action: "control", path, hash: sha256(bytes), expires: Math.floor(Date.now() / 1000) + 60 });
  const response = await fetch(`${config.serverUrl}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: bytes, redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw videoError(response.status === 404 ? 409 : response.status, response.status === 404 ? "Terminá de subir el video y su miniatura antes de guardarlo." : "La API multimedia rechazó el cambio. Recargá la lista e intentá de nuevo.");
  return await response.json() as { record: AssetRecord | null; poster: AssetRecord | null; retained: boolean };
}
