import { garageAdminContext } from "@/lib/garage-auth";

export async function GET(request: Request) {
  const database = garageAdminContext(request);
  if (!database) return Response.json({ error: "No autorizado." }, { status: 401 });
  const result = await database.from("site_content")
    .select("nav_items,quienes,fotos,events,novedades,settings,updated_at").eq("slug", "main").maybeSingle();
  return Response.json(result, { status: result.error ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
