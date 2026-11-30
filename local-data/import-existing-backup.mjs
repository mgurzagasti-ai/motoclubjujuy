import pg from "pg";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";

const root=String.raw`C:\MotoClubData`;
const directory=join(root,"Backups","supabase-2026-11-27T14-44-06-390Z-b3ffdad3");
const order=["garage_categories","garage_members","garage_uploads","garage_submission_events","garage_listings","site_content","page_counters"];
const empty=["event_registrations","media_videos"];
const all=[...order,...empty];
const expectedCounts={site_content:"1",garage_categories:"5",garage_members:"3",garage_uploads:"1",garage_listings:"1",garage_submission_events:"1",page_counters:"1"};
const quote=(name)=>`"${name.replaceAll('"','""')}"`;
const fail=(code)=>Object.assign(new Error(),{code});
const report={runId:randomUUID(),startedAt:new Date().toISOString(),backupDirectory:directory,sourceContacted:false,reexported:false,committed:false,migratedRecords:"0",singleTransaction:true};
let client,inTransaction=false,phase="backup-integrity";
async function sha256(path) {const hash=createHash("sha256");for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest("hex");}
async function extractData() {
  return new Promise((resolve,reject)=>{
    const child=spawn(join(root,"Tools","PostgreSQL18","pgsql","bin","pg_restore.exe"),["--data-only","--no-owner","--no-privileges","--file=-",join(directory,"business.dump")],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
    const chunks=[];let size=0,exceeded=false;
    child.stdout.on("data",(chunk)=>{size+=chunk.length;if(size>128*1024*1024){exceeded=true;child.kill();}else chunks.push(chunk);});
    child.stderr.on("data",()=>{});
    child.on("error",()=>reject(fail("PG_RESTORE_UNAVAILABLE")));
    child.on("close",(code)=>code===0&&!exceeded?resolve(Buffer.concat(chunks).toString("utf8")):reject(fail(exceeded?"BACKUP_DATA_TOO_LARGE":"PG_RESTORE_FAILED")));
  });
}
function copyValue(value) {
  if(value==="\\N")return null;
  const input=Buffer.from(value,"utf8"),output=[];
  for(let i=0;i<input.length;i++) {
    if(input[i]!==92){output.push(input[i]);continue;}
    if(++i>=input.length)throw fail("INVALID_COPY_ESCAPE");
    let byte=input[i];
    if(byte>=48&&byte<=55) {
      let octal=byte-48;
      for(let n=1;n<3&&i+1<input.length&&input[i+1]>=48&&input[i+1]<=55;n++)octal=octal*8+input[++i]-48;
      output.push(octal&255);continue;
    }
    if(byte===120&&i+1<input.length&&/[0-9a-f]/i.test(String.fromCharCode(input[i+1]))) {
      let hex="";for(let n=0;n<2&&i+1<input.length&&/[0-9a-f]/i.test(String.fromCharCode(input[i+1]));n++)hex+=String.fromCharCode(input[++i]);
      output.push(Number.parseInt(hex,16));continue;
    }
    const escapes={98:8,102:12,110:10,114:13,116:9,118:11};
    output.push(escapes[byte]??byte);
  }
  return Buffer.from(output).toString("utf8");
}
function copyBlocks(text,metadata) {
  const blocks=new Map(),lines=text.split(/\r?\n/);
  for(let i=0;i<lines.length;i++) {
    const match=/^COPY public\.(?:"([a-z_]+)"|([a-z_]+)) \((.+)\) FROM stdin;$/.exec(lines[i]);
    if(!match)continue;
    const name=match[1]||match[2];if(!order.includes(name)||blocks.has(name))throw fail("UNEXPECTED_ARCHIVE_TABLE");
    const columns=match[3].split(",").map((value)=>value.trim().replace(/^"|"$/g,"").replaceAll('""','"'));
    const source=metadata.tables[name].columns;
    if(columns.length!==source.length||new Set(columns).size!==columns.length||columns.some((name)=>!source.some((column)=>column.name===name)))throw fail("ARCHIVE_COLUMNS_MISMATCH");
    const rows=[];let terminated=false;
    while(++i<lines.length) {
      if(lines[i]==="\\."){terminated=true;break;}
      const fields=lines[i].split("\t");if(fields.length!==columns.length)throw fail("INVALID_COPY_ROW");
      rows.push(fields.map(copyValue));
    }
    if(!terminated||BigInt(rows.length)!==BigInt(expectedCounts[name]))throw fail("ARCHIVE_ROW_COUNT_MISMATCH");
    blocks.set(name,{columns,rows});
  }
  if(blocks.size!==order.length)throw fail("ARCHIVE_TABLE_DATA_MISSING");
  return blocks;
}
const digestSql=(name)=>`select count(*)::text as count,md5(coalesce(string_agg(row_hash,'' order by row_hash collate "C"),'')) as digest from (select md5(to_jsonb(t)::text) as row_hash from public.${quote(name)} t) s`;
const permissionsSql=`select md5(coalesce(string_agg(value,E'\\n' order by value collate "C"),'')) as digest from (
  select jsonb_build_object('table',c.relname,'owner',c.relowner::text,'rls',c.relrowsecurity,'force',c.relforcerowsecurity,'acl',c.relacl::text)::text as value from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=any($1::text[])
  union all select to_jsonb(p)::text from pg_policies p where p.schemaname='public' and p.tablename=any($1::text[])
  union all select to_jsonb(g)::text from information_schema.role_table_grants g where g.table_schema='public' and g.table_name=any($1::text[])
  union all select ('user-role:'||to_jsonb(r)::text) from app_private.user_roles r
) permissions`;
const referenceSql=`select id,$2::text as issuer,(email_confirmed_at is not null) as email_confirmed,$3::timestamptz as verified_at,
  case when deleted_at is not null then deleted_at when banned_until>$3::timestamptz then $3::timestamptz else null end as disabled_at
  from jsonb_to_recordset($1::jsonb) r(id uuid,email_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz)`;

try {
  const resolved=await realpath(directory);if(resolved.toLowerCase()!==directory.toLowerCase())throw fail("BACKUP_PATH_MISMATCH");
  const manifestBytes=await readFile(join(directory,"manifest.json"));
  const expectedHash=(await readFile(join(directory,"manifest.sha256"),"utf8")).trim().split(/\s+/)[0];
  if(createHash("sha256").update(manifestBytes).digest("hex")!==expectedHash)throw fail("MANIFEST_HASH_MISMATCH");
  const manifest=JSON.parse(manifestBytes.toString("utf8"));
  if(manifest.format!=="motoclub-business-backup-v1"||Object.keys(manifest.tables).length!==7||order.some((name)=>manifest.tables[name]?.count!==expectedCounts[name]))throw fail("WRONG_BACKUP_DATASET");
  const allowedFiles=new Set(["business.dump","schema-and-integrity.json","auth-references.ndjson","source-ca.crt","archive-toc.txt"]);
  if(manifest.files.length!==allowedFiles.size||new Set(manifest.files.map((file)=>file.name)).size!==allowedFiles.size)throw fail("BACKUP_MANIFEST_FILES_INVALID");
  for(const file of manifest.files)if(!allowedFiles.has(file.name)||await sha256(join(directory,file.name))!==file.sha256)throw fail("BACKUP_FILE_HASH_MISMATCH");
  report.backupIntegrity=true;
  const metadata=JSON.parse(await readFile(join(directory,"schema-and-integrity.json"),"utf8"));
  const rawReferences=(await readFile(join(directory,"auth-references.ndjson"),"utf8")).trim().split(/\r?\n/).filter(Boolean);
  const references=rawReferences.map((line)=>JSON.parse(line));
  if(references.length!==manifest.identityReferences||new Set(references.map((row)=>row.id)).size!==references.length||references.some((row)=>!Object.keys(row).every((key)=>["id","email_confirmed_at","banned_until","deleted_at"].includes(key))))throw fail("AUTH_REFERENCE_BACKUP_INVALID");
  const referenceJson="["+rawReferences.join(",")+"]";
  const blocks=copyBlocks(await extractData(),metadata);
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const credentials=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  if(credentials.user!=="mcj_migration"||!credentials.password||!/^https:\/\/[a-z0-9-]+\.supabase\.co\/auth\/v1$/.test(credentials.issuer))throw fail("LOCAL_CREDENTIAL_OR_ISSUER_INVALID");
  const referenceParameters=[referenceJson,credentials.issuer,manifest.snapshotAt];
  client=new pg.Client({host:"127.0.0.1",port:5432,database:"motoclubjujuy",user:"mcj_migration",password:credentials.password,ssl:false,connectionTimeoutMillis:5000,query_timeout:30000,application_name:"motoclub-atomic-existing-backup-import"});
  credentials.password="";client.on("error",()=>{});
  await client.connect();phase="preflight";
  await client.query("begin isolation level serializable");inTransaction=true;
  await client.query("set local role mcj_owner; set local timezone='UTC'; set local datestyle='ISO, YMD'; set local lock_timeout='10s'; select set_config('app.import_mode','true',true);");
  await client.query(`lock table ${all.map((name)=>`public.${quote(name)}`).join(",")},app_private.auth_subjects,app_private.user_roles in access exclusive mode`);
  const initial=(await client.query(all.map((name)=>`select '${name}' as name,count(*)::text as count from public.${quote(name)}`).join(" union all "))).rows;
  if(initial.length!==9||initial.some((row)=>row.count!=="0"))throw fail("LOCAL_BUSINESS_TABLES_NOT_EMPTY");
  for(const name of order) {
    const local=(await client.query("select a.attname as name,format_type(a.atttypid,a.atttypmod) as type,a.attnotnull as not_null,a.attidentity as identity,a.attgenerated as generated from pg_attribute a where a.attrelid=to_regclass($1) and a.attnum>0 and not a.attisdropped",[`public.${name}`])).rows;
    const source=metadata.tables[name].columns;
    if(local.length!==source.length||source.some((column)=>!local.some((candidate)=>candidate.name===column.name&&["type","not_null","identity","generated"].every((key)=>candidate[key]===column[key]))))throw fail("LOCAL_SCHEMA_CHANGED");
  }
  const permissionsBefore=(await client.query(permissionsSql,[all])).rows[0].digest;
  const incompatible=(await client.query(`with expected as (${referenceSql}) select count(*)::text as count from expected e join app_private.auth_subjects s on s.id=e.id where (s.issuer,s.email_confirmed,s.disabled_at) is distinct from (e.issuer,e.email_confirmed,e.disabled_at)`,referenceParameters)).rows[0].count;
  if(incompatible!=="0")throw fail("EXISTING_IDENTITY_STATE_CONFLICT");
  phase="import";
  const inserted=await client.query(`insert into app_private.auth_subjects(id,issuer,email_confirmed,verified_at,disabled_at) ${referenceSql} on conflict(id) do nothing`,referenceParameters);
  report.identityReferencesInserted=inserted.rowCount;
  for(const name of order) {
    const block=blocks.get(name);
    const placeholders=block.columns.map((_,i)=>`$${i+1}`).join(",");
    const overriding=metadata.tables[name].columns.some((column)=>column.identity==="a")?" overriding system value":"";
    const sql=`insert into public.${quote(name)} (${block.columns.map(quote).join(",")})${overriding} values (${placeholders})`;
    for(const row of block.rows)await client.query(sql,row);
  }
  phase="verification";
  await client.query("set constraints all immediate");
  report.tables={};let total=0n;
  for(const name of order) {
    const actual=(await client.query(digestSql(name))).rows[0],expected=manifest.tables[name];
    if(actual.count!==expected.count||actual.digest!==expected.digest)throw fail("RECORD_INTEGRITY_MISMATCH");
    report.tables[name]={count:actual.count,integrity:true};total+=BigInt(actual.count);
  }
  for(const name of empty) {
    if((await client.query(`select count(*)::text as count from public.${quote(name)}`)).rows[0].count!=="0")throw fail("EXCLUDED_TABLE_NOT_EMPTY");
  }
  if(total!==13n)throw fail("TOTAL_RECORD_COUNT_MISMATCH");
  const badPhotos=(await client.query("select exists(select 1 from public.garage_listings l cross join lateral jsonb_array_elements_text(l.images) image(url) where not exists(select 1 from public.garage_uploads u where u.owner_id=l.owner_id and u.url=image.url and u.provider<>'pending')) as invalid")).rows[0].invalid;
  if(badPhotos)throw fail("GARAGE_IMAGE_OWNERSHIP_MISMATCH");
  if((await client.query(permissionsSql,[all])).rows[0].digest!==permissionsBefore)throw fail("PERMISSIONS_CHANGED");
  const verifiedReferences=(await client.query(`with expected as (${referenceSql}) select count(*)::text as count from expected e join app_private.auth_subjects s on s.id=e.id and (s.issuer,s.email_confirmed,s.disabled_at) is not distinct from (e.issuer,e.email_confirmed,e.disabled_at)`,referenceParameters)).rows[0].count;
  if(BigInt(verifiedReferences)!==BigInt(references.length))throw fail("AUTH_REFERENCE_INTEGRITY_MISMATCH");
  report.verifiedRecords=total.toString();report.permissionsUnchanged=true;report.relationshipsVerified=true;report.emptyTables=empty;
  phase="commit";await client.query("commit");inTransaction=false;
  report.committed=true;report.migratedRecords=total.toString();report.ok=true;
} catch(error) {
  report.ok=false;report.error={phase,code:/^[A-Z0-9_]{2,80}$/.test(error?.code??"")?error.code:"IMPORT_FAILED"};
  if(inTransaction) {
    try {await client.query("rollback");report.rollbackCompleted=phase!=="commit";report.commitStatusUnknown=phase==="commit";}
    catch {report.rollbackCompleted=false;report.commitStatusUnknown=phase==="commit";}
  } else report.rollbackCompleted=!report.committed;
  process.exitCode=1;
} finally {
  if(client)await client.end().catch(()=>{});
  report.finishedAt=new Date().toISOString();
  const receipt=join(root,"Private","postgres-import-existing-result.json");
  try {await writeFile(receipt,JSON.stringify(report,null,2));await writeFile(join(directory,`import-receipt-${report.runId}.json`),JSON.stringify(report,null,2));}
  catch {report.receiptWriteFailed=true;}
}
console.log(JSON.stringify(report));
