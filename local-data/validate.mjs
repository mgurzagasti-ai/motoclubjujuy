import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { createLocalStore, readSiteContentState, writeSiteContentChanges } from "./postgres.mjs";

const tables = ["site_content","garage_categories","garage_members","garage_uploads","garage_listings","garage_submission_events","event_registrations","page_counters","media_videos"];
const resume = process.argv.includes("--resume");
const report = resume ? JSON.parse((await readFile(".postgres-local-validation.json","utf8")).replace(/^\uFEFF/,"")) : { validatedAt: new Date().toISOString(), host: "127.0.0.1", port: 5432, database: "motoclubjujuy", productionContacted: false, checks: [] };
if (resume) {
  if (report.ok || !report.syntheticDataRemoved || !Object.values(report.finalCounts ?? {}).every((value) => value === "0")) throw new Error("No corresponde continuar una validación correcta o sin limpieza confirmada.");
  report.corrections = [...(report.corrections ?? []),report.error];
  report.continuedAt = new Date().toISOString();
  delete report.error;
}
const connection = (user, password) => new pg.Client({ host: "127.0.0.1", port: 5432, database: "motoclubjujuy", user, password, connectionTimeoutMillis: 5000 });
const bootstrap = connection("mcj_bootstrap", process.env.MCJ_PG_BOOTSTRAP_PASSWORD);
const migration = connection("mcj_migration", process.env.MCJ_PG_MIGRATION_PASSWORD);
const ids = Object.fromEntries(["admin","member","other","upload","approved","draft","videoPublic","videoHidden","newListing"].map((key, index) => [key, `00000000-0000-4000-8000-${String(index + 1).padStart(12,"0")}`]));
const issuer = "https://schema-validation.invalid/auth/v1";
const photoUrl = "https://res.cloudinary.com/schema-validation/image/upload/original.jpg";
const timestamp = "2001-01-01T00:00:00.123456Z";
const rollbackMarker = new Error("validation rollback");
const store = createLocalStore({ password: process.env.MCJ_PG_RUNTIME_PASSWORD, supabaseUrl: "https://schema-validation.invalid", authClient: { auth: { async getUser(token) {
  return ids[token] ? { data: { user: { id: ids[token], email: `${token}@example.invalid`, email_confirmed_at: timestamp, is_anonymous: false, user_metadata: { role: "admin" } } }, error: null } : { data: { user: null }, error: new Error("invalid validation token") };
} } } });
let seeded = false;
async function check(name, work) {
  if (report.checks.some((item) => item.name === name && item.ok)) return;
  await work(); report.checks.push({ name, ok: true }); console.log(`OK ${name}`);
}
async function ownerTransaction(work, { rollback = false } = {}) {
  await migration.query("begin");
  try {
    await migration.query("set local role mcj_owner");
    await migration.query("select set_config('app.import_mode','true',true)");
    const result = await work(migration);
    await migration.query(rollback ? "rollback" : "commit"); return result;
  } catch (error) { await migration.query("rollback"); throw error; }
}
async function rollbackAs(actor, work) {
  try {
    const callback = async (client) => { await work(client); throw rollbackMarker; };
    if (actor) await store.withUser(actor, callback); else await store.withPublic(callback);
  } catch (error) { if (error !== rollbackMarker) throw error; }
}
async function counts() {
  return ownerTransaction(async (client) => {
    const { rows } = await client.query(tables.map((name) => `select '${name}' as name,count(*)::text as count from public.${name}`).join(" union all "));
    return Object.fromEntries(rows.map((row) => [row.name, row.count]));
  });
}
async function seed() {
  await ownerTransaction(async (client) => {
    for (const id of [ids.admin,ids.member,ids.other]) await client.query("insert into app_private.auth_subjects(id,issuer,email_confirmed,verified_at) values($1,$2,true,$3)", [id,issuer,timestamp]);
    await client.query("insert into app_private.user_roles(user_id,role) values($1,'admin')", [ids.admin]);
    await client.query("insert into public.garage_categories(slug,label,created_at) values('validation','Validación local',$1)", [timestamp]);
    await client.query("insert into public.garage_members(user_id,status,requested_at,reviewed_at) values($1,'approved',$3,$3),($2,'pending',$3,null)", [ids.member,ids.other,timestamp]);
    await client.query("insert into public.garage_uploads(id,owner_id,url,provider,storage_key,created_at) values($1,$2,$3,'cloudinary','validation/original',$4)", [ids.upload,ids.member,photoUrl,timestamp]);
    for (const [id,status] of [[ids.approved,"approved"],[ids.draft,"pending"]]) await client.query("insert into public.garage_listings(id,owner_id,title,description,category_slug,price,whatsapp,images,status,created_at,updated_at,submitted_at) values($1,$2,'Validación local','Descripción de ensayo local','validation',123.45,'3881234567',$3::jsonb,$4,$5,$5,$5)", [id,ids.member,JSON.stringify([photoUrl]),status,timestamp]);
    await client.query("insert into public.site_content(slug,nav_items,quienes,fotos,events,novedades,settings,updated_at) values('main',$1::jsonb,'Contenido de ensayo',$2::jsonb,$3::jsonb,$4::jsonb,$5::jsonb,$6)", [JSON.stringify([{ id: "nav-public", visible: true },{ id: "nav-hidden", visible: false }]),JSON.stringify([{ url: photoUrl, publicId: "validation/original", published: true },{ url: "https://example.invalid/hidden.jpg", published: false }]),JSON.stringify([{ id: "event-preserved", published: true },{ id: "event-hidden", published: false }]),JSON.stringify([{ id: "news-preserved", published: true },{ id: "news-hidden", published: false }]),JSON.stringify({ featuredEventId: "event-preserved" }),timestamp]);
    await client.query("insert into public.page_counters(slug,total_visits) values('home',9007199254740993)");
    for (const [id,published] of [[ids.videoPublic,true],[ids.videoHidden,false]]) await client.query("insert into public.media_videos(id,title,storage_key,video_url,content_type,size_bytes,sha256,status,published) values($1,'Video de ensayo',$2,$3,'video/mp4',100,$4,'ready',$5)", [id,`local/${id}`,`https://example.invalid/videos/${id}.mp4`,"0".repeat(64),published]);
  });
  seeded = true;
}
async function cleanup() {
  if (!seeded) return;
  await ownerTransaction(async (client) => {
    await client.query("delete from public.media_videos where id = any($1::uuid[])", [[ids.videoPublic,ids.videoHidden]]);
    await client.query("delete from public.garage_listings where id = any($1::uuid[])", [[ids.approved,ids.draft,ids.newListing]]);
    await client.query("delete from public.garage_submission_events where owner_id = any($1::uuid[])", [[ids.member,ids.other,ids.admin]]);
    await client.query("delete from public.garage_uploads where owner_id = any($1::uuid[])", [[ids.member,ids.other,ids.admin]]);
    await client.query("delete from public.garage_members where user_id = any($1::uuid[])", [[ids.member,ids.other,ids.admin]]);
    await client.query("delete from public.garage_categories where slug='validation'");
    await client.query("delete from public.site_content where slug='main'");
    await client.query("delete from public.page_counters where slug='home'");
    await client.query("delete from app_private.user_roles where user_id = any($1::uuid[])", [[ids.member,ids.other,ids.admin]]);
    await client.query("delete from app_private.auth_subjects where id = any($1::uuid[])", [[ids.member,ids.other,ids.admin]]);
    await client.query("select setval(pg_get_serial_sequence('public.event_registrations','id'),1,false)");
  });
}

