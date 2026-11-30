import { getMediaConfig, isLocalMediaUrlForKey, uploadMedia, type MediaMetadata } from "../media-server/client.mjs";
import { validatePhotoFile } from "@/lib/photo-security";

export { getMediaConfig, isLocalMediaUrlForKey };

export async function storeMediaPhoto(file: File, metadata: MediaMetadata) {
  if (process.env.MEDIA_UPLOADS_ENABLED !== "true") throw new Error("Las nuevas cargas locales todavía no están habilitadas en este entorno.");
  const error = await validatePhotoFile(file);
  if (error) throw new Error(error);
  return uploadMedia(Buffer.from(await file.arrayBuffer()), file.type, metadata);
}
