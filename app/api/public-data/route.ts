import { getDataPublic } from "@/lib/data-backend";

export const runtime = "nodejs";
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const denied = () => reply({ data: null, error: { message: "Operación pública inválida." } }, 400);
const readColumns: Record<string, string[]> = {
  site_content: ["slug","nav_items","quienes","fotos","events","novedades","settings","updated_at"],
  page_counters: ["slug","total_visits","updated_at"],
};
export async function POST(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return denied();
  // Browser writes are accepted only from this website; no client can choose an actor.
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return denied();
  const reader = request.body?.getReader();
  if (!reader) return denied();
  const chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const item = await reader.read(); if (item.done) break;
    length += item.value.length; if (length > 16384) { await reader.cancel(); return denied(); } chunks.push(item.value);
  }
  let plan;
  try { plan = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return denied(); }
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return denied();
  const database = getDataPublic();
  if (!database) return reply({ data: null, error: { message: "Datos no configurados." } }, 503);
  if (plan.rpc === "increment_page_visits" && plan.parameters?.page_slug === "home" && Object.keys(plan.parameters).length === 1) {
    const result = await database.rpc("increment_page_visits", { page_slug: "home" }); return reply(result, result.error ? 503 : 200);
  }
  if (plan.operation === "select" && readColumns[plan.table]) {
    const allowed = readColumns[plan.table];
    if (typeof plan.columns !== "string" || !plan.columns.split(",").every((name: string) => allowed.includes(name.trim()))) return denied();
    const filters = plan.filters;
    const expected = plan.table === "site_content" ? "main" : "home";
    if (!Array.isArray(filters) || filters.length !== 1 || filters[0]?.op !== "eq" || filters[0]?.column !== "slug" || filters[0]?.value !== expected) return denied();
    const result = await database.from(plan.table).select(plan.columns).eq("slug", expected).maybeSingle();
    return reply(result, result.error ? 503 : 200);
  }
  if (plan.table === "event_registrations" && plan.operation === "insert") {
    const values = plan.values;
    const fields = ["event_id","full_name","email","phone","city","notes"];
    if (!values || typeof values !== "object" || Array.isArray(values) || Object.keys(values).some((key) => !fields.includes(key)) ||
        typeof values.event_id !== "string" || !values.event_id || values.event_id.length > 200 ||
        typeof values.full_name !== "string" || !values.full_name.trim() || values.full_name.length > 200 ||
        fields.slice(2).some((key) => values[key] != null && (typeof values[key] !== "string" || values[key].length > (key === "notes" ? 2000 : 200)))) return denied();
    // Do not accept registrations against an unpublished or nonexistent event.
    const content = await database.from("site_content").select("events").eq("slug", "main").maybeSingle();
    if (content.error) return reply({ data: null, error: { message: "No se pudo comprobar el evento." } }, 503);
    if (!Array.isArray(content.data?.events) || !content.data.events.some((item: { id?: string; published?: boolean }) => item.id === values.event_id && item.published !== false)) return denied();
    const result = await database.from("event_registrations").insert(values);
    return reply(result, result.error ? 503 : 200);
  }
  return denied();
}
