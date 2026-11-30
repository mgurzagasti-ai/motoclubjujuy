import { readFile,writeFile } from "node:fs/promises";
import { signData } from "../data-server/protocol.mjs";
const privateRoot=String.raw`C:\MotoClubData\Private`;
const report={checkedAt:new Date().toISOString(),ok:false,postgresRead:false,supabaseAuthConfigured:false,writes:0};
try{
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const {secret}=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  const plan={table:"site_content",operation:"select",columns:"slug,updated_at",filters:[{op:"eq",column:"slug",value:"main"}],orders:[],cardinality:"maybeSingle"};
  const body=Buffer.from(JSON.stringify({actor:{type:"public"},plan}));
  const response=await fetch("https://media.motoclubjujuy.com.ar/v1/data",{method:"POST",headers:signData(secret,body),body,redirect:"error",signal:AbortSignal.timeout(20000)});
  const result=await response.json();
  if(response.status!==200||result.error||result.data?.slug!=="main")throw Error();
  report.postgresRead=true;
  const memberBody=Buffer.from(JSON.stringify({actor:{type:"member",token:"invalid-cutover-session"},plan:{table:"garage_members",operation:"select",columns:"user_id,status",filters:[],orders:[],cardinality:"many"}}));
  const denied=await fetch("https://media.motoclubjujuy.com.ar/v1/data",{method:"POST",headers:signData(secret,memberBody),body:memberBody,redirect:"error",signal:AbortSignal.timeout(20000)});
  if(denied.status!==401)throw Error();
  report.invalidGarageSessionRejected=true;
  const previous=JSON.parse(await readFile(String.raw`C:\MotoClubData\MediaAPI\garage-auth-verification.json`,"utf8"));
  report.supabaseAuthConfigured=previous.ok&&previous.supabaseSessionValidated&&previous.rlsOwnRecordsOnly;
  report.priorRealSessionVerifiedAt=previous.finishedAt;
  if(!report.supabaseAuthConfigured)throw Error();
  report.ok=true;
}catch{report.error="CUTOVER_CONNECTION_NOT_VALIDATED";process.exitCode=1;}
await writeFile(`${privateRoot}\\production-cutover-connection.json`,JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
