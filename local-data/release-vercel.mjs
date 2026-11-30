// Release operator. Secret values remain in memory; CLI output is never printed.
import { readFile,writeFile,mkdir } from "node:fs/promises";
import { join,resolve } from "node:path";
import { parseEnv } from "node:util";
import { spawn } from "node:child_process";
import { verifyProductionRelease } from "./verify-production-release.mjs";
const root=process.cwd(),privateRoot=String.raw`C:\MotoClubData\Private`;
const statePath=join(privateRoot,"production-cutover-vercel.json");
const mode=process.argv[2]||"inspect";
const fail=(code)=>Object.assign(new Error(),{code});
const readJson=async(path)=>JSON.parse(await readFile(path,"utf8"));
let state={};
async function cli(args){
  const exe=resolve(".vercel/cli/node_modules/@vercel/vc-native-win32-x64/bin/vercel.exe");
  return new Promise((resolveResult)=>{
    const child=spawn(exe,[...args,"--global-config",resolve(".vercel/auth"),"--no-color","--non-interactive"],{windowsHide:true,stdio:["ignore","pipe","pipe"],env:{...process.env,NO_COLOR:"1",VERCEL_TELEMETRY_DISABLED:"1"}});
    const out=[],err=[];child.stdout.on("data",(b)=>out.push(b));child.stderr.on("data",(b)=>err.push(b));
    child.on("error",()=>resolveResult({code:1,out:"",err:"CLI_START_FAILED"}));
    child.on("close",(code)=>resolveResult({code,out:Buffer.concat(out).toString("utf8"),err:Buffer.concat(err).toString("utf8")}));
  });
}
try{
  await mkdir(privateRoot,{recursive:true});
  try{state=await readJson(statePath);}catch{}
  const link=await readJson(resolve(".vercel/project.json"));
  if(link.projectId!=="prj_7zHVV2uALKgetpRAmVRfnhPHljFd"||link.orgId!=="team_DyQdC0tffZbIFlDEomuPQxmn")throw fail("ORIGINAL_PROJECT_REQUIRED");
  let auth=await readJson(resolve(".vercel/auth/auth.json"));
  const query=`teamId=${encodeURIComponent(link.orgId)}`;
  async function api(path,method="GET",body){
    const response=await fetch(`https://api.vercel.com${path}${path.includes("?")?"&":"?"}${query}`,{method,headers:{Authorization:`Bearer ${auth.token}`,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,redirect:"error",signal:AbortSignal.timeout(30000)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw fail(`VERCEL_${method}_${response.status}`);
    return result;
  }
  let project;
  try{project=await api(`/v9/projects/${link.projectId}`);}catch(error){
    if(!["VERCEL_GET_403","VERCEL_GET_401"].includes(error.code))throw error;
    const renewed=await cli(["whoami"]);
    if(renewed.code!==0)throw fail("EXISTING_VERCEL_SESSION_RENEWAL_FAILED");
    auth=await readJson(resolve(".vercel/auth/auth.json"));project=await api(`/v9/projects/${link.projectId}`);
  }
  if(project.id!==link.projectId||project.name!=="motoclubjujuy")throw fail("PROJECT_MISMATCH");
  const variables=await api(`/v10/projects/${link.projectId}/env`);
  const entries=(variables.envs||[]).filter((item)=>item.target?.includes("production")&&!item.gitBranch);
  const keys=["DATA_BACKEND","DATA_API_URL","DATA_API_SECRET","MEDIA_SERVER_URL","MEDIA_PUBLIC_URL","MEDIA_SERVER_SECRET","MEDIA_ALLOWED_ORIGINS","MEDIA_UPLOADS_ENABLED","MEDIA_VIDEOS_ENABLED","NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","ADMIN_USERNAME","ADMIN_PASSWORD"];
  const missing=keys.filter((key)=>entries.filter((entry)=>entry.key===key).length!==1);
  if(missing.length){console.log(JSON.stringify({ok:false,missing}));throw fail("REQUIRED_PRODUCTION_VARIABLES_MISSING");}
  const localEnvironment={};
  const inventory=[];
  for(const file of [".env.local",".env.media.local",".env.development.local"]){
    try{const env=parseEnv(await readFile(file,"utf8"));inventory.push({file,present:keys.filter((key)=>Boolean(env[key])&&!/^\[.*\]$/.test(env[key]))});
      if(file!==".env.development.local")for(const [key,value]of Object.entries(env))if(value&&!/^\[.*\]$/.test(value))localEnvironment[key]=value;
    }catch{}
  }
  if(!state.previousDeployment){
    state.previousDeployment={id:project.targets?.production?.id,url:project.targets?.production?.url,commit:project.targets?.production?.meta?.githubCommitSha};
    state.createdAt=new Date().toISOString();state.project=link.projectId;
    state.originalFlagEntries=entries.filter((entry)=>["DATA_BACKEND","MEDIA_UPLOADS_ENABLED","MEDIA_VIDEOS_ENABLED"].includes(entry.key)).map(({id,key,type,target})=>({id,key,type,target}));
  }
  if(mode==="inspect"){
    console.log(JSON.stringify({ok:true,project:project.name,production:state.previousDeployment,localInventory:inventory,productionKeysPresent:keys,gitLinked:Boolean(project.link),autoAssignCustomDomains:project.autoAssignCustomDomains}));
  }else if(mode==="credentials-ready"){
    const available=[];
    for(const key of ["ADMIN_USERNAME","ADMIN_PASSWORD"]){
      const entry=entries.find((item)=>item.key===key);
      try{const value=await api(`/v1/projects/${link.projectId}/env/${entry.id}`);if(typeof value.value==="string"&&value.value&&!/^\[.*\]$/.test(value.value))available.push(key);}catch{}
    }
    if(available.length!==2)throw fail("EXISTING_ADMIN_VALUES_NOT_READABLE_FOR_FUNCTIONAL_CHECK");
    state.existingAdminValuesReadable=true;console.log(JSON.stringify({ok:true,existingAdminCredentialsAvailable:true,valuesDisplayed:false}));
  }else if(mode==="stage"||mode==="stage-enabled"){
    if(state.stagedDeployment)throw fail("STAGED_DEPLOYMENT_ALREADY_EXISTS");
    if(mode==="stage-enabled"&&!state.flagsEnabledAt)throw fail("FLAGS_NOT_ENABLED");
    const enabled=mode==="stage-enabled"?"true":"false";
    const result=await cli(["deploy",resolve(".vercel/release-source"),"--prod","--skip-domain","--yes","--env","DATA_BACKEND=postgres","--env",`MEDIA_UPLOADS_ENABLED=${enabled}`,"--env",`MEDIA_VIDEOS_ENABLED=${enabled}`,"--build-env","DATA_BACKEND=postgres","--build-env",`MEDIA_UPLOADS_ENABLED=${enabled}`,"--build-env",`MEDIA_VIDEOS_ENABLED=${enabled}`]);
    const urls=[...result.out.matchAll(/https:\/\/[a-z0-9-]+\.vercel\.app/gi)].map((m)=>m[0]);
    if(result.code!==0||!urls.length){
      // Only code diagnostics, never full logs or environment-bearing output.
      state.buildFailure={at:new Date().toISOString(),code:result.code,diagnostics:result.err.split(/\r?\n/).filter((line)=>/Type error:|Module not found|Failed to compile|Error:|\.tsx?:\d|\.tsx?\(/.test(line)).map((line)=>line.replace(/(?:eyJ|sb_secret_)[A-Za-z0-9._-]+/g,"[REDACTED]")).slice(-12)};
      await writeFile(statePath,JSON.stringify(state,null,2));
      console.log(JSON.stringify({ok:false,phase:"stage",diagnostics:state.buildFailure.diagnostics}));throw fail("STAGED_BUILD_FAILED");
    }
    const deployment=await api(`/v13/deployments/${encodeURIComponent(new URL(urls.at(-1)).host)}`);
    state.stagedDeployment={id:deployment.id,url:deployment.url,state:deployment.readyState};
    console.log(JSON.stringify({ok:true,staged:state.stagedDeployment,productionUnchanged:true}));
  }else if(mode==="enable"){
    if(!state.connectionValidated)throw fail("POSTGRES_CONNECTION_VALIDATION_REQUIRED");
    for(const [key,value]of Object.entries({DATA_BACKEND:"postgres",MEDIA_UPLOADS_ENABLED:"true",MEDIA_VIDEOS_ENABLED:"true"})){
      const entry=entries.find((item)=>item.key===key);
      if(entry.target.length!==1)throw fail("PRODUCTION_ONLY_VARIABLE_REQUIRED");
      await api(`/v9/projects/${link.projectId}/env/${entry.id}`,"PATCH",{value,type:entry.type});
    }
    state.flagsEnabledAt=new Date().toISOString();console.log(JSON.stringify({ok:true,productionVariablesUpdated:["DATA_BACKEND","MEDIA_UPLOADS_ENABLED","MEDIA_VIDEOS_ENABLED"]}));
  }else if(mode==="mark-connection-validated"){
    // Requires the separate signed API check receipt, not a manual assertion.
    const receipt=await readJson(join(privateRoot,"production-cutover-connection.json"));
    if(!receipt.ok||!receipt.postgresRead||!receipt.supabaseAuthConfigured)throw fail("CONNECTION_RECEIPT_REQUIRED");
    state.connectionValidated=receipt.checkedAt;console.log(JSON.stringify({ok:true,connectionValidated:true}));
  }else if(mode==="promote"||mode==="rollback"){
    const id=mode==="rollback"?state.previousDeployment?.id:state.stagedDeployment?.id;
    if(!id)throw fail("DEPLOYMENT_ID_MISSING");
    const result=await cli([mode==="rollback"?"rollback":"promote",id,"--yes"]);
    if(result.code!==0)throw fail("PROMOTION_OR_ROLLBACK_FAILED");
    state[mode==="rollback"?"rolledBackAt":"promotedAt"]=new Date().toISOString();console.log(JSON.stringify({ok:true,action:mode,deployment:id}));
  }else if(mode==="verify-public"){
    if(!state.promotedAt||state.functionalCheckAt)throw fail("RELEASE_VERIFICATION_STATE_INVALID");
    const script="$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString ([IO.File]::ReadAllText('C:\\MotoClubData\\Private\\release-admin-existing.dpapi')); $p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try {[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p))} finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p);$s.Dispose()}";
    const credentials=await new Promise((resolveResult,reject)=>{
      const child=spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
      const chunks=[];child.stdout.on("data",(b)=>chunks.push(b));child.stderr.on("data",()=>{});
      child.on("error",()=>reject(fail("EXISTING_ADMIN_CREDENTIAL_INPUT_MISSING")));
      child.on("close",(code)=>{const bytes=Buffer.concat(chunks);try{if(code!==0)throw Error();resolveResult(JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/,"")));}catch{reject(fail("EXISTING_ADMIN_CREDENTIAL_INPUT_MISSING"));}finally{bytes.fill(0);for(const chunk of chunks)chunk.fill(0);}});
    });
    const result=await verifyProductionRelease(credentials);credentials.username="";credentials.password="";
    state.functionalCheckAt=result.finishedAt;state.functionalCheckOk=result.ok;
    await writeFile(statePath,JSON.stringify(state,null,2));console.log(JSON.stringify(result));
    if(!result.ok)throw fail("CRITICAL_FUNCTIONAL_CHECK_FAILED");
  }else throw fail("UNKNOWN_RELEASE_ACTION");
  await writeFile(statePath,JSON.stringify(state,null,2));
}catch(error){console.error(JSON.stringify({ok:false,code:/^[A-Z0-9_]+$/.test(error.code||"")?error.code:"RELEASE_ACTION_FAILED"}));process.exitCode=1;}
