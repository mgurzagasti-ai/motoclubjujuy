import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { getMediaConfig, isLocalMediaUrlForKey, uploadMedia } from "../media-server/client.mjs";
import { imageFormat, MAX_IMAGE_BYTES, sha256 } from "../media-server/protocol.mjs";

function ownedImage(value, cloudName) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").slice(1).map(decodeURIComponent);
    return url.protocol === "https:" && url.hostname === "res.cloudinary.com" && !url.username && !url.password && !url.port &&
      parts[0] === cloudName && parts[1] === "image" && parts[2] === "upload" && parts.length > 3;
  } catch { return false; }
}

export function inventory(snapshot, cloudName) {
  if (!/^[a-zA-Z0-9_-]+$/.test(cloudName || "")) throw new Error("Indicar --cloud-name con la cuenta de origen.");
  const found = new Map(), unsupported = [];
  const walk = (value, path) => {
    if (typeof value === "string") {
      for (const match of value.matchAll(/https?:\/\/res\.cloudinary\.com\/[^\s"'<>]+/g)) {
        const url = match[0].replace(/[),;]+$/, "");
        if (!ownedImage(url, cloudName)) { unsupported.push({ path, sourceUrl: url }); continue; }
        if (!found.has(url)) found.set(url, { sourceUrl: url, references: [], status: "pending" });
        const paths = found.get(url).references;
        if (!paths.includes(path)) paths.push(path);
      }
    } else if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}/${i}`));
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value))
      walk(item, `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
  };
  walk(snapshot, "");
  return { version: 1, cloudName, entries: [...found.values()], unsupported };
}