try {
  await bootstrap.connect(); await migration.connect();
  await check("conexiones-SCRAM-y-configuracion", async () => {
    const { rows: [settings] } = await bootstrap.query("select current_setting('server_version') as version,current_setting('listen_addresses') as listen,current_setting('port') as port,current_setting('data_directory') as data,current_setting('password_encryption') as encryption,host(inet_server_addr()) as address");
    assert.match(settings.version,/^18\./); assert.equal(settings.listen,"127.0.0.1"); assert.equal(settings.port,"5432"); assert.equal(settings.address,"127.0.0.1"); assert.equal(settings.encryption,"scram-sha-256");
    assert.equal(settings.data.replaceAll("\\","/").toLowerCase(),"c:/motoclubdata/postgresql"); report.version = settings.version;
    const { rows: rules } = await bootstrap.query("select auth_method,error from pg_hba_file_rules");
    assert.ok(rules.length >= 5); assert.ok(rules.every((row) => !row.error && ["scram-sha-256","reject"].includes(row.auth_method)));
    const invalid = connection("mcj_runtime","invalid-local-validation-password");
    try { await assert.rejects(invalid.connect(), { code: "28P01" }); } finally { await invalid.end().catch(() => {}); }
    assert.equal(await store.withPublic(async (client) => (await client.query("select current_user as name")).rows[0].name),"mcj_runtime");
  });
  await check("nueve-tablas-vacias-relaciones-y-roles-minimos", async () => {
    report.initialCounts = await counts(); assert.ok(Object.values(report.initialCounts).every((value) => value === "0"));
    const { rows } = await bootstrap.query("select c.relname,c.relrowsecurity,c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'");
    assert.deepEqual(rows.map((row) => row.relname).sort(),[...tables].sort()); assert.ok(rows.every((row) => row.relrowsecurity && row.relforcerowsecurity));
    const { rows: roles } = await bootstrap.query("select rolname,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls from pg_roles where rolname in ('mcj_runtime','mcj_migration')");
    assert.equal(roles.length,2); assert.ok(roles.every((row) => !row.rolsuper && !row.rolcreatedb && !row.rolcreaterole && !row.rolreplication && !row.rolbypassrls));
    assert.equal((await bootstrap.query("select count(*)::int as total from pg_auth_members a join pg_roles r on r.oid=a.member where r.rolname='mcj_runtime'")).rows[0].total,0);
    const grant = (await bootstrap.query("select a.inherit_option,a.set_option,a.admin_option from pg_auth_members a join pg_roles r on r.oid=a.member join pg_roles o on o.oid=a.roleid where r.rolname='mcj_migration' and o.rolname='mcj_owner'")).rows[0];
    assert.ok(grant && !grant.inherit_option && grant.set_option && !grant.admin_option);
    const foreignKeys = (await bootstrap.query("select count(*)::int as total from pg_constraint where contype='f' and confrelid='app_private.auth_subjects'::regclass")).rows[0].total;
    assert.equal(foreignKeys,5);
    assert.equal((await bootstrap.query("select count(*)::int as total from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='auth'")).rows[0].total,0);
  });
  await seed();
  await check("lectura-publica-filtra-borradores-y-preserva-JSON-UUID-fechas", async () => {
    await store.withPublic(async (client) => {
      const state = await readSiteContentState(client);
      assert.deepEqual(state.content.events.map((item) => item.id),["event-preserved"]);
      assert.equal(state.content.fotos[0].url,photoUrl); assert.equal(state.content.fotos[0].publicId,"validation/original");
      assert.equal(state.content.navItems.length,1); assert.equal(state.content.novedades.length,1); assert.match(state.updatedAt,/123456/);
      assert.equal((await client.query("select * from public.site_content")).rowCount,0);
      assert.deepEqual((await client.query("select id from public.garage_listings order by id")).rows.map((row) => row.id),[ids.approved]);
      assert.deepEqual((await client.query("select id from public.media_videos order by id")).rows.map((row) => row.id),[ids.videoPublic]);
      assert.equal((await client.query("select total_visits from public.page_counters")).rows[0].total_visits,"9007199254740993");
    });
  });
  await check("propiedad-membresia-y-limites-del-contexto", async () => {
    await rollbackAs("member",async (client) => {
      assert.equal((await client.query("select id from public.garage_listings")).rowCount,2);
      assert.equal((await client.query("select price from public.garage_listings where id=$1",[ids.approved])).rows[0].price,"123.45");
      const result = await client.query("insert into public.garage_listings(id,owner_id,title,description,category_slug,whatsapp,images,status) values($1,$2,'Nuevo anuncio','Descripción suficientemente larga','validation','3881234567',$3::jsonb,'approved') returning status",[ids.newListing,ids.member,JSON.stringify([photoUrl])]);
      assert.equal(result.rows[0].status,"pending"); assert.equal((await client.query("select * from public.garage_submission_events")).rowCount,1);
      assert.equal((await client.query("update public.media_videos set published=true where id=$1",[ids.videoHidden])).rowCount,0);
    });
    await assert.rejects(store.withUser("other",(client) => client.query("insert into public.garage_listings(owner_id,title,description,category_slug,whatsapp,images) values($1,'Anuncio ajeno','Descripción suficientemente larga','validation','3881234567',$2::jsonb)",[ids.member,JSON.stringify([photoUrl])])),{ code: "42501" });
    await store.withUser("other",async (client) => {
      assert.equal((await client.query("select app_private.request_is_admin() as admin")).rows[0].admin,false);
      assert.equal((await client.query("update public.garage_members set status='approved' where user_id=$1",[ids.other])).rowCount,0);
    });
  });
  await check("ADMIN-local-RLS-versiones-y-prohibicion-de-autoasignar-roles", async () => {
    await rollbackAs("admin",async (client) => {
      assert.equal((await client.query("select app_private.request_is_admin() as admin")).rows[0].admin,true);
      const state = await readSiteContentState(client,{ admin: true }); assert.equal(state.content.events.length,2);
      await writeSiteContentChanges(client,{ quienes: "Cambio de ensayo" },state.updatedAt);
      await assert.rejects(writeSiteContentChanges(client,{ quienes: "Conflicto" },state.updatedAt),{ status: 409 });
      assert.equal((await client.query("update public.media_videos set published=true where id=$1 returning id",[ids.videoHidden])).rowCount,1);
    });
    await assert.rejects(store.withUser("admin",(client) => client.query("insert into app_private.user_roles(user_id,role) values($1,'admin')",[ids.other])),{ code: "42501" });
    await assert.rejects(store.withPublic((client) => client.query("set role mcj_owner")),{ code: "42501" });
    await assert.rejects(store.withPublic((client) => client.query("create table public.invalid_runtime_ddl(id int)")),{ code: "42501" });
    await assert.rejects(store.withUser("invalid",async () => {}),{ status: 401 });
    await store.withPublic(async (client) => assert.equal((await client.query("select app_private.request_user_id() as id")).rows[0].id,null));
  });
  await check("inscripciones-contador-y-FK-en-transacciones-revertidas", async () => {
    await rollbackAs(null,async (client) => {
      await client.query("insert into public.event_registrations(event_id,full_name) values('event-preserved','Ensayo sintético')");
      assert.equal((await client.query("select * from public.event_registrations")).rowCount,0);
      assert.equal((await client.query("select public.increment_page_visits('home') as count")).rows[0].count,"9007199254740994");
    });
    await assert.rejects(ownerTransaction((client) => client.query("insert into public.garage_listings(owner_id,title,description,category_slug,whatsapp,images) values($1,'FK de ensayo','Descripción suficientemente larga','missing-category','3881234567',$2::jsonb)",[ids.member,JSON.stringify([photoUrl])]),{ rollback: true }),{ code: "23503" });
  });
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = { code: error.code ?? "validation", message: error.message };
  console.error(`VALIDACION FALLIDA: ${error.code ?? "validation"}: ${error.message}`);
  process.exitCode = 1;
} finally {
  try {
    await cleanup();
    report.finalCounts = await counts();
    assert.ok(Object.values(report.finalCounts).every((value) => value === "0"));
    const privateCounts = await ownerTransaction(async (client) => (await client.query("select (select count(*)::int from app_private.auth_subjects) as subjects,(select count(*)::int from app_private.user_roles) as roles")).rows[0]);
    assert.equal(privateCounts.subjects,0); assert.equal(privateCounts.roles,0);
    report.syntheticDataRemoved = true;
  } catch (error) { report.ok = false; report.cleanupError = error.message; process.exitCode = 1; console.error("No se pudo confirmar la limpieza de datos sintéticos."); }
  await Promise.allSettled([bootstrap.end(),migration.end(),store.close()]);
  await writeFile(".postgres-local-validation.json",JSON.stringify(report,null,2));
}
if (report.ok) console.log("Validación única correcta: conexiones, nueve tablas, RLS, permisos, UUID/JSONB/fechas y limpieza. Las nueve tablas quedaron vacías; Supabase y producción no fueron contactados.");
