// Reject stale business writes during/after the cut; Supabase Auth is untouched.
import { readFile,writeFile } from "node:fs/promises";
import { join } from "node:path";
const markerPath=String.raw`C:\MotoClubData\Private\production-cutover-source-pause.json`;
const tables=["garage_categories","garage_members","garage_uploads","garage_submission_events","garage_listings","site_content","page_counters","event_registrations","media_videos"];
const trigger="mcj_windows_cutover_write_pause";
const fn="mcj_windows_cutover_write_pause";
const literal=(value)=>"'"+String(value).replaceAll("'","''")+"'";
export async function pauseBusinessWrites(client,runId){
  try{await readFile(markerPath);throw Object.assign(new Error(),{code:"SOURCE_PAUSE_MARKER_ALREADY_EXISTS"});}catch(error){if(error.code!=="ENOENT")throw error;}
  await client.query("begin; set local lock_timeout='5s'; set local statement_timeout='20s';");
  let present;
  try{
    if((await client.query("select to_regprocedure('public.mcj_windows_cutover_write_pause()') is not null as exists")).rows[0].exists)throw Object.assign(new Error(),{code:"SOURCE_PAUSE_OBJECT_ALREADY_EXISTS"});
    present=(await client.query("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and c.relname=any($1::text[])",[tables])).rows.map((row)=>row.relname);
    if(present.length<7)throw Object.assign(new Error(),{code:"SOURCE_BUSINESS_TABLES_MISSING"});
    await client.query(`lock table ${present.map((name)=>`public."${name}"`).join(",")} in share row exclusive mode`);
    await client.query(`create function public.${fn}() returns trigger language plpgsql set search_path=pg_catalog as $mcj$ begin raise exception using errcode='55000',message='Business writes moved to the Windows server; refresh the website.'; return null; end $mcj$`);
    await client.query(`comment on function public.${fn}() is ${literal(`MotoClub Windows cutover ${runId}; business writes only, Auth unchanged`)}`);
    for(const name of present)await client.query(`create trigger ${trigger} before insert or update or delete or truncate on public."${name}" for each statement execute function public.${fn}()`);
    await client.query("commit");
  }catch(error){await client.query("rollback").catch(()=>{});throw error;}
  await writeFile(markerPath,JSON.stringify({runId,tables:present,pausedAt:new Date().toISOString(),businessDataChanged:false,authChanged:false},null,2),{flag:"wx"});
  return {runId,tables:present};
}
export async function resumeBusinessWrites(client,runId){
  const state=JSON.parse(await readFile(markerPath,"utf8"));
  if(state.runId!==runId||state.resumedAt)throw Object.assign(new Error(),{code:"SOURCE_PAUSE_ID_MISMATCH"});
  await client.query("begin; set local lock_timeout='5s'; set local statement_timeout='20s';");
  try{
    const comment=(await client.query("select obj_description(to_regprocedure('public.mcj_windows_cutover_write_pause()'),'pg_proc') as comment")).rows[0].comment;
    if(comment!==`MotoClub Windows cutover ${runId}; business writes only, Auth unchanged`)throw Object.assign(new Error(),{code:"SOURCE_PAUSE_OBJECT_CHANGED"});
    for(const table of state.tables){if(!tables.includes(table))throw Error();await client.query(`drop trigger ${trigger} on public."${table}"`);}
    await client.query(`drop function public.${fn}()`);
    await client.query("commit");
    state.resumedAt=new Date().toISOString();await writeFile(markerPath,JSON.stringify(state,null,2));
  }catch(error){await client.query("rollback").catch(()=>{});throw error;}
}