async function readImage(response) {
  if (!response.ok || !response.body) throw new Error(`Descarga rechazada (${response.status}).`);
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    await response.body.cancel(); throw new Error("La imagen supera 4 MB; preparar una conversión antes del traslado.");
  }
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) throw new Error("La imagen supera 4 MB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function verifyTarget(target, config) {
  if (!target || !isLocalMediaUrlForKey(target.url, target.storageKey, config.publicUrl))
    throw new Error("La copia no pertenece al servidor configurado.");
  const response = await fetch(target.url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  const bytes = await readImage(response);
  if (sha256(bytes) !== target.sha256 || bytes.length !== target.size) throw new Error("La copia local no coincide con su checksum.");
}

export async function downloadEntry(entry, cloudName, config = getMediaConfig()) {
  if (!config) throw new Error("Falta configurar el servidor de medios.");
  if (!ownedImage(entry.sourceUrl, cloudName)) throw new Error("Origen Cloudinary no permitido.");
  if (entry.target) { await verifyTarget(entry.target, config); return entry.target; }
  const response = await fetch(entry.sourceUrl, {
    headers: { Accept: "image/webp,image/png,image/jpeg" }, redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  const bytes = await readImage(response);
  const format = imageFormat(bytes);
  if (!format) throw new Error("Formato no admitido; preparar JPG, PNG o WebP conservando el original.");
  // Retain the destination even if later verification is interrupted, so a retry never duplicates it.
  entry.target = await uploadMedia(bytes, format.type, { scope: "migration" }, config);
  await verifyTarget(entry.target, config);
  return entry.target;
}

export function candidateSnapshot(snapshot, plan) {
  if (plan.unsupported?.length || plan.entries.some((entry) => entry.status !== "verified" || !entry.target))
    throw new Error("Todas las referencias deben estar copiadas y verificadas antes de generar el candidato.");
  const mapping = new Map(plan.entries.map((entry) => [entry.sourceUrl, entry.target]));
  const walk = (value) => {
    if (typeof value === "string") {
      // One pass avoids replacing a newly generated URL or a prefix of another source URL.
      return value.replace(/https?:\/\/res\.cloudinary\.com\/[^\s"'<>]+/g, (match) => {
        const source = match.replace(/[),;]+$/, "");
        const target = mapping.get(source);
        return target ? target.url + match.slice(source.length) : match;
      });
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const next = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
      const target = mapping.get(value.url);
      if (target) {
        if (typeof value.publicId === "string") next.publicId = target.storageKey;
        if (typeof value.storage_key === "string") next.storage_key = target.storageKey;
        if (value.provider === "cloudinary") next.provider = "local";
      }
      return next;
    }
    return value;
  };
  return walk(snapshot);
}

async function saveJson(file, value, exclusive = false) {
  await mkdir(dirname(file), { recursive: true });
  const text = JSON.stringify(value, null, 2) + "\n";
  if (exclusive) return writeFile(file, text, { flag: "wx", mode: 0o600, flush: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, text, { mode: 0o600, flush: true });
  await rename(temporary, file);
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    plan: { type: "string" }, download: { type: "string" }, candidate: { type: "string" },
    snapshot: { type: "string" }, out: { type: "string" }, "cloud-name": { type: "string" },
  } });
  if ([values.plan, values.download, values.candidate].filter(Boolean).length !== 1)
    throw new Error("Elegir --plan export.json --cloud-name cuenta --out plan.json, --download plan.json o --candidate plan.json --snapshot export.json --out candidato.json.");
  if (values.plan) {
    if (!values.out) throw new Error("Indicar --out; el archivo de origen nunca se modifica.");
    const bytes = await readFile(resolve(values.plan));
    const plan = inventory(JSON.parse(bytes.toString("utf8")), values["cloud-name"]);
    plan.snapshotSha256 = sha256(bytes);
    await saveJson(resolve(values.out), plan, true);
    console.log(`Plan: ${plan.entries.length} imágenes; ${plan.unsupported.length} referencias pendientes de resolver. Sin descargas ni cambios de referencias.`);
    return;
  }
  const planFile = resolve(values.download || values.candidate);
  const plan = JSON.parse(await readFile(planFile, "utf8"));
  if (plan.version !== 1 || !Array.isArray(plan.entries) || !Array.isArray(plan.unsupported)) throw new Error("Manifiesto inválido.");
  const config = getMediaConfig();
  if (!config) throw new Error("Falta configurar MEDIA_SERVER_URL, MEDIA_PUBLIC_URL y MEDIA_SERVER_SECRET.");
  if (values.download) {
    for (const entry of plan.entries) {
      try { await downloadEntry(entry, plan.cloudName, config); entry.status = "verified"; delete entry.error; }
      catch (error) { entry.status = "failed"; entry.error = error.message; }
      await saveJson(planFile, plan);
    }
    const pending = plan.entries.filter((entry) => entry.status !== "verified").length + plan.unsupported.length;
    console.log(`Copias verificadas: ${plan.entries.length - plan.entries.filter((entry) => entry.status !== "verified").length}; pendientes: ${pending}. Cloudinary y Supabase intactos.`);
    if (pending) process.exitCode = 1;
    return;
  }
  if (!values.snapshot || !values.out) throw new Error("Indicar --snapshot y --out para generar un archivo separado.");
  const bytes = await readFile(resolve(values.snapshot));
  if (sha256(bytes) !== plan.snapshotSha256) throw new Error("El snapshot cambió desde el inventario; generar un plan nuevo.");
  const snapshot = JSON.parse(bytes.toString("utf8"));
  // Check completeness and reference paths; a shortened or edited manifest cannot silently omit assets.
  const expected = inventory(snapshot, plan.cloudName);
  if (expected.unsupported.length || expected.entries.length !== plan.entries.length ||
      expected.entries.some((entry) => !plan.entries.some((planned) => planned.sourceUrl === entry.sourceUrl &&
        JSON.stringify(planned.references) === JSON.stringify(entry.references))))
    throw new Error("El manifiesto no cubre todas las referencias del snapshot.");
  const candidate = candidateSnapshot(snapshot, plan);
  for (const entry of plan.entries) await verifyTarget(entry.target, config);
  await saveJson(resolve(values.out), candidate, true);
  console.log("Candidato escrito en un archivo nuevo. No se modificó Supabase, Cloudinary ni el snapshot original.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
