import { NextResponse } from "next/server";
import { getDataPublic } from "@/lib/data-backend";

export async function GET() {
  const supabase = getDataPublic();
  if (!supabase) return NextResponse.json({ error: "Supabase no está configurado." }, { status: 503 });
  const { data, error } = await supabase.from("garage_categories")
    .select("slug,label,active").eq("active", true).order("label");
  if (error) return NextResponse.json({ error: "No se pudieron cargar las categorías." }, { status: 500 });
  return NextResponse.json({ categories: data || [] }, { headers: { "Cache-Control": "no-store" } });
}
