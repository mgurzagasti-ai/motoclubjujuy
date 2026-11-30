import { storeMediaPhoto } from "@/lib/media-storage";

export type GarageStoredPhoto = { url: string; provider: string; storageKey: string };

export async function storeGaragePhoto(file: File, ownerId: string): Promise<GarageStoredPhoto> {
  const photo = await storeMediaPhoto(file, { scope: "garage", ownerId });
  return { url: photo.url, provider: photo.provider, storageKey: photo.storageKey };
}
