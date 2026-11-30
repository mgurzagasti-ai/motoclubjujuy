import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { createLocalStore } from "./postgres.mjs";
import { createDataHandler } from "../data-server/handler.mjs";
import { createQueryClient } from "../data-server/query-client.mjs";
import { DATA_PATH, signData } from "../data-server/protocol.mjs";

const report = { startedAt: new Date().toISOString(), sourceContacted: false, productionChanged: false, checks: [] };
const receipt = "C:\\MotoClubData\\Private\\data-backend-validation.json";
const tables = ["site_content","garage_categories","garage_members","garage_uploads","garage_listings","garage_submission_events","page_counters","event_registrations","media_videos"];
let owner, runtime, store, server, phase = "configuration";
const ok = (name) => report.checks.push(name);
function assertResult(result) { assert.equal(result.error, null); return result.data; }
async function snapshot() {
  await owner.query("begin read only; set local role mcj_owner; set local timezone='UTC'");
  try {
    const result = {};
    for (const table of tables) {
      result[table] = (await owner.query(`select count(*)::text as count,md5(coalesce(string_agg(h,'' order by h collate "C"),'')) as digest from (select md5(to_jsonb(t)::text) as h from public.${table} t) s`)).rows[0];
    }
    const policies = (await owner.query("select md5(string_agg(to_jsonb(p)::text,'' order by tablename,policyname)) as digest from pg_policies p where schemaname='public'")).rows[0].digest;
    const privateRows = (await owner.query("select (select md5(coalesce(string_agg(to_jsonb(a)::text,'' order by id),'')) from app_private.auth_subjects a) as subjects,(select md5(coalesce(string_agg(to_jsonb(r)::text,'' order by user_id,role),'')) from app_private.user_roles r) as roles")).rows[0];
    return { tables: result, policies, privateRows };
  } finally { await owner.query("rollback"); }
}
async function deniedStatement(sql, parameters) {
  await runtime.query("savepoint denied_check");
  let failed = false;
  try { await runtime.query(sql, parameters); } catch (error) { failed = error.code === "42501"; }
  await runtime.query("rollback to savepoint denied_check");
  assert.ok(failed, "Expected SQL permission denial");
}
try {
  // A successful validation cannot accidentally be repeated.
  try { const prior = JSON.parse(await readFile(receipt, "utf8")); if (prior.ok) throw Object.assign(new Error(), { code: "ALREADY_VALIDATED" }); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk);
  const config = JSON.parse(Buffer.concat(chunks).toString("utf8")); for (const chunk of chunks) chunk.fill(0);
  const connect = (user,password) => new pg.Client({ host: "127.0.0.1", port: 5432, database: "motoclubjujuy", user, password, connectionTimeoutMillis: 5000 });
  owner = connect("mcj_migration", config.migrationPassword);
  runtime = connect("mcj_runtime", config.runtimePassword);
  await owner.connect(); await runtime.connect();
  phase = "baseline";
  const before = await snapshot();
  assert.equal(Object.values(before.tables).reduce((sum,row) => sum + Number(row.count),0),13);
  assert.equal(before.tables.event_registrations.count,"0"); assert.equal(before.tables.media_videos.count,"0");
  await owner.query("begin read only; set local role mcj_owner");
  const subjects = (await owner.query("select s.id,s.issuer,s.email_confirmed,m.status from app_private.auth_subjects s left join public.garage_members m on m.user_id=s.id order by s.id")).rows;
  const oldFunction = (await owner.query("select pg_get_functiondef('app_private.request_is_admin()'::regprocedure) as definition")).rows[0].definition;
  await owner.query("rollback");
  assert.equal(subjects.length,3);
  phase = "local-schema-adapter";
  const rollbackPath = "C:\\MotoClubData\\Private\\002-api-context-rollback.sql";
  try { await writeFile(rollbackPath, `begin;\nset local role mcj_owner;\n${oldFunction}\ndelete from app_private.schema_versions where version='002-api-context';\ncommit;\n`, { flag: "wx" }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  await owner.query(await readFile(new URL("./002-api-context.sql", import.meta.url), "utf8"));
  report.localSchemaAdapter = "002-api-context";
  phase = "single-local-validation";
  store = createLocalStore({ password: config.runtimePassword, supabaseUrl: new URL(subjects[0].issuer).origin, rollbackOnly: true });
  const handler = createDataHandler({ secret: config.secret, store });
  server = createServer({ requestTimeout: 10000 }, (request,response) => handler(request,response,(res,status,body) => {
    res.writeHead(status,{"Content-Type":"application/json"}); res.end(JSON.stringify(body));
  }));
  await new Promise((resolve,reject) => { server.once("error",reject); server.listen(0,"127.0.0.1",resolve); });
  const url = `http://127.0.0.1:${server.address().port}${DATA_PATH}`;
  const transport = (actor) => async (plan) => {
    const body = Buffer.from(JSON.stringify({ actor,plan }));
    const response = await fetch(url,{ method: "POST", headers: signData(config.secret,body), body });
    return response.json();
  };
  const publicClient = createQueryClient(transport({type:"public"}));
  const adminClient = createQueryClient(transport({type:"admin"}));
  const publicRow = assertResult(await publicClient.from("site_content").select("*").eq("slug","main").single());
  const adminRow = assertResult(await adminClient.from("site_content").select("*").eq("slug","main").single());
  assert.ok(publicRow.updated_at && adminRow.updated_at);
  for (const key of ["events","fotos","novedades"]) assert.ok(publicRow[key].every((item) => item.published !== false));
  assert.equal(assertResult(await adminClient.from("garage_members").select("*")).length,3);
  assert.equal(assertResult(await publicClient.from("garage_members").select("*")).length,0);
  assert.equal(assertResult(await publicClient.from("media_videos").select("*")).length,0);
  ok("HTTP firmado: lectura publica filtrada y ADMIN completo");
  const slug = "check-" + randomBytes(6).toString("hex");
  const inserted = assertResult(await adminClient.from("garage_categories").insert({slug,label:"Validacion temporal",active:false}).select("slug,label,active").single());
  assert.equal(inserted.slug,slug);
  assert.equal(assertResult(await adminClient.from("garage_categories").select("slug").eq("slug",slug).maybeSingle()),null);
  assert.equal((await publicClient.from("garage_categories").insert({slug,label:"Denegado"}).select("slug").single()).error.code,"42501");
  assert.equal((await createQueryClient(transport({type:"member",token:""})).from("garage_members").select("*")).error != null,true);
  ok("Escritura ADMIN con rollback; escritura publica y sesion ausente denegadas");
  const body = Buffer.from(JSON.stringify({actor:{type:"public"},plan:{table:"garage_categories",operation:"select",columns:"slug",filters:[],orders:[],cardinality:"many"}}));
  const headers = signData(config.secret,body);
  assert.equal((await fetch(url,{method:"POST",headers,body})).status,200);
  assert.equal((await fetch(url,{method:"POST",headers,body})).status,401);
  assert.equal((await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body})).status,401);
  ok("Firma obligatoria y proteccion contra reenvios");
  await runtime.query("begin; set local timezone='UTC'");
  try {
    await runtime.query("select set_config('app.trusted_admin','false',true),set_config('app.user_id','',true),set_config('app.auth_issuer','',true)");
    assert.equal((await runtime.query("select current_user as role")).rows[0].role,"mcj_runtime");
    assert.equal((await runtime.query("select app_private.request_is_admin() as admin")).rows[0].admin,false);
    for (const subject of subjects) {
      // Actual imported identities, strictly SQL policy evaluation. No JWT or Auth session is fabricated.
      await runtime.query("select set_config('app.user_id',$1,true),set_config('app.auth_issuer',$2,true)",[subject.id,subject.issuer]);
      const members = (await runtime.query("select user_id from public.garage_members")).rows;
      assert.ok(members.every((row) => row.user_id === subject.id));
      assert.equal((await runtime.query("select app_private.request_is_admin() as admin")).rows[0].admin,false);
      await deniedStatement("insert into public.garage_categories(slug,label) values($1,'Denegado')",[slug]);
    }
    await deniedStatement("insert into app_private.user_roles(user_id,role) values($1,'admin')",[subjects[0].id]);
    await deniedStatement("set role mcj_owner");
    ok("RLS de los tres socios existentes; sin autoasignacion ADMIN ni acceso al propietario");
  } finally { await runtime.query("rollback"); }
  const after = await snapshot();
  assert.deepEqual(after,before);
  report.ok=true; report.businessRecords=13; report.businessTables=7;
  report.importedDataUnchanged=true; report.privateIdentitiesAndRolesUnchanged=true; report.policiesUnchanged=true;
  report.emptyTables=["event_registrations","media_videos"];
  report.realMemberSessionTestPending=true;
  report.fingerprint=createHash("sha256").update(JSON.stringify(after)).digest("hex");
} catch (error) {
  report.ok=false; report.error={phase,code:/^[A-Z0-9_]{2,80}$/.test(error?.code || "") ? error.code : error?.name === "AssertionError" ? "VALIDATION_ASSERTION" : "DATA_SETUP_FAILED"};
  await owner?.query("rollback").catch(()=>{}); await runtime?.query("rollback").catch(()=>{});
  process.exitCode=1;
} finally {
  if(server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  await Promise.allSettled([store?.close(),owner?.end(),runtime?.end()]);
  report.finishedAt=new Date().toISOString();
  await writeFile(receipt,JSON.stringify(report,null,2)).catch(()=>{});
  console.log(JSON.stringify(report));
}
