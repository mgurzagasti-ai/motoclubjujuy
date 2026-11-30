export type ClubVideo = {
  id: string;
  title: string;
  description: string;
  video_url: string;
  poster_url: string | null;
  poster_key: string | null;
  storage_key: string;
  content_type: "video/mp4" | "video/webm";
  size_bytes: number;
  sha256: string | null;
  status: "uploading" | "ready";
  published: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type PublicVideo = Pick<ClubVideo, "id" | "title" | "description" | "video_url" | "poster_url" | "content_type" | "created_at">;
export type VideoUploadTicket = { url: string; token: string; type: string; size: number; storageKey: string };

export function adminVideoHeaders(username: string, password: string) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return { Authorization: `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}` };
}
