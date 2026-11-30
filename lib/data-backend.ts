import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { supabase } from "@/lib/supabase";
import { createQueryClient, type DataClient } from "../data-server/query-client.mjs";
import { DATA_PATH, MAX_DATA_BYTES, dataOrigin, signData } from "../data-server/protocol.mjs";

export function dataBackend(): "supabase" | "postgres" {
  const backend = process.env.DATA_BACKEND || "supabase";
  if (backend !== "supabase" && backend !== "postgres") throw new Error("DATA_BACKEND inválido.");
  return backend;
}
type Actor = { type: "public" | "admin" } | { type: "member"; token: string };
function windowsClient(actor: Actor): DataClient | null {
  const secret = process.env.DATA_API_SECRET, url = process.env.DATA_API_URL;
  if (!secret || !url) return null;
  const origin = dataOrigin(url);
  return createQueryClient(async (plan) => {
    try {
      const body = Buffer.from(JSON.stringify({ actor, plan }));
      if (body.length > MAX_DATA_BYTES) throw new Error();
      const response = await fetch(`${origin}${DATA_PATH}`, { method: "POST", headers: signData(secret, body),
        body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.headers.get("content-type")?.includes("application/json")) throw new Error();
      const result = await response.json();
      if (!response.ok && !result?.error) throw new Error();
      return result;
    } catch {
      // No credentials, JWTs, database errors or remote responses in logs.
      return { data: null, count: null, error: { code: "DATA_UNAVAILABLE", message: "La API Windows no está disponible." } };
    }
  });
}
// Privileged helper: only existing guarded server routes call this function.
export function getDataAdmin(): DataClient | null {
  return dataBackend() === "postgres" ? windowsClient({ type: "admin" }) : getSupabaseAdmin();
}
export function getDataPublic(): DataClient | null {
  return dataBackend() === "postgres" ? windowsClient({ type: "public" }) : supabase;
}
export function getMemberData(accessToken: string, legacyClient: DataClient): DataClient | null {
  return dataBackend() === "postgres" ? windowsClient({ type: "member", token: accessToken }) : legacyClient;
}
