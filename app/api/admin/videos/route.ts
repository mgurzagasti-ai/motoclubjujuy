import { randomUUID } from "node:crypto";
import { assetUrl, authorizeVideoAdmin, readVideoJson, ticketOrigin, uploadSpec, uploadTicket, videoFailure, videoJson, videoText } from "@/lib/video-admin";
import { videoLimits } from "../../../../media-server/video-protocol.mjs";

export const runtime = "nodejs";
export async function GET(request: Request) {
  try {
    const { database } = authorizeVideoAdmin(request);
    const { data, error } = await database.from("media_videos").select("*").is("deleted_at", null).order("created_at", { ascending: false }).limit(200);
    if (error) return videoJson({ error: "No se pudo consultar el catálogo de videos en el servidor de datos." }, 503);
    const limits = videoLimits();
    return videoJson({ videos: data, limits: { maxVideoBytes: limits.maxVideoBytes, maxPhotoBytes: limits.maxPhotoBytes } });
  } catch (error) { return videoFailure(error); }
}
export async function POST(request: Request) {
  try {
    const { config, database } = authorizeVideoAdmin(request), body = await readVideoJson(request);
    const title = videoText(body.title, 120, true), description = videoText(body.description ?? "", 2000);
    const file = uploadSpec(body.file, "video"), poster = body.poster ? uploadSpec(body.poster, "poster") : null;
    const origin = ticketOrigin(request), id = randomUUID(), posterId = poster ? randomUUID() : null;
    const { data, error } = await database.from("media_videos").insert({ id, title, description, storage_key: `local/${id}`, video_url: assetUrl(config, "video", id, file.extension), content_type: file.type, size_bytes: file.size, poster_key: posterId ? `local/${posterId}` : null, poster_url: poster && posterId ? assetUrl(config, "poster", posterId, poster.extension) : null, status: "uploading", published: false }).select("*").single();
    if (error || !data) return videoJson({ error: "No se pudo reservar el video en el servidor de datos." }, 503);
    return videoJson({ video: data, upload: uploadTicket(config, origin, id, file, "video", id), posterUpload: poster && posterId ? uploadTicket(config, origin, id, poster, "poster", posterId) : null }, 201);
  } catch (error) { return videoFailure(error); }
}
