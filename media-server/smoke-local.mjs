import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { getMediaConfig, uploadMedia } from "./client.mjs";
import { sha256 } from "./protocol.mjs";
import { signCapability } from "./video-protocol.mjs";

const config = getMediaConfig();
if (!config || new URL(config.serverUrl).hostname !== "127.0.0.1") throw new Error("Esta prueba solo admite la API local en 127.0.0.1.");
const path = process.argv[2];
if (!path) throw new Error("Indicar la ruta de un MP4 pequeño de prueba.");
const videoSize = (await stat(path)).size;
const type = path.toLowerCase().endsWith(".webm") ? "video/webm" : "video/mp4";
const extension = type === "video/webm" ? "webm" : "mp4";
if (videoSize > 5 * 1024 ** 2) throw new Error("La prueba está limitada a un MP4 de hasta 5 MiB.");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ0AAAAASUVORK5CYII=", "base64");
const photo = await uploadMedia(png, "image/png", { scope: "admin", title: "Prueba local de almacenamiento" }, config);
const photoRead = await fetch(config.serverUrl + new URL(photo.url).pathname);
assert.equal(photoRead.status, 200); assert.equal(sha256(Buffer.from(await photoRead.arrayBuffer())), sha256(png));
const id = randomUUID(), origin = "http://localhost:3005", videoPath = `/videos/${id}.${extension}`;
const token = signCapability(config.secret, { action: "upload", id, videoId: id, kind: "video", type, size: videoSize, origin });
const sent = await fetch(`${config.serverUrl}/v1/direct/${id}`, { method: "PUT", headers: { Origin: origin, Authorization: `Bearer ${token}`, "Content-Type": type, "Content-Length": String(videoSize) }, body: createReadStream(path), duplex: "half" });
assert.equal(sent.status, 201);
const uploaded = await sent.json();
assert.equal((await fetch(config.serverUrl + videoPath)).status, 404);
const control = async (sequence, published) => {
  const controlPath = `/v1/video-state/${id}`, bytes = Buffer.from(JSON.stringify({ sequence, published }));
  const capability = signCapability(config.secret, { action: "control", path: controlPath, hash: sha256(bytes) });
  assert.equal((await fetch(config.serverUrl + controlPath, { method: "POST", headers: { Authorization: `Bearer ${capability}`, "Content-Type": "application/json" }, body: bytes })).status, 200);
};
await control(1, true);
let videoHash;
try {
  const recovered = await fetch(config.serverUrl + videoPath);
  assert.equal(recovered.status, 200);
  videoHash = sha256(Buffer.from(await recovered.arrayBuffer()));
  assert.equal(videoHash, uploaded.sha256);
  assert.equal(videoHash, sha256(await readFile(path)));
  const range = await fetch(config.serverUrl + videoPath, { headers: { Range: "bytes=0-31" } });
  assert.equal(range.status, 206); assert.equal((await range.arrayBuffer()).byteLength, 32);
  assert.equal((await fetch(`${config.serverUrl}/v1/video-state/${id}`, { method: "POST", body: "{}" })).status, 401);
} finally { await control(2, false); }
assert.equal((await fetch(config.serverUrl + videoPath)).status, 404);
const summary = { checkedAt: new Date().toISOString(), photo: { storageKey: photo.storageKey, sha256: photo.sha256, recovered: true }, video: { storageKey: uploaded.storageKey, type, size: videoSize, sha256: videoHash, recovered: true, range: true, hiddenAfterTest: true }, unauthorizedControlRejected: true, supabase: "not contacted" };
let previous = []; try { previous = JSON.parse((await readFile(".media-local-check.json", "utf8")).replace(/^\uFEFF/, "")).checks || []; } catch { /* First local check. */ }
await writeFile(".media-local-check.json", JSON.stringify({ checks: [...previous, summary] }, null, 2));
console.log(`Prueba local correcta: foto y ${extension.toUpperCase()} recuperados con SHA-256 idéntico; Range correcto; control sin firma rechazado; video nuevamente oculto. Supabase no fue contactado.`);
