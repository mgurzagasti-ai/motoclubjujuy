import { NextResponse } from "next/server";
import { getMediaConfig, isLocalMediaUrlForKey, storeMediaPhoto } from "@/lib/media-storage";
import {
  MAX_PHOTO_BYTES,
  parseAdminPhotoAuthorization,
  planPhotoDeletion,
  validatePhotoFile,
} from "@/lib/photo-security";
import type { MotoPhoto } from "@/lib/site-data";
import { validateAdminCredentials } from "@/lib/supabase-admin";
import { getDataAdmin } from "@/lib/data-backend";
import { readSiteContentState } from "@/lib/site-content-store";
import { isSiteContentVersionCurrent, nextSiteContentUpdatedAt } from "@/lib/site-content-version";

function adminAuthError(request: Request) {
  const credentials = parseAdminPhotoAuthorization(request.headers.get("authorization"));
  if (!credentials || !validateAdminCredentials(credentials.username, credentials.password)) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  return null;
}

export async function GET() {
  // Gallery references use DATA_BACKEND; original file URLs remain unchanged.
  let configured = false;
  try { configured = Boolean(getMediaConfig()); } catch { /* Uploads fail closed. */ }
  return NextResponse.json({ enabled: true, provider: "local", configured, photos: [] });
}

export async function POST(request: Request) {
  const authError = adminAuthError(request);
  if (authError) {
    return authError;
  }

  if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    return NextResponse.json({ error: "Se esperaba un formulario con una imagen." }, { status: 415 });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (contentLength > MAX_PHOTO_BYTES + 64 * 1024) {
    return NextResponse.json({ error: "La imagen supera el límite de 4 MB." }, { status: 413 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "No se pudo leer el formulario." }, { status: 400 });
  }

  const file = formData.get("file");
  if (formData.has("sourceUrl")) {
    return NextResponse.json(
      { error: "Por seguridad, descargá la imagen y subí el archivo desde tu equipo." },
      { status: 400 }
    );
  }

  if (formData.getAll("file").length !== 1 || !(file instanceof File)) {
    return NextResponse.json({ error: "Debés seleccionar una imagen." }, { status: 400 });
  }

  const titleValue = formData.get("title");
  const descriptionValue = formData.get("description");
  if (
    (titleValue !== null && typeof titleValue !== "string") ||
    (descriptionValue !== null && typeof descriptionValue !== "string")
  ) {
    return NextResponse.json({ error: "Los datos de la imagen no son válidos." }, { status: 400 });
  }

  const title = (titleValue || "").trim();
  const description = (descriptionValue || "").trim();
  if (title.length > 120 || description.length > 500) {
    return NextResponse.json({ error: "El título o la descripción son demasiado largos." }, { status: 400 });
  }

  const fileError = await validatePhotoFile(file);
  if (fileError) {
    return NextResponse.json({ error: fileError }, { status: 400 });
  }

  try {
    const stored = await storeMediaPhoto(file, { scope: "admin", title, description });
    const photo: MotoPhoto = { url: stored.url, publicId: stored.storageKey,
      titulo: title || "Nueva imagen", descripcion: description };
    return NextResponse.json({ photo });
  } catch {
    return NextResponse.json({ error: "No se pudo almacenar la imagen. Revisá la configuración y conexión del servidor de medios." }, { status: 502 });
  }
}

export async function DELETE(request: Request) {
  const authError = adminAuthError(request);
  if (authError) {
    return authError;
  }

  let payload: { publicId?: unknown; expectedUpdatedAt?: unknown };
  try {
    payload = (await request.json()) as { publicId?: unknown; expectedUpdatedAt?: unknown };
  } catch {
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }

  const publicId = typeof payload?.publicId === "string" ? payload.publicId.trim() : "";

  if (!publicId || publicId.length > 500) {
    return NextResponse.json({ error: "Identificador de imagen inválido." }, { status: 400 });
  }

  const local = publicId.startsWith("local/");
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || "";
  const folder = (process.env.CLOUDINARY_FOLDER || "motoclubjujuy/gallery").replace(/^\/+|\/+$/g, "");
  if (!local && (!cloudName || !folder || !publicId.startsWith(`${folder}/`))) {
    return NextResponse.json(
      { error: "La imagen no pertenece a la carpeta administrada por este sitio." },
      { status: 403 }
    );
  }

  const current = await readSiteContentState();
  if (!current.ok) {
    return NextResponse.json({ error: current.error }, { status: current.status });
  }

  if (
    !Object.prototype.hasOwnProperty.call(payload, "expectedUpdatedAt") ||
    (payload.expectedUpdatedAt !== null &&
      (typeof payload.expectedUpdatedAt !== "string" || !payload.expectedUpdatedAt))
  ) {
    return NextResponse.json(
      { error: "Falta la versión de la galería. Recargá ADMIN antes de borrar." },
      { status: 428 }
    );
  }

  if (!isSiteContentVersionCurrent(payload.expectedUpdatedAt as string | null, current.state.updatedAt)) {
    return NextResponse.json(
      { error: "El contenido cambió en otra pestaña. No se borró la imagen; recargá ADMIN para revisar los cambios." },
      { status: 409 }
    );
  }

  const deletion = planPhotoDeletion(current.state.content, current.state.settings, publicId, cloudName,
    local ? (url) => isLocalMediaUrlForKey(url, publicId) : undefined);
  if (!deletion.ok) {
    return NextResponse.json(
      {
        error:
          deletion.reason === "in-use"
            ? "La imagen también se usa en otra sección. Quitá esa referencia antes de borrarla."
            : deletion.reason === "not-owned"
              ? "La imagen registrada no coincide con un archivo administrado por este sitio."
            : "Imagen no encontrada en la galería.",
      },
      { status: deletion.reason === "in-use" ? 409 : deletion.reason === "not-owned" ? 403 : 404 }
    );
  }

  const admin = getDataAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Supabase no está configurado." }, { status: 500 });
  }

  if (!current.state.updatedAt) {
    return NextResponse.json({ error: "No se pudo comprobar la versión de la galería." }, { status: 409 });
  }

  const { data, error } = await admin
    .from("site_content")
    .update({
      fotos: deletion.photos,
      updated_at: nextSiteContentUpdatedAt(current.state.updatedAt, Date.now()),
    })
    .eq("slug", "main")
    .eq("updated_at", current.state.updatedAt)
    .select("fotos, updated_at")
    .maybeSingle();

  if (error) {
    return NextResponse.json(
      { error: "No se pudo quitar la referencia de la imagen. El archivo sigue intacto." },
      { status: 500 }
    );
  }

  if (!data) {
    return NextResponse.json(
      { error: "La galería cambió durante el borrado. Actualizá la página e intentá nuevamente." },
      { status: 409 }
    );
  }

  // Remove the gallery reference only. Retain originals during the migration,
  // including files that may still be referenced by Garage or other sections.
  return NextResponse.json({
    ok: true, photos: deletion.photos, updatedAt: data.updated_at, cleanupPending: false,
    warning: "Se quitó la referencia de la galería; el archivo original se conserva.",
  });
}
