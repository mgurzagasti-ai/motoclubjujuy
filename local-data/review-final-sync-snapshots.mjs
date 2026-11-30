// File-only review of the single comparison. No database or HTTP connections.
import { readFile,writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { spawn } from "node:child_process";

const root=String.raw`C:\MotoClubData`;
const hash=(value,algorithm="sha256")=>createHash(algorithm).update(value).digest("hex");
const stable=(value)=>JSON.stringify(value&&typeof value==="object"?Array.isArray(value)?value.map((item)=>JSON.parse(stable(item))):Object.fromEntries(Object.keys(value).sort().map((key)=>[key,JSON.parse(stable(value[key]))])):value);
const readJson=async(path)=>JSON.parse(await readFile(path,"utf8"));
const columns=(items)=>[...items].sort((a,b)=>a.name.localeCompare(b.name));
const canonicalPolicies=(items)=>items.map((item)=>({...item,
  qual:item.qual?.replace(/\bpublic\.(garage_members|garage_member_is_approved)\b/g,"$1")??null,
  with_check:item.with_check?.replace(/\bpublic\.(garage_members|garage_member_is_approved)\b/g,"$1")??null,
})).sort((a,b)=>a.policyname.localeCompare(b.policyname));
const git=(args)=>new Promise((resolve)=>{
  const child=spawn("git",args,{windowsHide:true,stdio:["ignore","pipe","ignore"]});
  const chunks=[];child.stdout.on("data",(chunk)=>chunks.push(chunk));
  child.on("error",()=>resolve({code:1,text:""}));
  child.on("close",(code)=>resolve({code,text:Buffer.concat(chunks).toString("utf8").trim()}));
});
try {
  const report=await readJson(join(root,"Private","final-sync-last.json"));
  const directory=report.directory;
  if(!directory?.startsWith(join(root,"Migration")+"\\")||report.comparisonRuns!==1||report.applied||report.sourceWrites||report.localWrites)throw Error();
  const manifest=await readJson(join(directory,"manifest.json"));
  for(const entry of manifest.files){
    if(!/^[a-z0-9.-]+$/i.test(entry.name))throw Error();
    const bytes=await readFile(join(directory,entry.name));
    if(bytes.length!==entry.bytes||hash(bytes)!==entry.sha256)throw Error();
  }
  if(manifest.offlineReview)throw Error(); // Do not repeat a completed review.
  const source=await readJson(join(directory,"source-snapshot.json"));
  const local=await readJson(join(directory,"local-before.json"));
  const plan=await readJson(join(directory,"sync-plan.json"));
  const candidate=await readJson(join(directory,"release-candidate.json"));
  const baselineManifestBytes=await readFile(join(plan.baselineDirectory,"manifest.json"));
  if(hash(baselineManifestBytes)!==plan.baselineManifestSha256)throw Error();
  const baselineManifest=JSON.parse(baselineManifestBytes);
  const metadataBytes=await readFile(join(plan.baselineDirectory,"schema-and-integrity.json"));
  const metadataEntry=baselineManifest.files.find((file)=>file.name==="schema-and-integrity.json");
  if(!metadataEntry||hash(metadataBytes)!==metadataEntry.sha256)throw Error();
  const baseline=JSON.parse(metadataBytes);
  const dispositions=[];
  const remaining=plan.blockers.filter((blocker)=>{
    const table=blocker.table,s=source.tables[table],l=local.tables[table],b=baseline.tables[table];
    if(blocker.code==="COLUMN_SCHEMA_MISMATCH"&&table==="site_content"&&s&&l&&stable(columns(s.columns))===stable(columns(l.columns))){
      dispositions.push({...blocker,resolution:"Same names, types, nullability, identity and generation; physical column order only."});return false;
    }
    if(blocker.code==="SOURCE_PERMISSIONS_CHANGED"&&table==="garage_listings"&&s&&b&&s.relrowsecurity===b.relrowsecurity&&s.relforcerowsecurity===b.relforcerowsecurity&&stable(s.grants)===stable(b.grants)&&stable(canonicalPolicies(s.policies))===stable(canonicalPolicies(b.policies))){
      dispositions.push({...blocker,resolution:"Same RLS, grants and policies; public qualification of two known function/table references only."});return false;
    }
    return true;
  });
  if(plan.conflicts.length||plan.identityOperations.length)throw Error();
  const production=candidate.production?.commit;
  if(!/^[a-f0-9]{40}$/.test(production||""))throw Error();
  const exists=await git(["cat-file","-e",`${production}^{commit}`]);
  candidate.productionBase={available:exists.code===0,relationship:"unconfirmed"};
  if(exists.code===0){
    const ancestor=await git(["merge-base","--is-ancestor",production,candidate.head]);
    const reverse=await git(["merge-base","--is-ancestor",candidate.head,production]);
    candidate.productionBase.relationship=ancestor.code===0?"production_included_in_local_head":reverse.code===0?"local_head_behind_production":"diverged";
    const count=await git(["rev-list","--count",`${candidate.head}..${production}`]);
    candidate.productionBase.productionCommitsNotInLocalHead=Number(count.text);
    candidate.productionBase.changedPaths=(await git(["diff","--name-only",candidate.head,production,"--","app","components","lib","data-server","package.json","package-lock.json","next.config.ts"])).text.split(/\r?\n/).filter(Boolean);
  }
  report.productionBase=candidate.productionBase;
  report.blockers=remaining;plan.blockers=remaining;
  report.synchronizationNeedsReview=remaining.length>0;
  report.offlineReview={at:new Date().toISOString(),databaseConnections:0,verifiedOriginalManifest:true,dispositions};
  plan.offlineReview=report.offlineReview;
  report.pending=report.pending.filter((item)=>item!=="RESOLVE_SYNC_BLOCKERS"||remaining.length);
  if(candidate.productionBase.relationship!=="production_included_in_local_head"){
    report.pending.unshift("RECONCILE_THREE_NEWER_PRODUCTION_COMMITS_WITH_LOCAL_INTEGRATION");
    report.warnings.push({code:"LOCAL_HEAD_BEHIND_PRODUCTION",commits:candidate.productionBase.productionCommitsNotInLocalHead});
  }
  report.readyToDeploy=false;
  let apply=await readFile(join(directory,"apply-local-PREPARED-ONLY.sql"),"utf8");
  if(!remaining.length)apply=apply.replace("do $mcj_block$ begin raise exception 'PLAN_HAS_UNRESOLVED_BLOCKERS'; end $mcj_block$;\n","");
  // Keep the original reviewed reports and SQL, with the original manifest.
  for(const name of ["manifest.json","comparison-report.json","sync-plan.json","release-candidate.json","apply-local-PREPARED-ONLY.sql"]){
    await writeFile(join(directory,name+".initial"),await readFile(join(directory,name)),{flag:"wx"});
  }
  await writeFile(join(directory,"apply-local-PREPARED-ONLY.sql"),apply);
  await writeFile(join(directory,"sync-plan.json"),JSON.stringify(plan,null,2));
  await writeFile(join(directory,"release-candidate.json"),JSON.stringify(candidate,null,2));
  await writeFile(join(directory,"comparison-report.json"),JSON.stringify(report,null,2));
  manifest.files.push({name:"comparison-report.json"});
  for(const entry of manifest.files){const bytes=await readFile(join(directory,entry.name));entry.bytes=bytes.length;entry.sha256=hash(bytes);}
  manifest.offlineReview=report.offlineReview;
  await writeFile(join(directory,"manifest.json"),JSON.stringify(manifest,null,2));
  await writeFile(join(directory,"manifest.sha256"),hash(await readFile(join(directory,"manifest.json")))+"\n",{flag:"wx"});
  await writeFile(join(root,"Private","final-sync-last.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({ok:true,directory,remainingBlockers:remaining,offlineReview:report.offlineReview,productionBase:candidate.productionBase,applied:false}));
}catch{console.error("OFFLINE_SNAPSHOT_REVIEW_STOPPED_NO_DATABASE_CONNECTIONS");process.exitCode=1;}
