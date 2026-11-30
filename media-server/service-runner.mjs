import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readServiceEnvironment } from "./service-environment.mjs";

const runtimePath=join(String.raw`C:\MotoClubData\MediaAPI`,"logs","runtime.json");
const fatal=(error)=>{console.error(JSON.stringify({event:"media-service-failed",code:/^[A-Z0-9_]{2,80}$/.test(error?.code||"")?error.code:"SERVICE_START_FAILED"}));process.exit(1);};
process.on("uncaughtException",fatal);process.on("unhandledRejection",fatal);
try {
  const config=readServiceEnvironment();
  for(const [key,value] of Object.entries(config.environment))process.env[key]=String(value);
  const {createMediaServer}=await import("./server.mjs");
  const server=await createMediaServer();
  server.on("error",fatal);
  let stopping=false;
  const shutdown=()=>{if(stopping)return;stopping=true;server.close();server.closeIdleConnections();setTimeout(()=>process.exit(0),25000).unref();};
  process.on("SIGINT",shutdown);process.on("SIGTERM",shutdown);
  server.listen(4310,"127.0.0.1",async()=>{
    const status={pid:process.pid,startedAt:new Date().toISOString(),identity:config.identity,host:"127.0.0.1",port:4310,
      mediaRoot:process.env.MEDIA_ROOT,publicUrl:process.env.MEDIA_PUBLIC_URL,serverUrl:process.env.MEDIA_SERVER_URL,allowedOrigins:process.env.MEDIA_ALLOWED_ORIGINS};
    await writeFile(runtimePath,JSON.stringify(status),{flush:true});
    console.log(JSON.stringify({event:"media-service-ready",host:status.host,port:status.port,publicUrl:status.publicUrl}));
  });
} catch(error){fatal(error);}
