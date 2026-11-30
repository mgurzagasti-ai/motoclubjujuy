import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { createMediaServer } from "../media-server/server.mjs";
import { uploadMedia } from "../media-server/client.mjs";
import { MAX_IMAGE_BYTES, sha256, signUpload } from "../media-server/protocol.mjs";
import { candidateSnapshot, inventory } from "../scripts/migrate-cloudinary.mjs";

const secret = "ab".repeat(32);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ0AAAAASUVORK5CYII=", "base64");

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), "motoclub-media-test-"));
  const server = await createMediaServer({ root, secret, publicUrl: "http://localhost:4310", ...overrides });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    const target = root.startsWith(join(tmpdir(), "motoclub-media-test-"));
    assert.equal(target, true);
    await rm(root, { recursive: true, force: true });
  });
  return { root, server, origin, config: { secret, serverUrl: origin, publicUrl: "http://localhost:4310" } };
}

test("signed upload persists exact bytes and metadata; public reads support HEAD, ETag and ranges", async (t) => {
  const { root, origin, config } = await fixture(t);
  const uploaded = await uploadMedia(png, "image/png", { scope: "garage", ownerId: "11111111-1111-4111-8111-111111111111" }, config);
  assert.match(uploaded.storageKey, /^local\/[a-f0-9-]{36}$/);
  const path = new URL(uploaded.url).pathname;
  const response = await fetch(origin + path);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  const id = uploaded.storageKey.slice(6);
  const record = JSON.parse(await readFile(join(root, "metadata", `${id}.json`), "utf8"));
  assert.equal(record.ownerId, "11111111-1111-4111-8111-111111111111");
  assert.equal(record.sha256, sha256(png));
  const head = await fetch(origin + path, { method: "HEAD" });
  assert.equal(Number(head.headers.get("content-length")), png.length);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await fetch(origin + path, { headers: { "If-None-Match": head.headers.get("etag") } })).status, 304);
  const partial = await fetch(origin + path, { headers: { Range: "bytes=0-7" } });
  assert.equal(partial.status, 206);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), png.subarray(0, 8));
  assert.equal((await fetch(origin + path, { headers: { Range: "bytes=9999-" } })).status, 416);
  assert.equal((await fetch(`${origin}/metadata/${id}.json`)).status, 404);
  assert.equal((await fetch(`${origin}/media/..%2fmetadata%2f${id}.json`)).status, 404);
  assert.equal((await fetch(origin + path, { method: "DELETE" })).status, 404);
});

test("uploads reject missing, incorrect, expired and replayed signatures, altered bodies and browser origins", async (t) => {
  const { origin } = await fixture(t);
  const send = (headers, body = png) => fetch(`${origin}/v1/uploads`, { method: "POST", headers, body });
  assert.equal((await send({})).status, 401);
  assert.equal((await send(signUpload("cd".repeat(32), png, "image/png", { scope: "admin" }))).status, 401);
  assert.equal((await send(signUpload(secret, png, "image/png", { scope: "admin" }, { timestamp: Math.floor(Date.now() / 1000) - 120 }))).status, 401);
  const headers = signUpload(secret, png, "image/png", { scope: "admin" });
  assert.equal((await send(headers)).status, 201);
  assert.equal((await send(headers)).status, 409);
  const altered = Buffer.from(png); altered[20] ^= 1;
  assert.equal((await send(signUpload(secret, png, "image/png", { scope: "admin" }), altered)).status, 400);
  assert.equal((await send(signUpload(secret, png, "image/jpeg", { scope: "admin" }))).status, 415);
  assert.equal((await send({ ...signUpload(secret, png, "image/png", { scope: "admin" }), origin: "https://other.example" })).status, 403);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal((await send(signUpload(secret, svg, "image/svg+xml", { scope: "admin" }), svg)).status, 415);
});

test("storage quota blocks further writes and oversized images cannot be uploaded", async (t) => {
  const { origin } = await fixture(t, { quotaBytes: MAX_IMAGE_BYTES });
  const full = Buffer.alloc(MAX_IMAGE_BYTES); png.copy(full);
  let response = await fetch(`${origin}/v1/uploads`, { method: "POST", headers: signUpload(secret, full, "image/png", { scope: "admin" }), body: full });
  assert.equal(response.status, 201);
  response = await fetch(`${origin}/v1/uploads`, { method: "POST", headers: signUpload(secret, png, "image/png", { scope: "admin" }), body: png });
  assert.equal(response.status, 507);
  const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  response = await fetch(`${origin}/v1/uploads`, { method: "POST", headers: signUpload(secret, oversized, "image/png", { scope: "admin" }), body: oversized });
  assert.equal(response.status, 413);
});

test("migration inventories embedded URLs and Garage references, preserves originals and blocks partial candidates", () => {
  const source = "https://res.cloudinary.com/club/image/upload/c_fill,w_640/v1/gallery/photo.jpg";
  const original = { site_content: [{ fotos: [{ url: source, publicId: "gallery/photo" }], quienes: `<img src="${source}">` }],
    garage_uploads: [{ url: source, provider: "cloudinary", storage_key: "gallery/photo", owner_id: "member" }],
    garage_listings: [{ id: "same-id", images: [source] }] };
  const before = JSON.stringify(original);
  const plan = inventory(original, "club");
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].references.length, 4);
  assert.throws(() => candidateSnapshot(original, plan), /verificadas/);
  const target = { url: "https://media.example.com/media/11111111-1111-4111-8111-111111111111.png", storageKey: "local/11111111-1111-4111-8111-111111111111" };
  plan.entries[0].target = target;
  plan.entries[0].status = "verified";
  const candidate = candidateSnapshot(original, plan);
  assert.equal(candidate.site_content[0].fotos[0].publicId, target.storageKey);
  assert.equal(candidate.garage_uploads[0].storage_key, target.storageKey);
  assert.equal(candidate.garage_uploads[0].provider, "local");
  assert.equal(candidate.garage_listings[0].images[0], target.url);
  assert.equal(candidate.garage_listings[0].id, "same-id");
  assert.equal(JSON.stringify(original), before);
  assert.equal(plan.entries[0].sourceUrl, source);
  assert.equal(inventory({ bad: "https://res.cloudinary.com/foreign/image/upload/x.jpg" }, "club").unsupported.length, 1);
});
