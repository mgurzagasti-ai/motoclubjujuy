import pg from "pg";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root=String.raw`C:\MotoClubData`;
const reportPath=join(root,"Private","supabase-export-last.json");
const names=["site_content","garage_categories","garage_members","garage_uploads","garage_listings","garage_submission_events","event_registrations","page_counters","media_videos"];
const report=JSON.parse(await readFile(reportPath,"utf8"));
let client;
try {
  if(!report.backupVerified||!report.backupDirectory)throw Object.assign(new Error(),{code:"VERIFIED_BACKUP_REQUIRED"});
  const metadata=JSON.parse(await readFile(join(report.backupDirectory,"schema-and-integrity.json"),"utf8"));
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const credentials=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  if(credentials.user!=="mcj_migration"||!credentials.password)throw Object.assign(new Error(),{code:"LOCAL_CREDENTIAL_REQUIRED"});
  client=new pg.Client({host:"127.0.0.1",port:5432,database:"motoclubjujuy",user:"mcj_migration",password:credentials.password,ssl:false,connectionTimeoutMillis:5000,query_timeout:15000,application_name:"motoclub-local-readonly-preflight"});
  credentials.password="";client.on("error",()=>{});
  await client.connect();
  await client.query("begin read only; set local role mcj_owner; set local timezone='UTC';");
  report.localComparisonReadOnly=(await client.query("select current_setting('transaction_read_only')='on' as readonly")).rows[0].readonly;
  if(!report.localComparisonReadOnly)throw Object.assign(new Error(),{code:"LOCAL_READ_ONLY_REQUIRED"});
  const catalog=(await client.query("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and c.relname=any($1::text[])",[names])).rows.map((row)=>row.relname);
  const missing=names.filter((name)=>!catalog.includes(name));
  if(missing.length)report.importBlockers.push({code:"MISSING_LOCAL_TABLES",tables:missing});
  report.localCounts={};report.schemaDifferences=[];
  if(catalog.length) {
    const counts=(await client.query(catalog.map((name)=>`select '${name}' as name,count(*)::text as count from public."${name}"`).join(" union all "))).rows;
    report.localCounts=Object.fromEntries(counts.map((row)=>[row.name,row.count]));
  }
  for(const name of catalog) {
    const source=metadata.tables[name];if(!source)continue;
    const columns=(await client.query("select a.attname as name,format_type(a.atttypid,a.atttypmod) as type,a.attnotnull as not_null,a.attidentity as identity,a.attgenerated as generated from pg_attribute a where a.attrelid=to_regclass($1) and a.attnum>0 and not a.attisdropped order by a.attnum",[`public.${name}`])).rows;
    const keys=[...new Set([...source.columns.map((column)=>column.name),...columns.map((column)=>column.name)])];
    for(const key of keys) {
      const original=source.columns.find((column)=>column.name===key),local=columns.find((column)=>column.name===key);
      if(!original||!local) {report.schemaDifferences.push({table:name,column:key,reason:original?"missing_local_column":"missing_source_column"});continue;}
      for(const property of ["type","not_null","identity","generated"])if(original[property]!==local[property])report.schemaDifferences.push({table:name,column:key,property,source:original[property],local:local[property]});
    }
  }
  report.localBusinessTablesEmpty=missing.length===0&&Object.values(report.localCounts).every((count)=>count==="0");
  if(!report.localBusinessTablesEmpty)report.importBlockers.push({code:"LOCAL_TABLES_NOT_EMPTY_OR_MISSING"});
  if(report.schemaDifferences.length)report.importBlockers.push({code:"SCHEMA_INCOMPATIBILITY",differences:report.schemaDifferences.length});
  report.identityReferencesBackedUp=(await readFile(join(report.backupDirectory,"manifest.json"),"utf8")).length>0?JSON.parse(await readFile(join(report.backupDirectory,"manifest.json"),"utf8")).identityReferences:0;
  await client.query("rollback");
  report.imported=false;report.migratedRecords="0";report.importStoppedBeforeWrites=true;
  report.localComparisonCompletedAt=new Date().toISOString();
} catch(error) {
  report.localComparisonError={code:/^[A-Z0-9_]{2,80}$/.test(error?.code??"")?error.code:"LOCAL_PREFLIGHT_FAILED"};
  report.importBlockers.push(report.localComparisonError);process.exitCode=1;
  if(client)await client.query("rollback").catch(()=>{});
} finally {
  if(client)await client.end().catch(()=>{});
  await writeFile(reportPath,JSON.stringify(report,null,2));
  if(report.backupDirectory)await writeFile(join(report.backupDirectory,"comparison-report.json"),JSON.stringify(report,null,2));
}
console.log(JSON.stringify(report));
