import https from "node:https";
import tls from "node:tls";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = String.raw`C:\MotoClubData\Caddy`;
const domain = "media.motoclubjujuy.com.ar";
const target = "201.252.169.134";
const result = { startedAt: new Date().toISOString(), functionalRun: 1, networkStarted: false, databaseWrites: false, ok: false };
const failure = (code) => Object.assign(new Error(), { code });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function localHttpsHealth() {
  return new Promise((resolve,reject) => {
    // SNI and hostname validation use the public name. Connecting locally avoids
    // requiring NAT hairpin support; the independent remote probes verify WAN access.
    const request = https.get({ hostname: "127.0.0.1", port: 443, path: "/health", servername: domain,
      headers: { Host: domain }, rejectUnauthorized: true, minVersion: "TLSv1.2", agent: false,
      checkServerIdentity: (_host,cert) => tls.checkServerIdentity(domain,cert), timeout: 15000,
    }, (response) => {
      const certificate = response.socket.getPeerCertificate();
      const authorized = response.socket.authorized;
      const protocol = response.socket.getProtocol();
      const chunks = []; let bytes = 0;
      response.on("data", (chunk) => { bytes += chunk.length; if (bytes > 4096) response.destroy(failure("HEALTH_RESPONSE_INVALID")); else chunks.push(chunk); });
      response.on("error", reject);
      response.on("end", () => {
        let health; try { health = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { reject(failure("HEALTH_RESPONSE_INVALID")); return; }
        if (response.statusCode !== 200 || health.ok !== true || !authorized) { reject(failure("HTTPS_API_HEALTH_FAILED")); return; }
        resolve({ tls: { valid: true, protocol, hostname: domain, subject: certificate.subject?.CN,
          issuer: certificate.issuer?.O || certificate.issuer?.CN, validFrom: certificate.valid_from,
          validTo: certificate.valid_to, fingerprint256: certificate.fingerprint256 }, api: { status: response.statusCode, ok: true } });
      });
    });
    request.on("timeout", () => request.destroy(failure("HTTPS_LOCAL_TIMEOUT")));
    request.on("error", reject);
  });
}
async function json(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw failure("EXTERNAL_PROBE_UNAVAILABLE");
  return response.json();
}
async function externalHttp(scheme) {
  // Exactly one measurement per external port. Polling retrieves that same result.
  const start = await json(`https://check-host.net/check-http?host=${encodeURIComponent(`${scheme}://${domain}/health`)}&max_nodes=1`);
  if (start.ok !== 1 || !/^[a-z0-9]+$/i.test(start.request_id || "")) throw failure("EXTERNAL_PROBE_UNAVAILABLE");
  let measured;
  for (let attempt = 0; attempt < 15; attempt++) {
    await delay(2000);
    const status = await json(`https://check-host.net/check-result/${start.request_id}`);
    for (const [node,rows] of Object.entries(status)) {
      const row = Array.isArray(rows) ? rows.find((entry) => Array.isArray(entry) && entry.length >= 4) : null;
      if (row) { measured = { node, httpStatus: Number(row[3]), address: row[4] ?? null, report: start.permanent_link }; break; }
      if (Array.isArray(rows) && rows.some((entry) => entry?.error)) throw failure("EXTERNAL_CONNECTION_FAILED");
    }
    if (measured) break;
  }
  if (!measured) throw failure("EXTERNAL_RESULT_UNCONFIRMED");
  if (measured.address && measured.address !== target) throw failure("EXTERNAL_TARGET_MISMATCH");
  const expected = scheme === "https" ? [200] : [301,302,307,308];
  if (!expected.includes(measured.httpStatus)) throw failure(scheme === "https" ? "EXTERNAL_HTTPS_FAILED" : "EXTERNAL_HTTP_REDIRECT_FAILED");
  return measured;
}
try {
  // Refuse an automatic second functional run against the same activation.
  const activation = JSON.parse(await readFile(join(root,"https-activation-pending.json"), "utf8"));
  result.runId = activation.runId;
  const marker = join(root,`functional-${activation.runId}.json`);
  await writeFile(marker, JSON.stringify({ startedAt: result.startedAt }), { flag: "wx" });
  result.networkStarted = true;
  const local = await localHttpsHealth();
  result.tls = local.tls; result.multimediaApi = local.api;
  const external = await Promise.allSettled([externalHttp("http"), externalHttp("https")]);
  result.external = {};
  for (let i=0;i<external.length;i++) {
    const name = i === 0 ? "http80" : "https443", check = external[i];
    if(check.status === "fulfilled") result.external[name] = { ok: true, ...check.value };
    else result.external[name] = { ok: false, code: /^[A-Z0-9_]{2,80}$/.test(check.reason?.code || "") ? check.reason.code : "EXTERNAL_PROBE_UNAVAILABLE" };
  }
  if(Object.values(result.external).some((check) => !check.ok)) throw failure("EXTERNAL_VERIFICATION_FAILED");
  result.ok = true;
} catch(error) {
  result.error = { code: /^[A-Z0-9_]{2,80}$/.test(error?.code || "") ? error.code : "HTTPS_VERIFICATION_FAILED" };
  process.exitCode = 1;
} finally {
  result.finishedAt = new Date().toISOString();
  await writeFile(join(root,"https-functional-result.json"), JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}
