// Private stdout is consumed by stage-existing-vercel-config.ps1, never shown in a terminal.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const projectRoot=fileURLToPath(new URL("../",import.meta.url));
const authKeys=["NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY"];
const connectionKeys=["DATA_BACKEND","DATA_API_URL","DATA_API_SECRET","MEDIA_SERVER_URL","MEDIA_PUBLIC_URL","MEDIA_SERVER_SECRET","MEDIA_ALLOWED_ORIGINS","MEDIA_UPLOADS_ENABLED","MEDIA_VIDEOS_ENABLED"];
const report={checkedAt:new Date().toISOString(),vercelReadOnly:true,credentialsCreated:false,credentialsReplaced:false};
let phase="local-link";
try {
  const link=JSON.parse(await readFile(join(projectRoot,".vercel","project.json"),"utf8"));
  const auth=JSON.parse(await readFile(join(projectRoot,".vercel","auth","auth.json"),"utf8"));
  if(!link.projectId||!link.orgId||link.projectName!=="motoclubjujuy"||!auth.token)throw Object.assign(new Error(),{code:"EXISTING_VERCEL_ACCESS_MISSING"});
  const query=`teamId=${encodeURIComponent(link.orgId)}`;
  async function get(path) {
    const response=await fetch(`https://api.vercel.com${path}`,{headers:{Authorization:`Bearer ${auth.token}`},redirect:"error",signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Object.assign(new Error(),{code:`VERCEL_HTTP_${response.status}`});
    return response.json();
  }
  phase="verify-project";
  const project=await get(`/v9/projects/${encodeURIComponent(link.projectId)}?${query}`);
  if(project.id!==link.projectId||project.name!==link.projectName)throw Object.assign(new Error(),{code:"VERCEL_PROJECT_MISMATCH"});
  phase="production-env-metadata";
  const response=await get(`/v10/projects/${encodeURIComponent(link.projectId)}/env?${query}`);
  const production=(response.envs||[]).filter((entry)=>Array.isArray(entry.target)&&entry.target.includes("production")&&!entry.gitBranch);
  const values={},inventory={};
  for(const key of [...authKeys,...connectionKeys]) {
    const entries=production.filter((entry)=>entry.key===key);
    if(!entries.length){inventory[key]={state:"missing"};continue;}
    if(entries.length!==1)throw Object.assign(new Error(),{code:"AMBIGUOUS_PRODUCTION_VARIABLE"});
    const entry=entries[0];
    phase=`read-${key}`;
    try {
      const variable=await get(`/v1/projects/${encodeURIComponent(link.projectId)}/env/${encodeURIComponent(entry.id)}?${query}`);
      if(typeof variable.value!=="string"||!variable.value){inventory[key]={state:"unavailable",type:entry.type};continue;}
      values[key]=variable.value;inventory[key]={state:"read",type:entry.type};
    } catch(error) {
      inventory[key]={state:"unavailable",type:entry.type,code:/^VERCEL_HTTP_\d+$/.test(error.code||"")?error.code:"VALUE_NOT_READABLE"};
    }
  }
  const missing=authKeys.filter((key)=>!values[key]);
  report.projectVerified=true;report.authLocated=authKeys.filter((key)=>Boolean(values[key]));report.authMissing=missing;
  report.inventory=inventory;report.ok=missing.length===0;
  process.stdout.write(JSON.stringify({values,report}));
} catch(error) {
  report.ok=false;report.error={phase,code:/^[A-Z0-9_]{2,100}$/.test(error?.code||"")?error.code:"EXISTING_CONFIGURATION_UNAVAILABLE"};
  process.stdout.write(JSON.stringify({values:{},report}));process.exitCode=1;
}
