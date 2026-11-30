// Invoked with redirected stdout by the elevated installer, never as a console command.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "node:process";
import { join } from "node:path";

let phase="load-environment";
try {
  const project=fileURLToPath(new URL("../",import.meta.url));
  const require=createRequire(import.meta.url);
  require("@next/env").loadEnvConfig(project,true,{info(){},error(){}});
  loadEnvFile(join(project,".env.media.local"));
  if(process.argv.includes("--status")) {
    const names=["MEDIA_SERVER_SECRET","NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY"];
    process.stdout.write(JSON.stringify(Object.fromEntries(names.map((name)=>[name,Boolean(process.env[name])]))));
    process.exit(0);
  }
  phase="read-private-pipe";
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const credentials=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  const keys=["MEDIA_SERVER_SECRET","MEDIA_QUOTA_BYTES","MEDIA_MAX_VIDEO_BYTES","MEDIA_MAX_PHOTO_BYTES","MEDIA_MIN_FREE_BYTES",
    "MEDIA_MAX_CONCURRENT_UPLOADS","MEDIA_UPLOAD_TIMEOUT_MS","NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY"];
  const environment=Object.fromEntries(keys.filter((key)=>process.env[key]).map((key)=>[key,process.env[key]]));
  Object.assign(environment,{MEDIA_ROOT:String.raw`C:\MotoClubMedia`,MEDIA_HOST:"127.0.0.1",MEDIA_PORT:"4310",
    MEDIA_PUBLIC_URL:"https://media.motoclubjujuy.com.ar",MEDIA_SERVER_URL:"https://media.motoclubjujuy.com.ar",
    MEDIA_ALLOWED_ORIGINS:"https://motoclubjujuy.com.ar",DATA_API_ENABLED:"true",DATA_BACKEND:"postgres",
    DATA_API_SECRET:credentials.dataSecret,MCJ_PG_RUNTIME_PASSWORD:credentials.runtimePassword,NODE_ENV:"production"});
  phase="validate-existing-configuration";
  if(!/^[a-f0-9]{64}$/i.test(environment.MEDIA_SERVER_SECRET||"")||!/^[a-f0-9]{64}$/i.test(environment.DATA_API_SECRET||"")||
    !environment.MCJ_PG_RUNTIME_PASSWORD)throw new Error();
  process.stdout.write(JSON.stringify({version:1,service:"MotoClubJujuyMediaAPI",environment}));
} catch(error) {process.stderr.write(JSON.stringify({code:"SERVICE_SOURCE_CONFIG_INVALID",phase,cause:/^[A-Z0-9_]{2,80}$/.test(error?.code||"")?error.code:undefined}));process.exitCode=1;}
