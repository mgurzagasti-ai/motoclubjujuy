import { createReadStream, createWriteStream } from "node:fs";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { imageFormat, sha256 } from "./protocol.mjs";
import { POSTER_TYPES, UUID, validateVideoContainer, verifyCapability, VIDEO_TYPES } from "./video-protocol.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
async function readRecord(path) {
  if ((await lstat(path)).isSymbolicLink()) throw fail(404, "Archivo no encontrado.");
  return JSON.parse(await readFile(path, "utf8"));
}
async function atomicRecord(path, record) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true }); await rename(temporary, path); }
  finally { await unlink(temporary).catch(() => {}); }
}

export function createVideoHandler({ root, secret, publicUrl, limits, budget, allowedOrigins, json }) {
  const inflight = new Set(), controls = new Set();
  const directPath = /^\/v1\/direct\/([a-f0-9-]{36})$/;
  const statePath = /^\/v1\/video-state\/([a-f0-9-]{36})$/;
  const readPath = /^\/(videos|video-posters)\/([a-f0-9-]{36})\.(mp4|webm|jpg|png|webp)$/;
  const metadataPath = (id) => join(root, "metadata", `video-${id}.json`);
  const visibilityPath = (id) => join(root, "metadata", `video-state-${id}.json`);
  return async (request, response) => {
    const path = request.url;
    const direct = directPath.exec(path || ""), control = statePath.exec(path || ""), read = readPath.exec(path || "");
    if (!direct && !control && !read) return false;
    if (direct) {
      const origin = request.headers.origin;
      if (!origin || !allowedOrigins.has(origin)) throw fail(403, "Origen de carga no autorizado.");
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      if (request.method === "OPTIONS") {
        if (request.headers["access-control-request-method"] !== "PUT") throw fail(405, "Método no permitido.");
        response.writeHead(204, { "Access-Control-Allow-Methods": "PUT", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Max-Age": "600" });
        response.end(); return true;
      }
      if (request.method !== "PUT") throw fail(405, "Método no permitido.");
      const token = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(request.headers.authorization || "")?.[1];
      const claims = verifyCapability(secret, token);
      if (!claims || claims.action !== "upload" || claims.id !== direct[1] || !UUID.test(claims.id) || !UUID.test(claims.videoId) || claims.origin !== origin)
        throw fail(401, "Permiso de carga inválido o vencido.");
      const types = claims.kind === "video" ? VIDEO_TYPES : claims.kind === "poster" ? POSTER_TYPES : {};
      const extension = Object.hasOwn(types, claims.type) ? types[claims.type] : null;
      if (!extension || (claims.kind === "video" && claims.id !== claims.videoId)) throw fail(403, "Permiso inválido.");
      const max = claims.kind === "video" ? limits.maxVideoBytes : limits.maxPhotoBytes;
      const length = Number(request.headers["content-length"]);
      if (!Number.isSafeInteger(claims.size) || claims.size < 1 || claims.size > max || length !== claims.size) throw fail(413, "Tamaño no permitido.");
      if (request.headers["content-type"] !== claims.type) throw fail(415, "Formato no permitido.");
      if (inflight.has(claims.id)) throw fail(409, "La carga ya está en curso.");
      inflight.add(claims.id);
      let release, committed = false, moved = false;
      const filename = `${claims.id}.${extension}`, target = join(root, "files", filename);
      const temporary = join(root, "files", `${filename}.${randomUUID()}.tmp`);
      try {
        try { await lstat(metadataPath(claims.id)); throw fail(409, "Este permiso ya fue utilizado."); } catch (error) { if (error.code !== "ENOENT") throw error; }
        try { if ((await readRecord(visibilityPath(claims.videoId))).deleted) throw fail(410, "Video eliminado."); } catch (error) { if (error.code !== "ENOENT") throw error; }
        release = await budget.reserve(length);
        const hash = createHash("sha256"); let received = 0, head = Buffer.alloc(0);
        const counter = new Transform({ transform(chunk, _encoding, callback) {
          received += chunk.length;
          if (received > length) return callback(fail(413, "Archivo demasiado grande."));
          hash.update(chunk);
          if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
          callback(null, chunk);
        } });
        await pipeline(request, counter, createWriteStream(temporary, { flags: "wx", mode: 0o600, flush: true }), { signal: AbortSignal.timeout(limits.uploadTimeoutMs) });
        if (received !== length) throw fail(400, "Carga incompleta.");
        if (claims.kind === "video" ? !await validateVideoContainer(temporary, claims.type, length) : imageFormat(head)?.type !== claims.type)
          throw fail(415, "El contenido no corresponde a un MP4, WebM o imagen admitida.");
        // Only a server-issued ADMIN capability can create these assets. They start private.
        const record = { id: claims.id, videoId: claims.videoId, kind: claims.kind, filename, type: claims.type, size: length, sha256: hash.digest("hex"), createdAt: new Date().toISOString() };
        try { await lstat(target); throw fail(409, "El archivo ya existe."); } catch (error) { if (error.code !== "ENOENT") throw error; }
        await rename(temporary, target); moved = true;
        await writeFile(metadataPath(claims.id), JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
        committed = true;
        json(response, 201, { provider: "local", storageKey: `local/${claims.id}`, url: `${publicUrl}/${claims.kind === "video" ? "videos" : "video-posters"}/${filename}`, size: length, type: claims.type, sha256: record.sha256 });
      } finally {
        await unlink(temporary).catch(() => {});
        if (moved && !committed) await unlink(target).catch(() => {});
        release?.(committed); inflight.delete(claims.id);
      }
      return true;
    }
    if (control) {
      if (request.method !== "POST" || request.headers.origin) throw fail(403, "Operación interna.");
      const token = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(request.headers.authorization || "")?.[1];
      const claims = verifyCapability(secret, token);
      if (!claims || claims.action !== "control" || claims.path !== path) throw fail(401, "No autorizado.");
      if (Number(request.headers["content-length"]) > 4096) throw fail(413, "Solicitud demasiado grande.");
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 4096) throw fail(413, "Solicitud demasiado grande."); chunks.push(chunk); }
      const body = Buffer.concat(chunks);
      if (claims.hash !== sha256(body)) throw fail(401, "Firma inválida.");
      let action; try { action = JSON.parse(body); } catch { throw fail(400, "Solicitud inválida."); }
      if (!UUID.test(control[1]) || !Number.isSafeInteger(action.sequence) || action.sequence < 1 || typeof action.published !== "boolean" || (action.deleted !== undefined && typeof action.deleted !== "boolean") || (action.deleted && action.published)) throw fail(400, "Estado inválido.");
      if (controls.has(control[1])) throw fail(409, "Operación en curso.");
      controls.add(control[1]);
      try {
        let current = { sequence: 0, published: false };
        try { current = await readRecord(visibilityPath(control[1])); } catch (error) { if (error.code !== "ENOENT") throw error; }
        if (current.deleted && !action.deleted) throw fail(410, "Video eliminado.");
        if (action.sequence < current.sequence || (action.sequence === current.sequence && (action.published !== current.published || !!action.deleted !== !!current.deleted))) throw fail(409, "Estado desactualizado.");
        let record = null;
        try { record = await readRecord(metadataPath(control[1])); } catch (error) { if (error.code !== "ENOENT") throw error; }
        if (record && (record.kind !== "video" || record.videoId !== control[1])) throw fail(403, "El archivo no pertenece al video.");
        let poster = null;
        if (action.posterId !== undefined && action.posterId !== null) {
          if (!UUID.test(action.posterId)) throw fail(400, "Miniatura inválida.");
          poster = await readRecord(metadataPath(action.posterId));
          if (poster.kind !== "poster" || poster.videoId !== control[1]) throw fail(403, "La miniatura no pertenece al video.");
        }
        if (action.published) {
          if (!record) throw fail(404, "Video no disponible.");
          const file = await lstat(join(root, "files", record.filename));
          if (!file.isFile() || file.isSymbolicLink() || file.size !== record.size) throw fail(404, "Video no disponible.");
        }
        await atomicRecord(visibilityPath(control[1]), action);
        if (action.deleted && record) {
          // Logical deletion + quarantine. Never unlink a shared photo or thumbnail.
          await rename(join(root, "files", record.filename), join(root, "trash", record.filename)).catch((error) => { if (error.code !== "ENOENT") throw error; });
        }
        json(response, 200, { ok: true, retained: !!action.deleted, record: record ? { ...record, published: action.published } : null, poster });
      } finally { controls.delete(control[1]); }
      return true;
    }
    if (!["GET", "HEAD"].includes(request.method)) throw fail(405, "Método no permitido.");
    const record = await readRecord(metadataPath(read[2]));
    if (!UUID.test(record.videoId) || record.filename !== `${read[2]}.${read[3]}` || (read[1] === "videos" ? record.kind !== "video" : record.kind !== "poster")) throw fail(404, "Archivo no encontrado.");
    let state; try { state = await readRecord(visibilityPath(record.videoId)); } catch (error) { if (error.code === "ENOENT") throw fail(404, "Video no publicado."); throw error; }
    if (!state.published || state.deleted) throw fail(404, "Video no publicado.");
    const pathOnDisk = join(root, "files", record.filename), info = await lstat(pathOnDisk);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== record.size) throw fail(404, "Archivo no encontrado.");
    const headers = { "Content-Type": record.type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Accept-Ranges": "bytes", "Content-Disposition": "inline", ETag: `"${record.sha256}"` };
    let start = 0, end = info.size - 1, status = 200;
    if (request.headers.range) {
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
      if (!range || (!range[1] && !range[2])) throw fail(416, "Rango inválido.");
      start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) { response.setHeader("Content-Range", `bytes */${info.size}`); throw fail(416, "Rango inválido."); }
      headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`; status = 206;
    }
    response.writeHead(status, { ...headers, "Content-Length": end - start + 1 });
    if (request.method === "HEAD") response.end(); else await pipeline(createReadStream(pathOnDisk, { start, end }), response);
    return true;
  };
}
