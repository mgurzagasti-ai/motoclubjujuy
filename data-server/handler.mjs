import { createLocalStore } from "../local-data/postgres.mjs";
import { authenticateData, DATA_PATH, MAX_DATA_BYTES } from "./protocol.mjs";
import { executeQuery } from "./query.mjs";

export function safeDataError(error) {
  const known = ["garage_upload_limit", "garage_active_limit", "garage_limit", "garage_member_not_approved", "confirmed_supabase_email_required", "garage_owner_or_membership_invalid"];
  const message = known.find((item) => String(error?.message).includes(item));
  const code = /^[A-Z0-9_]{2,64}$/.test(error?.code || "") ? error.code : "DATA_UNAVAILABLE";
  const status = error?.status || (code === "42501" ? 403 : code.startsWith("23") ? 409 : 503);
  return { status, body: { data: null, count: null, error: { code, message: message || (status === 401 ? "No autorizado." : status === 403 ? "Permisos insuficientes." : "No se pudo completar la operación de datos.") } } };
}
export function createDataHandler({ secret, store, password, supabaseUrl, supabaseAnonKey, supabaseServiceKey } = {}) {
  if (!/^[a-f0-9]{64}$/i.test(secret || "")) throw new Error("Falta configurar DATA_API_SECRET para la API Windows.");
  const database = store ?? createLocalStore({ password, supabaseUrl, supabaseAnonKey, supabaseServiceKey });
  const nonces = new Map();
  const handler = async (request, response, json) => {
    if (request.url !== DATA_PATH) return false;
    try {
      if (request.method !== "POST" || request.headers["content-type"]?.split(";")[0] !== "application/json") throw Object.assign(new Error(), { status: 405 });
      if (Number(request.headers["content-length"] || 0) > MAX_DATA_BYTES) throw Object.assign(new Error(), { status: 413 });
      if (!request.headers["x-data-signature"]) throw Object.assign(new Error(), { status: 401 });
      const chunks = []; let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > MAX_DATA_BYTES) throw Object.assign(new Error(), { status: 413 });
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks), nonce = authenticateData(secret, request.headers, body);
      if (!nonce || nonces.has(nonce)) throw Object.assign(new Error(), { status: 401 });
      const now = Date.now();
      for (const [key, expires] of nonces) if (expires < now) nonces.delete(key);
      if (nonces.size >= 20000) throw Object.assign(new Error(), { status: 429 });
      nonces.set(nonce, now + 125000);
      let payload;
      try { payload = JSON.parse(body.toString("utf8")); } catch { throw Object.assign(new Error(), { status: 400 }); }
      const actor = payload?.actor;
      let result;
      if (actor?.type === "admin") result = await database.withTrustedAdmin(async (client) => {
        if (payload.plan?.table === "garage_members" && payload.plan.operation === "update" && payload.plan.values?.status === "approved") {
          const target = payload.plan.filters?.find((filter) => filter.op === "eq" && filter.column === "user_id")?.value;
          await database.syncMembershipIdentity(client, target);
        }
        return executeQuery(client, payload.plan, { admin: true });
      });
      else if (actor?.type === "member" && typeof actor.token === "string" && actor.token.length <= 8192) {
        const run = payload.plan?.operation === "select" ? database.withUserReadOnly : database.withUser;
        result = await run(actor.token, (client) => executeQuery(client, payload.plan));
      }
      else if (actor?.type === "public") result = await database.withPublic((client) => executeQuery(client, payload.plan));
      else throw Object.assign(new Error(), { status: 401 });
      json(response, 200, result);
    } catch (error) { const safe = safeDataError(error); json(response, safe.status, safe.body); }
    return true;
  };
  handler.close = () => database.close();
  return handler;
}
