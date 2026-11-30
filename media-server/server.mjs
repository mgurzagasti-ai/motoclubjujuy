import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { assertSecret, authenticateUpload, FILE_PATTERN, imageFormat, MAX_IMAGE_BYTES, mediaBaseUrl, sha256 } from "./protocol.mjs";
import { videoLimits } from "./video-protocol.mjs";
import { storageBudget } from "./storage-budget.mjs";
import { createVideoHandler } from "./video-handler.mjs";
import { createDataHandler } from "../data-server/handler.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(body));
}

export async function createMediaServer(options = {}) {
  const root = resolve(options.root ?? process.env.MEDIA_ROOT ?? "C:\\MotoClubMedia");
  const secret = options.secret ?? process.env.MEDIA_SERVER_SECRET;
  const publicUrl = mediaBaseUrl(options.publicUrl ?? process.env.MEDIA_PUBLIC_URL ?? "http://localhost:4310", "MEDIA_PUBLIC_URL");
  const quotaBytes = Number(options.quotaBytes ?? process.env.MEDIA_QUOTA_BYTES ?? 50 * 1024 ** 3);
  const limits = { ...videoLimits(), ...options.limits };
  assertSecret(secret);
  if (!Number.isSafeInteger(quotaBytes) || quotaBytes < MAX_IMAGE_BYTES) throw new Error("MEDIA_QUOTA_BYTES inválido.");
  const files = join(root, "files"), metadataDirectory = join(root, "metadata");
  for (const directory of [root, files, metadataDirectory, join(root, "trash")]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await lstat(directory)).isSymbolicLink()) throw new Error("No se permiten enlaces en el almacenamiento.");
  }
  const budget = await storageBudget(root, quotaBytes, limits);
  const allowedOrigins = new Set(options.allowedOrigins ?? (process.env.MEDIA_ALLOWED_ORIGINS || "http://localhost:3005,http://127.0.0.1:3005").split(",").map((origin) => origin.trim()).filter(Boolean));
  const videoHandler = createVideoHandler({ root, secret, publicUrl, limits, budget, allowedOrigins, json });
  const dataHandler = options.dataHandler ?? (process.env.DATA_API_ENABLED === "true" ? createDataHandler({
    secret: process.env.DATA_API_SECRET, password: process.env.MCJ_PG_RUNTIME_PASSWORD,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }) : null);
  const nonces = new Map(), rates = new Map();

  const server = createServer({ maxHeaderSize: 12 * 1024, requestTimeout: limits.uploadTimeoutMs, headersTimeout: 10_000 }, async (request, response) => {
    try {
      // Exact paths only: never decode a user-supplied filesystem path.
      const pathname = request.url;
      if (pathname === "/health" && request.method === "GET") return json(response, 200, { ok: true });
      if (dataHandler && await dataHandler(request, response, json)) return;
      if (await videoHandler(request, response)) return;
      if (pathname?.startsWith("/media/") && ["GET", "HEAD"].includes(request.method)) {
        const filename = pathname.slice(7);
        const match = FILE_PATTERN.exec(filename);
        if (!match) throw fail(404, "Imagen no encontrada.");
        const recordPath = join(metadataDirectory, `${match[1]}.json`);
        if ((await lstat(recordPath)).isSymbolicLink()) throw fail(404, "Imagen no encontrada.");
        const record = JSON.parse(await readFile(recordPath, "utf8"));
        const filePath = join(files, filename);
        const info = await lstat(filePath);
        if (!info.isFile() || info.isSymbolicLink() || record.filename !== filename || info.size !== record.size)
          throw fail(404, "Imagen no encontrada.");
        const etag = `"${record.sha256}"`;
        const headers = { "Content-Type": record.type, "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "public, max-age=31536000, immutable",
          "Cross-Origin-Resource-Policy": "cross-origin", "Content-Disposition": `inline; filename="${filename}"`,
          "Accept-Ranges": "bytes", ETag: etag };
        if (request.headers["if-none-match"] === etag) { response.writeHead(304, headers); return response.end(); }
        let start = 0, end = info.size - 1, status = 200;
        if (request.headers.range && (!request.headers["if-range"] || request.headers["if-range"] === etag)) {
          const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
          if (!range || (!range[1] && !range[2])) throw fail(416, "Rango inválido.");
          start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
          end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end;
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) {
            response.setHeader("Content-Range", `bytes */${info.size}`);
            throw fail(416, "Rango inválido.");
          }
          headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
          status = 206;
        }
        response.writeHead(status, { ...headers, "Content-Length": end - start + 1 });
        if (request.method === "HEAD") return response.end();
        await pipeline(createReadStream(filePath, { start, end }), response);
        return;
      }
      if (pathname !== "/v1/uploads" || request.method !== "POST") throw fail(404, "Ruta no encontrada.");
      // Browser clients use the existing authenticated Next routes. No shared secret in the browser.
      if (request.headers.origin) throw fail(403, "Las cargas deben pasar por la API del sitio.");
      const auth = authenticateUpload(secret, request.headers);
      if (!auth) throw fail(401, "Firma inválida o vencida.");
      const now = Date.now();
      for (const [nonce, expires] of nonces) if (expires < now) nonces.delete(nonce);
      for (const [key, rate] of rates) if (rate.expires < now) rates.delete(key);
      if (nonces.has(auth.nonce)) throw fail(409, "Solicitud ya utilizada.");
      if (nonces.size >= 10_000) throw fail(503, "Servidor ocupado.");
      nonces.set(auth.nonce, now + 125_000);
      const rateKey = `${auth.metadata.scope}:${auth.metadata.ownerId || "admin"}`;
      const rate = rates.get(rateKey) || { count: 0, expires: now + 3600_000 };
      if (rate.count >= (auth.metadata.scope === "garage" ? 20 : auth.metadata.scope === "migration" ? 5000 : 120))
        throw fail(429, "Límite de cargas alcanzado.");
      rates.set(rateKey, { ...rate, count: rate.count + 1 });
      const length = Number(request.headers["content-length"]);
      if (!Number.isSafeInteger(length) || length < 1 || length > Math.min(MAX_IMAGE_BYTES, limits.maxPhotoBytes)) throw fail(413, "La imagen supera el límite o falta Content-Length.");
      const release = await budget.reserve(length);
      let committed = false;
      let filePath, recordPath, temporaryPath;
      try {
        const chunks = []; let received = 0;
        for await (const chunk of request) {
          received += chunk.length;
          if (received > length || received > MAX_IMAGE_BYTES) throw fail(413, "Imagen demasiado grande.");
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        if (received !== length || sha256(bytes) !== auth.digest) throw fail(400, "Contenido incompleto o alterado.");
        const format = imageFormat(bytes);
        if (!format || format.type !== auth.type) throw fail(415, "Solo se admiten JPG, PNG y WebP con contenido válido.");
        const id = randomUUID(), filename = `${id}.${format.extension}`;
        filePath = join(files, filename);
        recordPath = join(metadataDirectory, `${id}.json`);
        temporaryPath = `${filePath}.tmp`;
        const record = { id, filename, size: bytes.length, sha256: auth.digest, type: format.type,
          scope: auth.metadata.scope, ownerId: auth.metadata.scope === "garage" ? auth.metadata.ownerId : undefined,
          title: auth.metadata.title || "", description: auth.metadata.description || "", createdAt: new Date().toISOString() };
        await writeFile(temporaryPath, bytes, { flag: "wx", mode: 0o600, flush: true });
        await rename(temporaryPath, filePath);
        await writeFile(recordPath, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
        committed = true;
        json(response, 201, { provider: "local", storageKey: `local/${id}`, url: `${publicUrl}/media/${filename}`,
          sha256: record.sha256, size: record.size, type: record.type });
      } catch (error) {
        for (const path of [temporaryPath, recordPath, filePath].filter(Boolean)) await unlink(path).catch(() => {});
        throw error;
      } finally { release(committed); }
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      const status = error.status || (error.code === "ENOENT" ? 404 : 500);
      json(response, status, { error: status === 500 ? "No se pudo completar la operación de almacenamiento." : error.message });
      request.resume();
    }
  });
  server.maxConnections = 100;
  server.keepAliveTimeout = 5000;
  if (dataHandler) server.on("close", () => { void dataHandler.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const host = process.env.MEDIA_HOST || "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error("La API debe escuchar en 127.0.0.1, detrás del proxy HTTPS.");
  const port = Number(process.env.MEDIA_PORT || 4310);
  const server = await createMediaServer();
  server.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, host, () => console.log(`API de medios en http://${host}:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { server.close(); server.closeIdleConnections(); });
}
