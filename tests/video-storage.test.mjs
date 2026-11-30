import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createMediaServer } from "../media-server/server.mjs";
import * as videoProtocol from "../media-server/video-protocol.mjs";
import * as protocol from "../media-server/protocol.mjs";
import * as mediaClient from "../media-server/client.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ0AAAAASUVORK5CYII=", "base64");
function box(name, body) { const header = Buffer.alloc(8); header.writeUInt32BE(body.length + 8); header.write(name, 4); return Buffer.concat([header, body]); }
// Deliberately minimal structural fixture; the live smoke test uses an actual playable video.
const mp4 = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isommp42")), box("mdat", Buffer.alloc(64)), box("moov", box("free", Buffer.alloc(8)))]);

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), "motoclub-video-test-")), secret = randomBytes(32).toString("hex");
  const server = await createMediaServer({ root, secret, publicUrl: "http://localhost:4310", ...overrides });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections(); await new Promise((done) => server.close(done));
    assert.equal(root.startsWith(join(tmpdir(), "motoclub-video-test-")), true);
    await rm(root, { recursive: true, force: true });
  });
  const id = randomUUID();
  const ticket = (extra = {}) => videoProtocol.signCapability(secret, { action: "upload", id, videoId: id, kind: "video", type: "video/mp4", size: mp4.length, origin: "http://localhost:3005", ...extra });
  const put = (token = ticket(), body = mp4, fileId = id, type = "video/mp4", requestOrigin = "http://localhost:3005") => fetch(`${origin}/v1/direct/${fileId}`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, Origin: requestOrigin, "Content-Type": type }, body });
  const control = async (sequence, published, extra = {}, videoId = id) => {
    const path = `/v1/video-state/${videoId}`, body = Buffer.from(JSON.stringify({ sequence, published, ...extra }));
    return fetch(origin + path, { method: "POST", headers: { Authorization: `Bearer ${videoProtocol.signCapability(secret, { action: "control", path, hash: protocol.sha256(body) })}`, "Content-Type": "application/json" }, body });
  };
  return { root, origin, secret, server, id, ticket, put, control };
}

test("direct video upload streams to disk; draft, publication, ranges, hide and quarantine survive restart", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.put()).status, 201);
  assert.equal((await f.put()).status, 409);
  const url = `${f.origin}/videos/${f.id}.mp4`;
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await f.control(3, true)).status, 200);
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), mp4);
  const partial = await fetch(url, { headers: { Range: "bytes=8-15" } });
  assert.equal(partial.status, 206); assert.deepEqual(Buffer.from(await partial.arrayBuffer()), mp4.subarray(8, 16));
  assert.equal((await fetch(url, { method: "HEAD" })).headers.get("content-length"), String(mp4.length));
  assert.equal((await f.control(4, false)).status, 200);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await f.control(3, true)).status, 409);
  assert.equal((await f.control(4, true)).status, 409);
  assert.equal((await f.control(5, false, { deleted: true })).status, 200);
  assert.deepEqual(await readFile(join(f.root, "trash", `${f.id}.mp4`)), mp4);
  assert.equal((await f.control(6, true)).status, 410);
  // The persisted revocation is read by a fresh API instance.
  const restarted = await createMediaServer({ root: f.root, secret: f.secret, publicUrl: "http://localhost:4310" });
  restarted.listen(0, "127.0.0.1"); await once(restarted, "listening");
  assert.equal((await fetch(`http://127.0.0.1:${restarted.address().port}/videos/${f.id}.mp4`)).status, 404);
  restarted.closeAllConnections(); await new Promise((done) => restarted.close(done));
});

test("direct uploads reject anonymous, altered, expired and wrong-origin tickets; forged containers fail", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.put("invalid")).status, 401);
  assert.equal((await f.put(f.ticket({ expires: Math.floor(Date.now() / 1000) - 2 }))).status, 401);
  assert.equal((await f.put(f.ticket({ kind: "poster" }))).status, 403);
  assert.equal((await f.put(f.ticket(), mp4, f.id, "video/mp4", "https://attacker.example")).status, 403);
  assert.equal((await f.put(f.ticket({ size: mp4.length + 1 }))).status, 413);
  const html = Buffer.alloc(mp4.length, 65);
  assert.equal((await f.put(f.ticket(), html)).status, 415);
  const preflight = await fetch(`${f.origin}/v1/direct/${f.id}`, { method: "OPTIONS", headers: { Origin: "http://localhost:3005", "Access-Control-Request-Method": "PUT" } });
  assert.equal(preflight.status, 204); assert.equal(preflight.headers.get("access-control-allow-origin"), "http://localhost:3005");
  assert.equal((await f.put()).status, 201);
  const publicDelete = await fetch(`${f.origin}/videos/${f.id}.mp4`, { method: "DELETE" }); assert.equal(publicDelete.status, 405);
  assert.equal((await fetch(`${f.origin}/v1/video-state/${f.id}`, { method: "POST", body: "{}" })).status, 401);
});

