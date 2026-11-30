import pg from "pg";

// Receives credentials only over an anonymous stdin pipe. Never print input,
// connection options, database/user names, exceptions or stack traces.
const result = { ok: false, connectionAttempts: 0, exportPerformed: false, persistentChanges: false };
let client;
function category(error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{2,60}$/.test(error.code) ? error.code : "CONNECTION_ERROR";
  if (["28P01","28000"].includes(code)) return { code, reason: "authentication_rejected" };
  if (code.includes("CERT") || code.includes("TLS") || code.includes("SSL") || code.includes("SELF_SIGNED")) return { code, reason: "tls_certificate_not_verified" };
  if (["ENOTFOUND","EAI_AGAIN"].includes(code)) return { code, reason: "dns_failed" };
  if (["ETIMEDOUT","ECONNREFUSED","ECONNRESET","ENETUNREACH","EHOSTUNREACH"].includes(code)) return { code, reason: "network_connection_failed" };
  return { code, reason: "connection_not_verified" };
}
try {
  const chunks = []; let inputSize = 0;
  for await (const chunk of process.stdin) {
    inputSize += chunk.length;
    if (inputSize > 128 * 1024) throw Object.assign(new Error(),{ code: "INVALID_INPUT" });
    chunks.push(chunk);
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  for (const chunk of chunks) chunk.fill(0);
  const uri = new URL(payload.uri);
  if (!["postgres:","postgresql:"].includes(uri.protocol) || !/^[a-z0-9-]+\.pooler\.supabase\.com$/i.test(uri.hostname) || Number(uri.port || 5432) !== 5432 || !uri.username || !uri.pathname.slice(1) || typeof payload.password !== "string" || !payload.password)
    throw Object.assign(new Error(),{ code: "INVALID_SESSION_POOLER" });
  const database = decodeURIComponent(uri.pathname.slice(1));
  const ssl = { rejectUnauthorized: true, servername: uri.hostname };
  if (payload.ca) {
    if (typeof payload.ca !== "string" || !payload.ca.includes("-----BEGIN CERTIFICATE-----") || payload.ca.includes("PRIVATE KEY")) throw Object.assign(new Error(),{ code: "INVALID_CA" });
    ssl.ca = payload.ca;
  }
  // Parse fields explicitly: URI sslmode/options can never weaken TLS or run SQL.
  client = new pg.Client({ host: uri.hostname, port: 5432, user: decodeURIComponent(uri.username), password: payload.password, database, ssl,
    connectionTimeoutMillis: 15000, query_timeout: 15000, application_name: "motoclub-readonly-connection-check" });
  payload.password = "";
  let socketError;
  client.on("error",(error) => { socketError = category(error); });
  result.connectionAttempts = 1;
  await client.connect();
  result.tlsVerified = client.connection.stream.encrypted === true && client.connection.stream.authorized === true;
  if (!result.tlsVerified) throw Object.assign(new Error(),{ code: "TLS_NOT_VERIFIED" });
  const replies = await client.query("set session characteristics as transaction read only; begin read only; select current_setting('transaction_read_only') = 'on' as transaction_read_only, current_setting('default_transaction_read_only') = 'on' as default_read_only, current_database() as database; rollback;");
  const reply = (Array.isArray(replies) ? replies : [replies]).find((item) => item.rows?.[0]?.transaction_read_only !== undefined)?.rows[0];
  if (!reply || reply.database !== database || !reply.transaction_read_only || !reply.default_read_only || socketError)
    throw Object.assign(new Error(),{ code: "READ_ONLY_NOT_CONFIRMED" });
  result.readOnly = true;
  result.ok = true;
  result.reason = "verified";
} catch (error) {
  Object.assign(result,category(error));
} finally {
  if (client) await client.end().catch(() => {});
}
process.stdout.write(JSON.stringify(result));
if (!result.ok) process.exitCode = 1;
