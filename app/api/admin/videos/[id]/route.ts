import { assetUrl, authorizeVideoAdmin, controlVideo, loadVideo, readVideoJson, ticketOrigin, uploadSpec, uploadTicket, videoError, videoFailure, videoJson, videoText } from "@/lib/video-admin";
import { UUID } from "../../../../../media-server/video-protocol.mjs";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, context: Context) {
  try {
    const { config, database } = authorizeVideoAdmin(request), { id } = await context.params;
    const current = await loadVideo(database, id), body = await readVideoJson(request);
    if (body.action !== "poster" || current.status !== "ready") throw videoError(400, "Operación inválida.");
    const spec = uploadSpec(body.file, "poster");
    return videoJson({ upload: uploadTicket(config, ticketOrigin(request), id, spec, "poster") });
  } catch (error) { return videoFailure(error); }
}
export async function PATCH(request: Request, context: Context) {
  try {
    const { config, database } = authorizeVideoAdmin(request), { id } = await context.params;
    const body = await readVideoJson(request), current = await loadVideo(database, id);
    if (body.expectedRevision !== current.revision) throw videoError(409, "El video cambió en otra sesión. Recargá la lista.");
    const complete = body.action === "complete";
    if (!complete && current.status !== "ready") throw videoError(409, "Primero completá la carga del video.");
    if (body.published !== undefined && typeof body.published !== "boolean") throw videoError(400, "Publicación inválida.");
    const published = complete ? false : (body.published as boolean | undefined) ?? current.published;
    const title = body.title === undefined ? current.title : videoText(body.title, 120, true);
    const description = body.description === undefined ? current.description : videoText(body.description, 2000);
    const posterKey = body.posterKey === undefined ? current.poster_key : body.posterKey;
    if (posterKey !== null && (typeof posterKey !== "string" || !UUID.test(posterKey.slice(6)) || !posterKey.startsWith("local/"))) throw videoError(400, "Miniatura inválida.");
    const revision = current.revision + 1;
    // Revoke access before changing the catalog. Monotonic sequences prevent stale requests reopening hidden videos.
    const assets = await controlVideo(config, id, revision * 2, false, { posterId: typeof posterKey === "string" ? posterKey.slice(6) : null });
    if (!assets.record) throw videoError(409, "Terminá de subir el archivo antes de completar la reserva.");
    if (assets.record.type !== current.content_type || assets.record.size !== current.size_bytes || (current.sha256 && assets.record.sha256 !== current.sha256)) throw videoError(409, "El archivo no coincide con la reserva.");
    const posterUrl = assets.poster ? assetUrl(config, "poster", assets.poster.id, assets.poster.filename.split(".").at(-1)!) : null;
    const { data, error } = await database.from("media_videos").update({ title, description, published, revision, status: "ready", sha256: assets.record.sha256, poster_key: posterKey, poster_url: posterUrl, updated_at: new Date().toISOString() }).eq("id", id).eq("revision", current.revision).is("deleted_at", null).select("*").maybeSingle();
    if (error || !data) throw videoError(409, "No se guardó el cambio. Recargá la lista; la reproducción queda protegida.");
    await controlVideo(config, id, revision * 2 + 1, published, { posterId: typeof posterKey === "string" ? posterKey.slice(6) : null });
    return videoJson({ video: data });
  } catch (error) { return videoFailure(error); }
}
export async function DELETE(request: Request, context: Context) {
  try {
    const { config, database } = authorizeVideoAdmin(request), { id } = await context.params;
    const body = await readVideoJson(request), current = await loadVideo(database, id);
    if (body.expectedRevision !== current.revision) throw videoError(409, "El video cambió. Recargá la lista antes de eliminarlo.");
    const revision = current.revision + 1;
    // An unfinished reservation has no playable asset. Completed files must be revoked first.
    await controlVideo(config, id, revision * 2, false, { deleted: current.status === "uploading" });
    const { error, data } = await database.from("media_videos").update({ published: false, deleted_at: new Date().toISOString(), revision }).eq("id", id).eq("revision", current.revision).is("deleted_at", null).select("id").maybeSingle();
    if (error || !data) throw videoError(409, "No se pudo eliminar. Recargá la lista.");
    if (current.status === "ready") await controlVideo(config, id, revision * 2 + 1, false, { deleted: true });
    return videoJson({ ok: true, retained: true, message: "Video eliminado del catálogo y reproducción bloqueada. El original se conserva; las miniaturas compartidas no se borran." });
  } catch (error) { return videoFailure(error); }
}
