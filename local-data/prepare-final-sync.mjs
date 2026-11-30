import pg from "pg";
import { createHash,randomUUID } from "node:crypto";
import { readFile,writeFile,mkdir } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { verifiedBackup } from "./backup-records.mjs";
import { pauseBusinessWrites,resumeBusinessWrites } from "./source-write-pause.mjs";

const root=String.raw`C:\MotoClubData`;
const baselineDirectory=join(root,"Backups","supabase-2026-11-27T14-44-06-390Z-b3ffdad3");
const tableNames=["garage_categories","garage_members","garage_uploads","garage_submission_events","garage_listings","site_content","page_counters","event_registrations","media_videos"];
const primary={garage_categories:"slug",garage_members:"user_id",garage_uploads:"id",garage_submission_events:"id",garage_listings:"id",site_content:"slug",page_counters:"slug",event_registrations:"id",media_videos:"id"};
const optional=new Set(["event_registrations","media_videos"]);
const q=(name)=>`"${name.replaceAll('"','""')}"`;
const literal=(value)=>"'"+String(value).replaceAll("'","''")+"'";
const hash=(value,algorithm="sha256")=>createHash(algorithm).update(value).digest("hex");
const fail=(code)=>Object.assign(new Error(),{code});
const digestSql=(table)=>`select count(*)::text as count,md5(coalesce(string_agg(h,'' order by h collate "C"),'')) as digest from (select md5(to_jsonb(t)::text) as h from public.${q(table)} t) s`;
const policySql=`select md5(coalesce(string_agg(v,E'\\n' order by v collate "C"),'')) as digest from (
select jsonb_build_object('table',c.relname,'rls',c.relrowsecurity,'force',c.relforcerowsecurity,'owner',c.relowner::text,'acl',c.relacl::text)::text as v from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=any($1::text[])
union all select to_jsonb(p)::text from pg_policies p where p.schemaname='public' and p.tablename=any($1::text[])
union all select to_jsonb(g)::text from information_schema.role_table_grants g where g.table_schema='public' and g.table_name=any($1::text[])
) p`;
const privateSql=`select md5(coalesce(string_agg(v,E'\\n' order by v collate "C"),'')) as digest from (
select ('subject:'||to_jsonb(s)::text) as v from app_private.auth_subjects s
union all select ('role:'||to_jsonb(r)::text) from app_private.user_roles r) p`;
const report={runId:randomUUID(),startedAt:new Date().toISOString(),comparisonRuns:1,sourceReadOnly:false,localReadOnly:false,applied:false,sourceWrites:0,localWrites:0,baselineRecords:13,tables:{},blockers:[],warnings:[]};
let source,local,directory,phase="baseline",sourcePause,applyAuthorized=false;
function sorted(value){return Array.isArray(value)?value.map(sorted):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map((key)=>[key,sorted(value[key])])):value;}
const stable=(value)=>JSON.stringify(sorted(value));
const columnSet=(columns)=>[...columns].sort((a,b)=>a.name.localeCompare(b.name));
function recordsDigest(rows){return hash(rows.map((row)=>hash(row.record,"md5")).sort().join(""),"md5");}
function stateFingerprint(snapshot){return hash(stable({tables:Object.fromEntries(tableNames.map((name)=>[name,snapshot.tables[name]?.digest??null])),schema:Object.fromEntries(tableNames.map((name)=>[name,snapshot.tables[name]?.columns??null])),permissions:snapshot.policyDigest,private:snapshot.privateDigest??null}));}
async function snapshot(client,{isSource=false}={}) {
  const info=(await client.query("select transaction_timestamp()::text as snapshot_time,current_setting('transaction_read_only')='on' as readonly,current_setting('server_version') as version")).rows[0];
  if(!info.readonly)throw fail("READ_ONLY_REQUIRED");
  const found=(await client.query("select c.relname,c.relrowsecurity,c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and c.relname=any($1::text[])",[tableNames])).rows;
  const output={...info,tables:{}};
  for(const name of tableNames) {
    const entry=found.find((row)=>row.relname===name);if(!entry)continue;
    const columns=(await client.query("select a.attname as name,format_type(a.atttypid,a.atttypmod) as type,a.attnotnull as not_null,a.attidentity as identity,a.attgenerated as generated from pg_attribute a where a.attrelid=to_regclass($1) and a.attnum>0 and not a.attisdropped order by a.attnum",[`public.${name}`])).rows;
    const policies=(await client.query("select policyname,permissive,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename=$1 order by policyname",[name])).rows;
    const grants=(await client.query("select grantee,privilege_type,is_grantable from information_schema.role_table_grants where table_schema='public' and table_name=$1 order by grantee,privilege_type",[name])).rows;
    const rows=(await client.query(`select ${q(primary[name])}::text as key,to_jsonb(t)::text as record from public.${q(name)} t order by ${q(primary[name])}::text collate "C"`)).rows;
    output.tables[name]={...entry,columns,policies,grants,rows,count:String(rows.length),digest:recordsDigest(rows)};
  }
  output.policyDigest=(await client.query(policySql,[tableNames])).rows[0].digest;
  if(!isSource) {
    output.privateDigest=(await client.query(privateSql)).rows[0].digest;
    output.subjects=(await client.query("select id::text as key,to_jsonb(s)::text as record from app_private.auth_subjects s order by id")).rows;
  } else {
    const owners=["garage_members","garage_uploads","garage_listings","garage_submission_events"].filter((name)=>output.tables[name]);
    if(owners.length) {
      const union=owners.map((name)=>`select ${q(name==="garage_members"?"user_id":"owner_id")} as id from public.${q(name)}`).join(" union ");
      output.subjects=(await client.query(`select r.id::text as key,a.id is not null as found,a.email_confirmed_at is not null as email_confirmed,
      (a.deleted_at is not null or coalesce(a.banned_until>transaction_timestamp(),false)) as disabled,
      case when a.deleted_at is not null then a.deleted_at::text when a.banned_until>transaction_timestamp() then transaction_timestamp()::text else null end as disabled_at
      from (${union}) r left join auth.users a on a.id=r.id order by r.id`)).rows;
    } else output.subjects=[];
  }
  return output;
}
function guardCounts(snapshot) {
  return tableNames.map((name)=>{const expected=snapshot.tables[name];return `if not exists(select 1 from (${digestSql(name)}) d where d.count=${literal(expected.count)} and d.digest=${literal(expected.digest)}) then raise exception 'LOCAL_STATE_CHANGED:${name}'; end if;`;}).join("\n");
}
function recordInsert(table,record,columns) {
  const included=columns.filter((column)=>!column.generated),names=included.map((column)=>q(column.name)).join(",");
  const overriding=included.some((column)=>column.identity==="a")?" overriding system value":"";
  return `insert into public.${q(table)} (${names})${overriding} select ${names} from jsonb_populate_record(null::public.${q(table)},${literal(record)}::jsonb);`;
}
function recordUpdate(table,record,columns) {
  const included=columns.filter((column)=>column.name!==primary[table]&&!column.generated&&!column.identity);
  return `update public.${q(table)} t set ${included.map((column)=>`${q(column.name)}=r.${q(column.name)}`).join(",")} from jsonb_populate_record(null::public.${q(table)},${literal(record)}::jsonb) r where t.${q(primary[table])}=r.${q(primary[table])};`;
}
async function git(args) {
  return new Promise((resolve)=>{const child=spawn("git",args,{windowsHide:true,stdio:["ignore","pipe","ignore"]});const chunks=[];child.stdout.on("data",(chunk)=>chunks.push(chunk));child.on("error",()=>resolve({code:1,text:""}));child.on("close",(code)=>resolve({code,text:Buffer.concat(chunks).toString("utf8").trim()}));});
}
try {
  const baseline=await verifiedBackup(baselineDirectory,join(root,"Tools","PostgreSQL18","pgsql","bin","pg_restore.exe"));
  if(Object.values(baseline.manifest.tables).reduce((sum,item)=>sum+Number(item.count),0)!==13)throw fail("UNEXPECTED_BASELINE_RECORD_COUNT");
  report.baselineVerified=true;
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const credentials=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  applyAuthorized=credentials.applyAuthorized===true;
  const uri=new URL(credentials.source.uri);
  if(!["postgres:","postgresql:"].includes(uri.protocol)||!/^[a-z0-9-]+\.pooler\.supabase\.com$/i.test(uri.hostname)||Number(uri.port||5432)!==5432)throw fail("SESSION_POOLER_REQUIRED");
  const ca=credentials.source.ca||await readFile(join(root,"Private","supabase-root-ca-2021.crt"),"utf8");
  const authIssuer=`https://${decodeURIComponent(uri.username).split(".").at(-1)}.supabase.co/auth/v1`;
  source=new pg.Client({host:uri.hostname,port:5432,user:decodeURIComponent(uri.username),password:credentials.source.password,database:decodeURIComponent(uri.pathname.slice(1)),ssl:{ca,rejectUnauthorized:true,servername:uri.hostname},connectionTimeoutMillis:15000,query_timeout:60000,application_name:"motoclub-final-comparison-readonly"});
  local=new pg.Client({host:"127.0.0.1",port:5432,database:"motoclubjujuy",user:"mcj_migration",password:credentials.localPassword,ssl:false,connectionTimeoutMillis:5000,query_timeout:30000,application_name:"motoclub-final-comparison-readonly"});
  source.on("error",()=>{});local.on("error",()=>{});
  phase="connections";
  const connections=await Promise.allSettled([source.connect(),local.connect()]);
  if(connections.some((entry)=>entry.status==="rejected")){const failed=connections.findIndex((entry)=>entry.status==="rejected");report.connectionFailed=failed===0?"supabase":"local";throw connections[failed].reason;}
  if(source.connection.stream.authorized!==true)throw fail("SOURCE_TLS_NOT_VERIFIED");
  if(applyAuthorized){phase="pause-source-business-writes";sourcePause=await pauseBusinessWrites(source,report.runId);report.sourceBusinessWritesPaused=true;}
  await source.query("begin isolation level repeatable read read only; set local timezone='UTC'; set local datestyle='ISO, YMD'; set local search_path=pg_catalog; set local row_security=off; set local lock_timeout='5s';");
  await local.query("begin isolation level repeatable read read only; set local role mcj_owner; set local timezone='UTC'; set local datestyle='ISO, YMD'; set local lock_timeout='5s';");
  phase="single-comparison";
  const [currentSource,currentLocal]=await Promise.all([snapshot(source,{isSource:true}),snapshot(local)]);
  report.sourceReadOnly=currentSource.readonly;report.localReadOnly=currentLocal.readonly;report.sourceTlsVerified=true;
  report.sourceSnapshotAt=currentSource.snapshot_time;report.localSnapshotAt=currentLocal.snapshot_time;
  const baselineRows={};
  const allowedTypes=new Set(["uuid","text","boolean","bigint","integer","jsonb","numeric(12,2)","timestamp with time zone"]);
  for(const [name,block] of Object.entries(baseline.blocks)) {
    const fields=block.columns.map((column)=>baseline.metadata.tables[name].columns.find((entry)=>entry.name===column));
    if(fields.some((entry)=>!entry||!allowedTypes.has(entry.type)))throw fail("BASELINE_TYPE_NOT_SUPPORTED");
    baselineRows[name]=[];
    for(const values of block.rows) {
      const expression=fields.map((column,index)=>`$${index+1}::${column.type} as ${q(column.name)}`).join(",");
      const row=(await local.query(`select r.${q(primary[name])}::text as key,to_jsonb(r)::text as record from (select ${expression}) r`,values)).rows[0];
      baselineRows[name].push(row);
    }
    if(recordsDigest(baselineRows[name])!==baseline.manifest.tables[name].digest)throw fail("BASELINE_CANONICAL_INTEGRITY_MISMATCH");
  }
  const operations=[],conflicts=[],keptLocal=[],converged=[];
  const target=structuredClone(currentLocal);
  let sourceTotal=0,localTotal=0;
  for(const name of tableNames) {
    const s=currentSource.tables[name],l=currentLocal.tables[name];
    if(!l){report.blockers.push({code:"LOCAL_TABLE_MISSING",table:name});continue;}
    localTotal+=Number(l.count);if(s)sourceTotal+=Number(s.count);
    if(!l.relrowsecurity||!l.relforcerowsecurity)report.blockers.push({code:"LOCAL_RLS_NOT_FORCED",table:name});
    if(!s) {
      if(!optional.has(name))report.blockers.push({code:"SOURCE_TABLE_MISSING",table:name});
      report.tables[name]={baseline:baseline.manifest.tables[name]?.count??"0",source:null,local:l.count,sourceAbsent:true};
      continue;
    }
    if(stable(columnSet(s.columns))!==stable(columnSet(l.columns)))report.blockers.push({code:"COLUMN_SCHEMA_MISMATCH",table:name});
    const original=baseline.metadata.tables[name];
    if(original&&(stable(s.policies)!==stable(original.policies)||stable(s.grants)!==stable(original.grants)||s.relrowsecurity!==original.relrowsecurity))report.blockers.push({code:"SOURCE_PERMISSIONS_CHANGED",table:name});
    const bMap=new Map((baselineRows[name]||[]).map((row)=>[row.key,row]));
    const sMap=new Map(s.rows.map((row)=>[row.key,row]));
    const lMap=new Map(l.rows.map((row)=>[row.key,row]));
    const tMap=new Map(l.rows.map((row)=>[row.key,row]));
    const stats={baseline:String(bMap.size),source:s.count,local:l.count,inserts:0,updates:0,deleteReview:0,localPreserved:0,conflicts:0};
    for(const key of new Set([...bMap.keys(),...sMap.keys(),...lMap.keys()])) {
      const b=bMap.get(key)?.record,sr=sMap.get(key)?.record,lr=lMap.get(key)?.record;
      if(sr===lr){if(sr!==b)converged.push({table:name,key});continue;}
      if(sr===b){stats.localPreserved++;keptLocal.push({table:name,key,reason:"source_unchanged_local_changed"});continue;}
      if(lr===b) {
        if(sr===undefined){stats.deleteReview++;conflicts.push({table:name,key,reason:"source_deleted_requires_review",baseline:b,source:sr,local:lr});continue;}
        const action=lr===undefined?"insert":"update";
        operations.push({table:name,key,action,before:lr??null,after:sr,expectedLocalHash:lr?hash(lr):null,expectedSourceHash:hash(sr)});
        tMap.set(key,{key,record:sr});stats[action==="insert"?"inserts":"updates"]++;continue;
      }
      stats.conflicts++;conflicts.push({table:name,key,reason:b===undefined?"new_key_collision":"both_sides_changed",baseline:b??null,source:sr??null,local:lr??null});
    }
    target.tables[name].rows=[...tMap.values()];target.tables[name].count=String(tMap.size);target.tables[name].digest=recordsDigest([...tMap.values()]);
    report.tables[name]=stats;
  }
  report.sourceRecords=sourceTotal;report.localRecords=localTotal;report.safeInserts=operations.filter((op)=>op.action==="insert").length;report.safeUpdates=operations.filter((op)=>op.action==="update").length;
  report.localChangesPreserved=keptLocal.length;report.convergedRows=converged.length;report.conflicts=conflicts.length;
  if(conflicts.length)report.blockers.push({code:"MANUAL_DATA_REVIEW_REQUIRED",count:conflicts.length});
  const identityOperations=[];
  const localSubjects=new Map(currentLocal.subjects.map((row)=>[row.key,JSON.parse(row.record)]));
  const futureOwnerIds=new Set();
  for(const name of ["garage_members","garage_uploads","garage_listings","garage_submission_events"])for(const row of target.tables[name]?.rows||[]){const record=JSON.parse(row.record);futureOwnerIds.add(record[name==="garage_members"?"user_id":"owner_id"]);}
  for(const ref of currentSource.subjects) {
    if(!ref.found){report.blockers.push({code:"SOURCE_AUTH_REFERENCE_MISSING"});continue;}
    if(!futureOwnerIds.has(ref.key))continue;
    const localRef=localSubjects.get(ref.key),baseRef=baseline.refs.find((entry)=>entry.id===ref.key);
    const desired={id:ref.key,issuer:authIssuer,email_confirmed:ref.email_confirmed,verified_at:currentSource.snapshot_time,disabled_at:ref.disabled_at};
    if(!localRef) {
      if(baseRef)report.blockers.push({code:"LOCAL_IDENTITY_DELETED_REQUIRES_REVIEW"});
      else identityOperations.push({action:"insert",after:JSON.stringify(desired)});
    } else {
      const sourceState=[authIssuer,ref.email_confirmed,ref.disabled],localState=[localRef.issuer,localRef.email_confirmed,Boolean(localRef.disabled_at)];
      if(stable(sourceState)!==stable(localState))report.blockers.push({code:"IDENTITY_PERMISSIONS_DIFFER_REQUIRE_REVIEW"});
    }
  }
  report.identityReferencesToInsert=identityOperations.length;
  // A new identity also needs a reviewed inverse operation; never silently leave
  // identity inserts outside the rollback prepared for business rows.
  if(identityOperations.length)report.blockers.push({code:"NEW_AUTH_REFERENCES_REQUIRE_ROLLBACK_REVIEW",count:identityOperations.length});
  const knownIds=new Set([...localSubjects.keys(),...identityOperations.map((op)=>JSON.parse(op.after).id)]);
  if([...futureOwnerIds].some((id)=>!knownIds.has(id)))report.blockers.push({code:"TARGET_IDENTITY_RELATION_MISSING"});
  const categories=new Set((target.tables.garage_categories?.rows||[]).map((row)=>row.key));
  const uploads=(target.tables.garage_uploads?.rows||[]).map((row)=>JSON.parse(row.record));
  for(const row of target.tables.garage_listings?.rows||[]) {
    const listing=JSON.parse(row.record);
    if(!categories.has(listing.category_slug)||!Array.isArray(listing.images)||listing.images.some((url)=>!uploads.some((item)=>item.owner_id===listing.owner_id&&item.url===url&&item.provider!=="pending")))report.blockers.push({code:"TARGET_GARAGE_RELATION_INVALID"});
  }
  await source.query("rollback");await local.query("rollback");
  phase="release-candidate";
  const required=["lib/data-backend.ts","lib/browser-data.ts","lib/garage-auth.ts","lib/media-storage.ts","lib/video-admin.ts","app/api/public-data/route.ts","app/api/admin/content/route.ts","app/api/garage/route.ts","app/api/garage/upload/route.ts","app/api/admin/videos/route.ts","app/api/videos/route.ts","components/admin-videos.tsx","components/public-videos.tsx","data-server/protocol.mjs","data-server/query-client.mjs"];
  const head=(await git(["rev-parse","HEAD"])).text;
  const headFiles=new Set((await git(["ls-tree","-r","--name-only","HEAD"])).text.split(/\r?\n/));
  const candidate={head,requiredFiles:[]};
  for(const file of required){try{candidate.requiredFiles.push({path:file,present:true,sha256:hash(await readFile(file)),inHead:headFiles.has(file)});}catch{candidate.requiredFiles.push({path:file,present:false,inHead:false});}}
  const changed=(await git(["status","--porcelain","--untracked-files=all","--", "app","lib","components","data-server","package.json","package-lock.json","next.config.ts"])).text;
  candidate.changedFiles=changed.split(/\r?\n/).filter(Boolean).map((line)=>line.slice(3));
  candidate.gitReleaseReady=candidate.requiredFiles.every((file)=>file.present&&file.inHead)&&!candidate.changedFiles.length;
  report.workingTreeIncludesIntegrations=candidate.requiredFiles.every((file)=>file.present);
  report.gitReleaseReady=candidate.gitReleaseReady;report.uncommittedReleaseFiles=candidate.changedFiles.length;
  if(!candidate.gitReleaseReady)report.warnings.push({code:"RELEASE_CANDIDATE_NOT_COMMITTED"});
  if(credentials.vercelToken&&credentials.vercelProject?.projectId) {
    try {
      const response=await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(credentials.vercelProject.projectId)}?teamId=${encodeURIComponent(credentials.vercelProject.orgId)}`,{headers:{Authorization:`Bearer ${credentials.vercelToken}`},redirect:"error",signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw fail(`VERCEL_READ_${response.status}`);
      const project=await response.json();const deployment=project.targets?.production;
      candidate.production={deploymentId:deployment?.id??null,commit:deployment?.meta?.githubCommitSha??deployment?.gitSource?.sha??null,branch:project.link?.productionBranch??null};
      report.productionRevision=candidate.production.commit;
    } catch(error){report.warnings.push({code:/^[A-Z0-9_]{2,80}$/.test(error.code||"")?error.code:"PRODUCTION_REVISION_UNCONFIRMED"});}
  }
  directory=join(root,"Migration",`final-sync-${new Date().toISOString().replace(/[:.]/g,"-")}-${report.runId.slice(0,8)}`);
  await mkdir(directory,{recursive:true});
  report.directory=directory;
  const plan={format:"motoclub-three-way-sync-v1",runId:report.runId,createdAt:new Date().toISOString(),baselineDirectory,baselineManifestSha256:baseline.manifestSha256,sourceFingerprint:stateFingerprint(currentSource),localFingerprint:stateFingerprint(currentLocal),operations,identityOperations,conflicts,localPreserved:keptLocal,blockers:report.blockers,sourceWritesMustBePaused:true};
  const policyGuardSql=policySql.replaceAll("$1::text[]",`array[${tableNames.map(literal).join(",")}]::text[]`);
  const prefix=`-- PREPARADO SOLAMENTE. No ejecutar sin autorizacion, pausa de escrituras del origen y nueva comprobacion de vigencia.\n\\set ON_ERROR_STOP on\nbegin isolation level serializable;\nset local role mcj_owner;\nset local timezone='UTC';\nset local datestyle='ISO, YMD';\nset local standard_conforming_strings=on;\nset local lock_timeout='10s';\nselect set_config('app.import_mode','true',true);\n`;
  const approval=`do $mcj_gate$ begin if current_setting('mcj.final_sync_approval',true) is distinct from ${literal(report.runId)} or current_setting('mcj.source_writes_paused',true) is distinct from 'true' then raise exception 'EXPLICIT_APPROVAL_AND_SOURCE_WRITE_PAUSE_REQUIRED'; end if; end $mcj_gate$;\n`;
  let apply=prefix+approval;
  if(report.blockers.length)apply+="do $mcj_block$ begin raise exception 'PLAN_HAS_UNRESOLVED_BLOCKERS'; end $mcj_block$;\n";
  apply+=`lock table ${tableNames.map((name)=>`public.${q(name)}`).join(",")},app_private.auth_subjects,app_private.user_roles in access exclusive mode;\n`;
  apply+=`do $mcj_before$ begin\n${guardCounts(currentLocal)}\nif (${policyGuardSql}) is distinct from ${literal(currentLocal.policyDigest)} then raise exception 'LOCAL_PERMISSIONS_CHANGED'; end if;\nif (${privateSql}) is distinct from ${literal(currentLocal.privateDigest)} then raise exception 'LOCAL_IDENTITIES_OR_ROLES_CHANGED'; end if;\nend $mcj_before$;\n`;
  for(const op of identityOperations)apply+=`insert into app_private.auth_subjects select r.* from jsonb_populate_record(null::app_private.auth_subjects,${literal(op.after)}::jsonb) r;\n`;
  for(const op of operations)apply+=(op.action==="insert"?recordInsert(op.table,op.after,currentLocal.tables[op.table].columns):recordUpdate(op.table,op.after,currentLocal.tables[op.table].columns))+"\n";
  if(operations.some((op)=>op.table==="event_registrations"&&op.action==="insert"))apply+="do $mcj_seq$ declare n bigint; begin select coalesce(max(id),0)+1 into n from public.event_registrations; execute format('alter sequence public.event_registrations_id_seq restart with %s',n); end $mcj_seq$;\n";
  apply+=`set constraints all immediate;\ndo $mcj_after$ begin\n${guardCounts(target)}\nend $mcj_after$;\ncommit;\n`;
  let rollback=prefix+approval+`lock table ${tableNames.map((name)=>`public.${q(name)}`).join(",")} in access exclusive mode;\n`;
  rollback+=`do $mcj_reverse$ begin\n${guardCounts(target)}\nend $mcj_reverse$;\n`;
  for(const op of [...operations].reverse())rollback+=(op.before===null?`delete from public.${q(op.table)} where ${q(primary[op.table])}::text=${literal(op.key)};`:recordUpdate(op.table,op.before,currentLocal.tables[op.table].columns))+"\n";
  rollback+=`set constraints all immediate;\ndo $mcj_restored$ begin\n${guardCounts(currentLocal)}\nend $mcj_restored$;\ncommit;\n`;
  const artifacts={"source-snapshot.json":currentSource,"local-before.json":currentLocal,"sync-plan.json":plan,"release-candidate.json":candidate};
  for(const [file,data]of Object.entries(artifacts))await writeFile(join(directory,file),JSON.stringify(data,null,2),{flag:"wx"});
  await writeFile(join(directory,"apply-local-PREPARED-ONLY.sql"),apply,{flag:"wx"});await writeFile(join(directory,"rollback-local-PREPARED-ONLY.sql"),rollback,{flag:"wx"});
  const files=[];for(const file of [...Object.keys(artifacts),"apply-local-PREPARED-ONLY.sql","rollback-local-PREPARED-ONLY.sql"]){const bytes=await readFile(join(directory,file));files.push({name:file,bytes:bytes.length,sha256:hash(bytes)});}
  await writeFile(join(directory,"manifest.json"),JSON.stringify({runId:report.runId,files,sourceReadOnly:true,localReadOnly:true,credentialsIncluded:false},null,2),{flag:"wx"});
  await writeFile(join(directory,"manifest.sha256"),hash(await readFile(join(directory,"manifest.json")))+"\n",{flag:"wx"});
  report.synchronizationPrepared=true;report.synchronizationNeedsReview=report.blockers.length>0;report.readyToDeploy=false;
  report.pending=[...(operations.length?["APPROVE_AND_APPLY_FINAL_LOCAL_SYNC_AFTER_SOURCE_WRITE_PAUSE"]:[]),...(report.blockers.length?["RESOLVE_SYNC_BLOCKERS"]:[]),...(!candidate.gitReleaseReady?["COMMIT_THE_COMPLETE_RELEASE_CANDIDATE"]:[]),"AUTHORIZE_DEPLOYMENT_AND_POST_CUT_CHECK"];
  report.ok=true;
  if(applyAuthorized){
    if(report.blockers.length)throw fail("FINAL_SYNC_HAS_BLOCKERS_SOURCE_WILL_RESUME");
    phase="apply-final-local-transaction";
    await local.query("select set_config('mcj.final_sync_approval',$1,false),set_config('mcj.source_writes_paused','true',false)",[report.runId]);
    const sql=apply.replace(/^\\set ON_ERROR_STOP on\r?\n/m,"").replace(/commit;\s*$/i,"");
    await local.query(sql);
    phase="commit-final-local-transaction";
    await local.query("commit");
    report.applied=true;report.localWrites=operations.length+identityOperations.length;report.committedAt=new Date().toISOString();
    report.integrityVerifiedInTransaction=true;report.localRecordsAfter=Object.values(target.tables).reduce((sum,table)=>sum+Number(table.count),0);
    report.sourceRemainsBusinessReadOnly=true;report.pending=["PROMOTE_VALIDATED_RELEASE_AND_VERIFY_CRITICAL_FUNCTIONS"];
  }
} catch(error) {
  report.ok=false;report.error={phase,code:/^[A-Z0-9_]{2,100}$/.test(error?.code||"")?error.code:"FINAL_SYNC_PREPARATION_FAILED"};process.exitCode=1;
  if(sourcePause&&!report.applied&&phase==="commit-final-local-transaction")report.commitStatusUnknown=true;
  if(sourcePause&&!report.applied&&phase!=="commit-final-local-transaction"){
    await local?.query("rollback").catch(()=>{});
    try{await resumeBusinessWrites(source,report.runId);report.sourceBusinessWritesResumed=true;}
    catch{report.sourceResumeRequiresIntervention=true;}
  }
} finally {
  for(const client of [source,local])if(client){await client.query("rollback").catch(()=>{});await client.end().catch(()=>{});}
  report.finishedAt=new Date().toISOString();
  await writeFile(join(root,"Private","final-sync-last.json"),JSON.stringify(report,null,2)).catch(()=>{});
  if(directory)await writeFile(join(directory,"comparison-report.json"),JSON.stringify(report,null,2)).catch(()=>{});
  console.log(JSON.stringify(report));
}
