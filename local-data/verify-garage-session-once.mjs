import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { readServiceEnvironment } from "../media-server/service-environment.mjs";
import { signData } from "../data-server/protocol.mjs";

const root=String.raw`C:\MotoClubData\MediaAPI`;
const report={startedAt:new Date().toISOString(),newSessionCreated:false,credentialsCreated:false,databaseWrites:false,supabaseWrites:false,ok:false};
const fail=(code)=>Object.assign(new Error(),{code});
try {
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));for(const chunk of chunks)chunk.fill(0);
  const token=payload.accessToken;
  if(typeof token!=="string"||token.length>8192)throw fail("EXISTING_SESSION_MISSING");
  const claims=JSON.parse(Buffer.from(token.split(".")[1],"base64url").toString("utf8"));
  const env=readServiceEnvironment().environment;
  if(claims.role!=="authenticated"||claims.iss!==`${env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/,"")}/auth/v1`||!claims.sub||claims.exp*1000<=Date.now()+60000)throw fail("EXISTING_SESSION_NOT_READY");
  await writeFile(join(root,"garage-auth-verification-started.json"),JSON.stringify({startedAt:report.startedAt}),{flag:"wx"});
  // Validate the existing server key with a read of this same real user only.
  const authAdmin=createClient(env.NEXT_PUBLIC_SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const adminRead=await authAdmin.auth.admin.getUserById(claims.sub);
  if(adminRead.error||adminRead.data?.user?.id!==claims.sub)throw fail("EXISTING_SERVICE_ROLE_NOT_ACCEPTED");
  report.existingServiceRoleAccepted=true;
  const plan={table:"garage_members",operation:"select",columns:"user_id,status",filters:[],orders:[],cardinality:"many"};
  const bytes=Buffer.from(JSON.stringify({actor:{type:"member",token},plan}));
  const response=await fetch(`${env.MEDIA_SERVER_URL}/v1/data`,{method:"POST",headers:signData(env.DATA_API_SECRET,bytes),body:bytes,redirect:"error",signal:AbortSignal.timeout(20000)});
  const result=await response.json();
  if(response.status!==200||result.error||!Array.isArray(result.data))throw fail("REAL_GARAGE_SESSION_REJECTED");
  if(result.data.length>1||result.data.some((row)=>row.user_id!==claims.sub))throw fail("GARAGE_RLS_OWNERSHIP_MISMATCH");
  report.supabaseSessionValidated=true;report.postgresAuthenticatedRead=true;report.rlsOwnRecordsOnly=true;
  report.visibleMemberships=result.data.length;report.membershipStatus=result.data[0]?.status??"none";
  report.garageApproved=result.data[0]?.status==="approved";
  report.readOnlyTransaction=true;report.ok=true;
} catch(error) {
  report.error={code:/^[A-Z0-9_]{2,90}$/.test(error?.code||"")?error.code:"GARAGE_SESSION_VERIFICATION_FAILED"};
  process.exitCode=1;
} finally {
  report.finishedAt=new Date().toISOString();
  await writeFile(join(root,"garage-auth-verification.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
}