test("poster ownership is enforced and neither photos nor unrelated thumbnails can be deleted", async (t) => {
  const f = await fixture(t), otherVideoId = randomUUID(), posterId = randomUUID();
  assert.equal((await f.put()).status, 201);
  const posterTicket = f.ticket({ id: posterId, videoId: otherVideoId, kind: "poster", type: "image/png", size: png.length });
  assert.equal((await f.put(posterTicket, png, posterId, "image/png")).status, 201);
  assert.equal((await f.control(2, false, { posterId })).status, 403);
  assert.equal((await fetch(`${f.origin}/media/${posterId}.png`)).status, 404);
  assert.equal((await fetch(`${f.origin}/video-posters/${posterId}.png`)).status, 404);
  assert.equal((await f.control(3, false, { deleted: true })).status, 200);
  assert.deepEqual(await readFile(join(f.root, "files", `${posterId}.png`)), png);
});

test("simultaneous uses of one ticket cannot overwrite or remove a completed file; deleted reservations revoke outstanding tickets", async (t) => {
  const f = await fixture(t), token = f.ticket();
  const responses = await Promise.all([f.put(token), f.put(token)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  assert.deepEqual(await readFile(join(f.root, "files", `${f.id}.mp4`)), mp4);
  const cancelled = await fixture(t);
  assert.equal((await cancelled.control(2, false, { deleted: true })).status, 200);
  assert.equal((await cancelled.put()).status, 410);
});

test("video size, total quota across photos and videos, and reserved disk headroom are enforced", async (t) => {
  const small = await fixture(t, { limits: { maxVideoBytes: mp4.length - 1 } });
  assert.equal((await small.put()).status, 413);
  const f = await fixture(t, { quotaBytes: protocol.MAX_IMAGE_BYTES });
  const photo = Buffer.alloc(protocol.MAX_IMAGE_BYTES); png.copy(photo);
  assert.equal((await fetch(`${f.origin}/v1/uploads`, { method: "POST", headers: protocol.signUpload(f.secret, photo, "image/png", { scope: "admin" }), body: photo })).status, 201);
  assert.equal((await f.put()).status, 507);
  const noSpace = await fixture(t, { limits: { minFreeBytes: Number.MAX_SAFE_INTEGER } });
  assert.equal((await noSpace.put()).status, 507);
});

function databaseFixture() {
  const records = new Map();
  const db = { records, failUpdate: false, from(table) {
    assert.equal(table, "media_videos");
    let operation = "select", payload, filters = [], single = false, columns = "*";
    const query = {
      select(value = "*") { columns = value; return this; },
      eq(key, value) { filters.push((row) => row[key] === value); return this; },
      is(key, value) { return this.eq(key, value); }, order() { return this; }, limit() { return this; },
      insert(value) { operation = "insert"; payload = value; return this; },
      update(value) { operation = "update"; payload = value; return this; },
      single() { single = true; return this; }, maybeSingle() { single = true; return this; },
      then(done, reject) {
        try {
          if (operation === "update" && db.failUpdate) return Promise.resolve({ error: { message: "simulated DB failure" }, data: null }).then(done, reject);
          let rows;
          if (operation === "insert") {
            const record = { revision: 1, deleted_at: null, sha256: null, created_at: new Date().toISOString(), ...payload }; records.set(record.id, record); rows = [record];
          } else {
            rows = [...records.values()].filter((row) => filters.every((filter) => filter(row)));
            if (operation === "update") rows.forEach((row) => Object.assign(row, payload));
          }
          rows = rows.map((row) => columns === "*" ? structuredClone(row) : Object.fromEntries(columns.split(",").map((key) => [key, row[key]])));
          return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(done, reject);
        } catch (error) { return Promise.reject(error).then(done, reject); }
      },
    };
    return query;
  } };
  return db;
}
function loadTs(path, dependencies, env) {
  const output = ts.transpileModule(readFileSync(resolve(path), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  runInNewContext(output, { module, exports: module.exports, require: (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`);
    return dependencies[name];
  }, process: { env }, Buffer, Response, Request, URL, AbortSignal, Date, TextEncoder, structuredClone, fetch });
  return module.exports;
}

test("ADMIN routes exercise real credential validation, Supabase metadata flow, publication and deletion without any production connection", async (t) => {
  const f = await fixture(t), database = databaseFixture();
  const password = randomBytes(24).toString("hex"), username = "test-admin";
  const env = { MEDIA_UPLOADS_ENABLED: "true", MEDIA_VIDEOS_ENABLED: "true", MEDIA_SERVER_SECRET: f.secret, MEDIA_SERVER_URL: f.origin, MEDIA_PUBLIC_URL: "http://localhost:4310", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9999", SUPABASE_SERVICE_ROLE_KEY: "local-test-only", ADMIN_USERNAME: username, ADMIN_PASSWORD: password };
  const admin = loadTs("lib/supabase-admin.ts", { "@supabase/supabase-js": { createClient: () => database } }, env);
  const photoSecurity = loadTs("lib/photo-security.ts", {}, env);
  const videoAdmin = loadTs("lib/video-admin.ts", { "node:crypto": { randomUUID }, "@/lib/supabase-admin": admin, "@/lib/photo-security": photoSecurity, "@/lib/media-storage": { getMediaConfig: () => mediaClient.getMediaConfig(env) }, "../media-server/protocol.mjs": protocol, "../media-server/video-protocol.mjs": videoProtocol }, env);
  const list = loadTs("app/api/admin/videos/route.ts", { "node:crypto": { randomUUID }, "@/lib/video-admin": videoAdmin, "../../../../media-server/video-protocol.mjs": videoProtocol }, env);
  const item = loadTs("app/api/admin/videos/[id]/route.ts", { "@/lib/video-admin": videoAdmin, "../../../../../media-server/video-protocol.mjs": videoProtocol }, env);
  const publicRoute = loadTs("app/api/videos/route.ts", { "@/lib/supabase-admin": admin }, env);
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const request = (method, body, authorization = auth) => new Request("http://localhost:3005/api/admin/videos", { method, headers: { Authorization: authorization, "Content-Type": "application/json", Origin: "http://localhost:3005" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const spec = { title: "Prueba local", description: "Sin servicios productivos", file: { type: "video/mp4", size: mp4.length }, poster: { type: "image/png", size: png.length } };
  for (const authorization of ["", "Bearer member-session", `Basic ${Buffer.from("test-admin:incorrect").toString("base64")}`]) {
    assert.equal((await list.GET(request("GET", undefined, authorization))).status, 401);
    assert.equal((await list.POST(request("POST", spec, authorization))).status, 401);
    for (const method of ["PATCH", "DELETE", "POST"]) assert.equal((await item[method](request(method, {}, authorization), { params: Promise.resolve({ id: f.id }) })).status, 401);
  }
  assert.equal(database.records.size, 0);
  const prepared = await list.POST(request("POST", spec)); assert.equal(prepared.status, 201);
  const reservation = await prepared.json(), id = reservation.video.id, context = { params: Promise.resolve({ id }) };
  const putTicket = (ticket, bytes) => fetch(f.origin + new URL(ticket.url).pathname, { method: "PUT", headers: { Authorization: `Bearer ${ticket.token}`, Origin: "http://localhost:3005", "Content-Type": ticket.type }, body: bytes });
  assert.equal((await putTicket(reservation.upload, mp4)).status, 201);
  assert.equal((await putTicket(reservation.posterUpload, png)).status, 201);
  assert.equal((await item.PATCH(request("PATCH", { action: "complete", expectedRevision: 1 }), context)).status, 200);
  assert.equal((await (await publicRoute.GET()).json()).videos.length, 0);
  assert.equal((await item.PATCH(request("PATCH", { published: true, expectedRevision: 2 }), context)).status, 200);
  assert.equal((await (await publicRoute.GET()).json()).videos.length, 1);
  assert.equal((await fetch(`${f.origin}/videos/${id}.mp4`)).status, 200);
  assert.equal((await item.PATCH(request("PATCH", { published: false, expectedRevision: 2 }), context)).status, 409);
  database.failUpdate = true;
  assert.equal((await item.PATCH(request("PATCH", { published: false, expectedRevision: 3 }), context)).status, 409);
  assert.equal((await fetch(`${f.origin}/videos/${id}.mp4`)).status, 404);
  database.failUpdate = false;
  assert.equal((await item.PATCH(request("PATCH", { title: "Editado", published: false, expectedRevision: 3 }), context)).status, 200);
  assert.equal((await (await publicRoute.GET()).json()).videos.length, 0);
  assert.equal((await item.DELETE(request("DELETE", { expectedRevision: 4 }), context)).status, 200);
  assert.equal((await list.GET(request("GET"))).status, 200);
  assert.equal((await fetch(`${f.origin}/videos/${id}.mp4`)).status, 404);
  assert.deepEqual(await readFile(join(f.root, "trash", `${id}.mp4`)), mp4);
  assert.deepEqual(await readFile(join(f.root, "files", `${reservation.posterUpload.storageKey.slice(6)}.png`)), png);
  env.MEDIA_VIDEOS_ENABLED = "false";
  assert.equal((await list.POST(request("POST", spec))).status, 503);
  assert.deepEqual((await (await publicRoute.GET()).json()).videos, []);
});
