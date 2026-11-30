import pg from "pg";
import { X509Certificate, createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile, mkdir, lstat, realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

const tables = ["site_content","garage_categories","garage_members","garage_uploads","garage_listings","garage_submission_events","event_registrations","page_counters","media_videos"];
const root = String.raw`C:\MotoClubData`;
const bin = join(root,"Tools","PostgreSQL18","pgsql","bin");
const reportPath = join(root,"Private","supabase-export-last.json");
const q = (value) => `"${value.replaceAll('"','""')}"`;
const safeCode = (error) => /^[A-Z0-9_]{2,80}$/.test(error?.code ?? "") ? error.code : "EXPORT_FAILED";
const report = { runId: randomUUID(), startedAt: new Date().toISOString(), sourceConnected: false, sourceReadOnly: false, tlsVerified: false, backupVerified: false, imported: false, migratedRecords: "0", tables: {}, missingTables: [], importBlockers: [], authPasswordsOrSessionsExported: false };
let source, directory;
async function sha256(path) { const digest=createHash("sha256"); for await (const chunk of createReadStream(path)) digest.update(chunk); return digest.digest("hex"); }
async function program(name,args,env,{ capture=false }={}) {
  return new Promise((done,reject) => {
    const child=spawn(join(bin,name),args,{ env, windowsHide:true, stdio:["ignore",capture?"pipe":"ignore","pipe"] });
    let text=""; if(capture) child.stdout.on("data",(chunk)=>{ text+=chunk.toString("utf8"); });
    // Never print/persist raw diagnostics: they can contain source connection details.
    child.stderr.on("data",()=>{});
    child.on("error",()=>reject(Object.assign(new Error(),{code:"BACKUP_TOOL_UNAVAILABLE"})));
    child.on("close",(code)=>code===0?done(text):reject(Object.assign(new Error(),{code:name.startsWith("pg_dump")?"PG_DUMP_FAILED":"PG_RESTORE_VERIFY_FAILED"})));
  });
}
const digestSql = (name) => `select count(*)::text as count,md5(coalesce(string_agg(row_hash,'' order by row_hash collate "C"),'')) as digest from (select md5(to_jsonb(t)::text) as row_hash from public.${q(name)} t) s`;
try {
  const chunks=[];let size=0;
  for await (const chunk of process.stdin) { size+=chunk.length; if(size>128*1024) throw Object.assign(new Error(),{code:"INVALID_INPUT"});chunks.push(chunk); }
  const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  const uri=new URL(payload.uri);
  if(!["postgres:","postgresql:"].includes(uri.protocol)||!/^[a-z0-9-]+\.pooler\.supabase\.com$/i.test(uri.hostname)||Number(uri.port||5432)!==5432||!payload.password) throw Object.assign(new Error(),{code:"INVALID_SESSION_POOLER"});
  const ca=payload.ca||await readFile(join(root,"Private","supabase-root-ca-2021.crt"),"utf8");
  const certificate=new X509Certificate(ca);
  if(!certificate.subject.includes("Supabase")||Date.parse(certificate.validTo)<Date.now()) throw Object.assign(new Error(),{code:"INVALID_SUPABASE_CA"});
  const username=decodeURIComponent(uri.username), database=decodeURIComponent(uri.pathname.slice(1));
  source=new pg.Client({host:uri.hostname,port:5432,user:username,password:payload.password,database,ssl:{ca,rejectUnauthorized:true,servername:uri.hostname},connectionTimeoutMillis:15000,query_timeout:120000,application_name:"motoclub-readonly-export"});
  source.on("error",()=>{});
  await source.connect();
  report.sourceConnected=true;
  report.tlsVerified=source.connection.stream.encrypted===true&&source.connection.stream.authorized===true;
  if(!report.tlsVerified) throw Object.assign(new Error(),{code:"TLS_NOT_VERIFIED"});
  await source.query("begin isolation level repeatable read read only; set local timezone='UTC'; set local search_path=pg_catalog; set local row_security=off; set local lock_timeout='10s';");
  const settings=(await source.query("select current_setting('transaction_read_only') as readonly,current_setting('server_version') as version,current_setting('server_version_num')::int as version_num,transaction_timestamp()::text as snapshot_time,pg_export_snapshot() as snapshot")).rows[0];
  report.sourceReadOnly=settings.readonly==="on";report.sourceVersion=settings.version;report.snapshotAt=settings.snapshot_time;
  if(!report.sourceReadOnly)throw Object.assign(new Error(),{code:"READ_ONLY_NOT_CONFIRMED"});
  if(settings.version_num>=190000)throw Object.assign(new Error(),{code:"PG_DUMP_VERSION_TOO_OLD"});
  const catalog=(await source.query("select c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relkind,pg_get_userbyid(c.relowner) as owner from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=any($1::text[])",[tables])).rows;
  const available=[];const metadata={tables:{},sourceVersion:settings.version,snapshotAt:settings.snapshot_time,caFingerprint256:certificate.fingerprint256};
  for(const name of tables) {
    const table=catalog.find((entry)=>entry.relname===name);
    if(!table||!["r","p"].includes(table.relkind)){report.missingTables.push(name);continue;}
    available.push(name);
    const columns=(await source.query("select a.attname as name,format_type(a.atttypid,a.atttypmod) as type,a.attnotnull as not_null,a.attidentity as identity,a.attgenerated as generated,pg_get_expr(d.adbin,d.adrelid) as default_value from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=to_regclass($1) and a.attnum>0 and not a.attisdropped order by a.attnum",[`public.${name}`])).rows;
    const constraints=(await source.query("select conname,contype,pg_get_constraintdef(oid,true) as definition from pg_constraint where conrelid=to_regclass($1) order by conname",[`public.${name}`])).rows;
    const policies=(await source.query("select policyname,permissive,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename=$1 order by policyname",[name])).rows;
    const grants=(await source.query("select grantee,privilege_type,is_grantable from information_schema.role_table_grants where table_schema='public' and table_name=$1 order by grantee,privilege_type",[name])).rows;
    const integrity=(await source.query(digestSql(name))).rows[0];
    metadata.tables[name]={...table,columns,constraints,policies,grants,integrity};
    report.tables[name]={count:integrity.count,digest:integrity.digest};
  }
  report.missingTables.sort();
  if(report.missingTables.length)report.importBlockers.push({code:"MISSING_SOURCE_TABLES",tables:report.missingTables});
  if(!available.length)throw Object.assign(new Error(),{code:"NO_BUSINESS_TABLES_FOUND"});
  const backups=join(root,"Backups");await mkdir(backups,{recursive:true});
  if((await lstat(backups)).isSymbolicLink())throw Object.assign(new Error(),{code:"UNSAFE_BACKUP_DIRECTORY"});
  directory=join(backups,`supabase-${new Date().toISOString().replace(/[:.]/g,"-")}-${report.runId.slice(0,8)}`);
  await mkdir(directory);
  const resolved=await realpath(directory);
  if(!resolved.toLowerCase().startsWith(resolve(backups).toLowerCase()+"\\"))throw Object.assign(new Error(),{code:"UNSAFE_BACKUP_DIRECTORY"});
  report.backupDirectory=directory;
  const rootCertPath=join(directory,"source-ca.crt");await writeFile(rootCertPath,ca,{flag:"wx"});
  const environment={...process.env,PGHOST:uri.hostname,PGPORT:"5432",PGUSER:username,PGPASSWORD:payload.password,PGDATABASE:database,PGSSLMODE:"verify-full",PGSSLROOTCERT:rootCertPath,PGCONNECT_TIMEOUT:"15",PGCLIENTENCODING:"UTF8",PGAPPNAME:"motoclub-readonly-backup"};
  delete environment.PGOPTIONS;delete environment.PGSERVICE;delete environment.PGSERVICEFILE;
  const archive=join(directory,"business.dump");
  await program("pg_dump.exe",["--format=custom","--compress=6","--no-password","--lock-wait-timeout=10s",`--snapshot=${settings.snapshot}`,`--file=${archive}`,...available.map((name)=>`--table=public.${name}`)],environment);
  // Minimal references only. Never select encrypted_password, tokens, sessions or raw metadata.
  const ownerTables=available.filter((name)=>["garage_members","garage_uploads","garage_listings","garage_submission_events"].includes(name));
  let identityLines=[];
  if(ownerTables.length) {
    const refs=ownerTables.map((name)=>`select ${q(name==="garage_members"?"user_id":"owner_id")} as id from public.${q(name)}`).join(" union ");
    await source.query("savepoint identity_references");
    try {
      const identities=await source.query(`select row_to_json(u)::text as record from (select a.id,a.email_confirmed_at,a.banned_until,a.deleted_at from auth.users a join (${refs}) r on r.id=a.id order by a.id) u`);
      identityLines=identities.rows.map((row)=>row.record);
      const refCount=(await source.query(`select count(*)::text as count from (${refs}) r`)).rows[0].count;
      metadata.identityReferenceCount=refCount;
      if(BigInt(refCount)!==BigInt(identityLines.length))report.importBlockers.push({code:"AUTH_REFERENCES_INCOMPLETE"});
      await source.query("release savepoint identity_references");
    } catch(error) {
      await source.query("rollback to savepoint identity_references; release savepoint identity_references");
      metadata.identityReferenceError=safeCode(error);report.importBlockers.push({code:"AUTH_REFERENCE_ACCESS_OR_SCHEMA",sqlstate:safeCode(error)});
    }
  }
  metadata.functions=(await source.query("select p.proname,pg_get_function_identity_arguments(p.oid) as arguments,pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1::text[]) order by p.proname,p.oid",[["garage_upload_guard","garage_listing_guard","garage_member_is_approved","increment_page_visits"]])).rows;
  const identitiesPath=join(directory,"auth-references.ndjson");await writeFile(identitiesPath,identityLines.join("\n")+(identityLines.length?"\n":""),{flag:"wx"});
  const metadataPath=join(directory,"schema-and-integrity.json");await writeFile(metadataPath,JSON.stringify(metadata,null,2),{flag:"wx"});
  const toc=await program("pg_restore.exe",["--list",archive],environment,{capture:true});
  await writeFile(join(directory,"archive-toc.txt"),toc,{flag:"wx"});
  for(const name of available) {
    const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    if(!new RegExp(`TABLE DATA public ${escaped} `).test(toc))throw Object.assign(new Error(),{code:"ARCHIVE_TABLE_DATA_MISSING"});
  }
  await program("pg_restore.exe",["--file=NUL",archive],environment);
  environment.PGPASSWORD="";payload.password="";
  const files=[];
  for(const name of ["business.dump","schema-and-integrity.json","auth-references.ndjson","source-ca.crt","archive-toc.txt"]) {
    const path=join(directory,name);files.push({name,bytes:(await stat(path)).size,sha256:await sha256(path)});
  }
  const manifest={format:"motoclub-business-backup-v1",createdAt:new Date().toISOString(),sourceReadOnly:true,sourceVersion:settings.version,snapshotAt:settings.snapshot_time,tables:report.tables,missingTables:report.missingTables,identityReferences:identityLines.length,authPasswordsOrSessionsExported:false,files,verification:{archiveList:true,archiveFullDecode:true,sha256:true}};
  await writeFile(join(directory,"manifest.json"),JSON.stringify(manifest,null,2),{flag:"wx"});
  await writeFile(join(directory,"manifest.sha256"),(await sha256(join(directory,"manifest.json")))+"  manifest.json\n",{flag:"wx"});
  for(const file of files)if(await sha256(join(directory,file.name))!==file.sha256)throw Object.assign(new Error(),{code:"BACKUP_HASH_MISMATCH"});
  await source.query("rollback");
  report.backupVerified=true;report.exportedRecords=Object.values(report.tables).reduce((total,item)=>total+BigInt(item.count),0n).toString();
  report.exportedTables=available.length;report.readyForLocalPreflight=report.importBlockers.length===0;
} catch(error) {
  report.error={code:safeCode(error)};report.importBlockers.push({code:safeCode(error)});
  if(source)await source.query("rollback").catch(()=>{});
  process.exitCode=1;
} finally {
  if(source)await source.end().catch(()=>{});
  report.finishedAt=new Date().toISOString();
  if(directory)await writeFile(join(directory,"export-report.json"),JSON.stringify(report,null,2));
  await writeFile(reportPath,JSON.stringify(report,null,2));
}
console.log(JSON.stringify(report));
