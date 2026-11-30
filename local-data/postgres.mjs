import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const denied = () => Object.assign(new Error("Se requiere una sesión válida de Supabase Auth."), { status: 401 });

// Private Windows adapter. Only the HTTP gateway holds the runtime password.
export function createLocalStore({ password, user = "mcj_runtime", host = "127.0.0.1", port = 5432, database = "motoclubjujuy", supabaseUrl = "", supabaseAnonKey = "", supabaseServiceKey = "", authClient, rollbackOnly = false } = {}) {
  if (host !== "127.0.0.1" || Number(port) !== 5432 || database !== "motoclubjujuy" || user !== "mcj_runtime" || !password)
    throw new Error("El adaptador admite únicamente mcj_runtime en la base local explícita.");
  const issuer = supabaseUrl ? `${new URL(supabaseUrl).origin}/auth/v1` : "";
  const auth = authClient ?? (supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null);
  const authAdmin = supabaseUrl && supabaseServiceKey ? createClient(supabaseUrl, supabaseServiceKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const pool = new pg.Pool({ host, port, database, user, password, max: 4, connectionTimeoutMillis: 5000,
    application_name: "motoclub-windows-data", types: { getTypeParser(oid, format) {
      // Preserve bigint/numeric and microseconds in optimistic concurrency timestamps.
      return format !== "binary" && [20,1700,1114,1184].includes(oid) ? (value) => value : pg.types.getTypeParser(oid, format);
    } } });
  async function transaction(identity, work, { trustedAdmin = false, readOnly = false } = {}) {
    const client = await pool.connect();
    try {
      await client.query(readOnly ? "begin read only" : "begin");
      await client.query("set local timezone='UTC'; set local datestyle='ISO, YMD'; set local statement_timeout='15s'; set local lock_timeout='5s'");
      await client.query("select set_config('app.trusted_admin',$1,true)", [trustedAdmin ? "true" : "false"]);
      await client.query("select set_config('app.user_id',$1,true),set_config('app.auth_issuer',$2,true),set_config('app.email_confirmed',$3,true)", [identity?.id ?? "", issuer, identity?.email_confirmed_at ? "true" : "false"]);
      if (identity && !readOnly) await client.query("select app_private.ensure_identity()");
      const result = await work(client);
      await client.query(rollbackOnly ? "rollback" : "commit");
      return result;
    } catch (error) { await client.query("rollback").catch(() => {}); throw error; }
    finally { client.release(); }
  }
  async function authenticatedIdentity(accessToken) {
    if (!auth || !issuer || typeof accessToken !== "string" || !accessToken) throw denied();
    const { data, error } = await auth.auth.getUser(accessToken);
    const identity = data?.user;
    if (error || !identity || !UUID.test(identity.id) || !identity.email || identity.is_anonymous ||
      (identity.banned_until && Date.parse(identity.banned_until) > Date.now())) throw denied();
    return identity;
  }
  return {
    withPublic: (work) => transaction(null, work),
    // Call only after verifying the server-to-server signature, never from browser claims.
    withTrustedAdmin: (work) => transaction(null, work, { trustedAdmin: true }),
    async syncMembershipIdentity(client, id) {
      if (!authAdmin || !UUID.test(id || "")) throw denied();
      // Read Supabase Auth only; never trust user_metadata.role or a submitted email.
      const { data, error } = await authAdmin.auth.admin.getUserById(id);
      const identity = data?.user;
      if (error || !identity?.email || identity.id !== id || identity.is_anonymous || !identity.email_confirmed_at ||
          (identity.banned_until && Date.parse(identity.banned_until) > Date.now())) throw denied();
      await client.query("select set_config('app.user_id',$1,true),set_config('app.auth_issuer',$2,true),set_config('app.email_confirmed','true',true)", [id, issuer]);
      await client.query("select app_private.ensure_identity()");
      await client.query("select set_config('app.user_id','',true),set_config('app.email_confirmed','false',true)");
    },
    async withUser(accessToken, work) {
      return transaction(await authenticatedIdentity(accessToken), work);
    },
    async withUserReadOnly(accessToken, work) {
      return transaction(await authenticatedIdentity(accessToken), work, {readOnly:true});
    },
    close: () => pool.end(),
  };
}

export async function readSiteContentState(client, { admin = false } = {}) {
  const { rows } = await client.query(`select * from public.${admin ? "site_content" : "site_content_public"} where slug=$1`, ["main"]);
  const row = rows[0];
  return { content: { navItems: row?.nav_items ?? [], quienes: row?.quienes ?? "", fotos: row?.fotos ?? [], events: row?.events ?? [], novedades: row?.novedades ?? [] }, settings: row?.settings ?? {}, updatedAt: row?.updated_at };
}

export async function writeSiteContentChanges(client, changes, expectedUpdatedAt) {
  const allowed = new Set(["nav_items","quienes","fotos","events","novedades","settings"]);
  const entries = Object.entries(changes);
  if (!entries.length || entries.some(([key]) => !allowed.has(key)) || typeof expectedUpdatedAt !== "string") throw new Error("Cambio o versión inválida.");
  const values = entries.map(([key, value]) => key === "quienes" ? value : JSON.stringify(value));
  const assignments = entries.map(([key], index) => `${key}=$${index + 1}${key === "quienes" ? "" : "::jsonb"}`);
  values.push("main", expectedUpdatedAt);
  const { rows } = await client.query(`update public.site_content set ${assignments.join(",")},updated_at=greatest(updated_at,clock_timestamp()) + interval '1 microsecond' where slug=$${values.length - 1} and updated_at=$${values.length}::timestamptz returning *`, values);
  if (!rows[0]) throw Object.assign(new Error("El contenido cambió o faltan permisos."), { status: 409 });
  return rows[0];
}
