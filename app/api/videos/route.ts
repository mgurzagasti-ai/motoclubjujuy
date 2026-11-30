import { getDataPublic } from "@/lib/data-backend";

export const dynamic = "force-dynamic";
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  if (process.env.MEDIA_VIDEOS_ENABLED !== "true") return Response.json({ enabled: false, videos: [] }, { headers });
  const database = getDataPublic();
  if (!database) return Response.json({ error: "La sección de videos estará disponible próximamente." }, { status: 503, headers });
  const { data, error } = await database.from("media_videos").select("id,title,description,video_url,poster_url,content_type,created_at").eq("published", true).eq("status", "ready").is("deleted_at", null).order("created_at", { ascending: false }).limit(100);
  if (error) return Response.json({ error: "No se pudieron cargar los videos." }, { status: 503, headers });
  return Response.json({ enabled: true, videos: data }, { headers });
}
