import { readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { readServiceEnvironment } from "./service-environment.mjs";
import { signUpload, sha256, FILE_PATTERN } from "./protocol.mjs";
import { signData } from "../data-server/protocol.mjs";

const serviceRoot=String.raw`C:\MotoClubData\MediaAPI`;
const report={startedAt:new Date().toISOString(),databaseWrites:false,checks:[],ok:false};
let stored,expectedHash,tag,environment;
const fail=(code)=>Object.assign(new Error(),{code});
const checked=(name)=>report.checks.push(name);
const request=(url,options={})=>fetch(url,{...options,redirect:"error",signal:AbortSignal.timeout(20000)});
async function removeOwnProbe() {
  if(!stored)return;
  const url=new URL(stored.url),match=FILE_PATTERN.exec(url.pathname.slice("/media/".length));
  if(!match||url.origin!==environment.MEDIA_PUBLIC_URL||stored.sha256!==expectedHash)throw fail("PROBE_CLEANUP_REFUSED");
  const metadataPath=join(environment.MEDIA_ROOT,"metadata",`${match[1]}.json`);
  const metadata=JSON.parse(await readFile(metadataPath,"utf8"));
  if(metadata.id!==match[1]||metadata.title!==tag||metadata.sha256!==expectedHash||metadata.scope!=="admin")throw fail("PROBE_CLEANUP_REFUSED");
  const file=join(environment.MEDIA_ROOT,"files",match[0]);
  if(sha256(await readFile(file))!==expectedHash)throw fail("PROBE_CLEANUP_REFUSED");
  await unlink(file);await unlink(metadataPath);report.ownProbeRemoved=true;
}
try {
  await writeFile(join(serviceRoot,"verification-started.json"),JSON.stringify({startedAt:report.startedAt}),{flag:"wx"});
  environment=readServiceEnvironment().environment;
  const origin=environment.MEDIA_PUBLIC_URL;
  const health=await request(`${origin}/health`);
  if(health.status!==200||(await health.json()).ok!==true)throw fail("HTTPS_HEALTH_FAILED");
  checked("HTTPS y salud API: 200, certificado validado por el cliente");
  const direct=`${origin}/v1/direct/${randomUUID()}`;
  const cors=await request(direct,{method:"OPTIONS",headers:{Origin:environment.MEDIA_ALLOWED_ORIGINS,"Access-Control-Request-Method":"PUT","Access-Control-Request-Headers":"authorization,content-type"}});
  if(cors.status!==204||cors.headers.get("access-control-allow-origin")!==environment.MEDIA_ALLOWED_ORIGINS)throw fail("CORS_ALLOWED_ORIGIN_FAILED");
  const blocked=await request(direct,{method:"OPTIONS",headers:{Origin:"https://example.invalid","Access-Control-Request-Method":"PUT"}});
  if(blocked.status!==403||blocked.headers.has("access-control-allow-origin"))throw fail("CORS_UNAUTHORIZED_ORIGIN_ACCEPTED");
  const noTicket=await request(direct,{method:"PUT",headers:{Origin:environment.MEDIA_ALLOWED_ORIGINS,"Content-Type":"video/mp4"},body:Buffer.alloc(0)});
  if(noTicket.status!==401)throw fail("UNAUTHORIZED_VIDEO_UPLOAD_ACCEPTED");
  checked("CORS solo web autorizada; origen ajeno y carga sin ticket rechazados");
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmVIAAAAASUVORK5CYII=","base64");
  tag=`service-verification-${randomUUID()}`;expectedHash=sha256(png);
  const unsigned=await request(`${origin}/v1/uploads`,{method:"POST",headers:{"Content-Type":"image/png"},body:png});
  if(unsigned.status!==401)throw fail("UNSIGNED_PHOTO_UPLOAD_ACCEPTED");
  const uploaded=await request(`${environment.MEDIA_SERVER_URL}/v1/uploads`,{method:"POST",headers:signUpload(environment.MEDIA_SERVER_SECRET,png,"image/png",{scope:"admin",title:tag}),body:png});
  if(uploaded.status!==201)throw fail("SIGNED_PHOTO_UPLOAD_FAILED");
  stored=await uploaded.json();
  if(stored.sha256!==expectedHash||!stored.url.startsWith(`${origin}/media/`))throw fail("PUBLIC_PHOTO_REFERENCE_INVALID");
  const downloaded=await request(stored.url);
  if(downloaded.status!==200||sha256(Buffer.from(await downloaded.arrayBuffer()))!==expectedHash)throw fail("PHOTO_RECOVERY_MISMATCH");
  checked("Foto firmada guardada y recuperada por HTTPS con SHA256 identico; carga sin firma denegada");
  const body=Buffer.from(JSON.stringify({actor:{type:"public"},plan:{table:"site_content",operation:"select",columns:"slug",filters:[{op:"eq",column:"slug",value:"main"}],orders:[],cardinality:"single"}}));
  const response=await request(`${origin}/v1/data`,{method:"POST",headers:signData(environment.DATA_API_SECRET,body),body});
  const state=await response.json();
  if(response.status!==200||state.error||state.data?.slug!=="main")throw fail("POSTGRES_READ_VIA_SERVICE_FAILED");
  checked("Lectura PostgreSQL por API firmada con rol de ejecucion; sin escrituras");
  await removeOwnProbe();
  report.ok=true;
} catch(error) {
  report.error={code:/^[A-Z0-9_]{2,80}$/.test(error?.code||"")?error.code:"SERVICE_VERIFICATION_FAILED"};
  try{await removeOwnProbe();}catch{report.probeCleanupPending=true;}
  process.exitCode=1;
} finally {
  report.finishedAt=new Date().toISOString();
  await writeFile(join(serviceRoot,"verification-result.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
}
