import { NextResponse } from "next/server";
import { createApiAuthError, isApiTokenValid } from "@/lib/api-auth";
import { MAX_PHOTO_BYTES, validatePhotoFile } from "@/lib/photo-security";
import { storeMediaPhoto } from "@/lib/media-storage";

export async function POST(request: Request) {
  const auth = isApiTokenValid(request);
  if (!auth.ok) return createApiAuthError(auth.reason);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data"))
    return NextResponse.json({ success: false, error: "Se esperaba una imagen." }, { status: 415 });
  if (Number(request.headers.get("content-length") || 0) > MAX_PHOTO_BYTES + 128 * 1024)
    return NextResponse.json({ success: false, error: "La imagen supera 4 MB." }, { status: 413 });
  let form: FormData;
  try { form = await request.formData(); } catch {
    return NextResponse.json({ success: false, error: "Formulario inválido." }, { status: 400 });
  }
  const file = form.get("file");
  if (form.has("sourceUrl") || form.getAll("file").length !== 1 || !(file instanceof File))
    return NextResponse.json({ success: false, error: "Subí un archivo local; no se admiten descargas desde URLs." }, { status: 400 });
  const title = form.get("title"), description = form.get("description");
  if ((title !== null && (typeof title !== "string" || title.length > 120)) ||
      (description !== null && (typeof description !== "string" || description.length > 500)))
    return NextResponse.json({ success: false, error: "Título o descripción inválidos." }, { status: 400 });
  const error = await validatePhotoFile(file);
  if (error) return NextResponse.json({ success: false, error }, { status: 400 });
  try {
    const stored = await storeMediaPhoto(file, { scope: "admin", title: title || "", description: description || "" });
    return NextResponse.json({ success: true, url: stored.url, filename: stored.storageKey.slice(6) });
  } catch {
    return NextResponse.json({ success: false, error: "No se pudo almacenar la imagen en el servidor de medios." }, { status: 502 });
  }
}
