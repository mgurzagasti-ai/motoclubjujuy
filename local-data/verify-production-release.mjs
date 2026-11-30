import { readFile,writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const digest=(bytes)=>createHash("sha256").update(bytes).digest("hex");
const fail=(code)=>Object.assign(new Error(),{code});
export async function verifyProductionRelease({username,password}){
  const origin="https://motoclubjujuy.com.ar",media="https://media.motoclubjujuy.com.ar";
  const path=String.raw`C:\MotoClubData\Private\production-cutover-functional.json`;
  const report={startedAt:new Date().toISOString(),ok:false,checks:{},existingBusinessRowsChanged:false};
  const headers={Authorization:`Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`};
  let video;
  const request=async(url,options={})=>fetch(url,{...options,redirect:"error",signal:AbortSignal.timeout(45000)});
  const json=async(url,options,expected=200)=>{
    const response=await request(url,options),data=await response.json().catch(()=>null);
    if(response.status!==expected)throw fail(`FUNCTIONAL_HTTP_${response.status}`);
    return data;
  };
  try{
    const [home,adminPage,garage]=await Promise.all([request(origin),request(`${origin}/admin`),json(`${origin}/api/garage`)]);
    if(home.status!==200||adminPage.status!==200||!Array.isArray(garage.listings))throw fail("PUBLIC_OR_ADMIN_PAGE_FAILED");
    report.checks.publicPage=true;report.checks.adminPage=true;report.checks.garagePublic=true;
    const content=await json(`${origin}/api/public-data`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({table:"site_content",operation:"select",columns:"slug,updated_at",filters:[{op:"eq",column:"slug",value:"main"}],orders:[],cardinality:"maybeSingle"})});
    if(content.error||content.data?.slug!=="main")throw fail("POSTGRES_PUBLIC_READ_FAILED");
    report.checks.postgresPublicRead=true;
    const admin=await json(`${origin}/api/admin/content`,{headers});
    if(admin.error||!admin.data?.updated_at)throw fail("ADMIN_POSTGRES_READ_FAILED");
    report.checks.adminAuthenticatedRead=true;
    const denied=await request(`${origin}/api/garage/mine`);
    const deniedVideo=await request(`${origin}/api/admin/videos`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
    if(denied.status!==401||deniedVideo.status!==401)throw fail("UNAUTHENTICATED_WRITE_NOT_REJECTED");
    report.checks.garageRequiresSession=true;report.checks.videoAdminRequired=true;
    const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ0AAAAASUVORK5CYII=","base64");
    const form=new FormData();form.set("file",new File([png],"validacion-produccion.png",{type:"image/png"}));form.set("title","Validacion tecnica del almacenamiento");
    const photo=await json(`${origin}/api/photos`,{method:"POST",headers,body:form});
    if(!photo.photo?.url?.startsWith(`${media}/media/`)||!/^local\/[a-f0-9-]{36}$/.test(photo.photo.publicId||""))throw fail("PHOTO_NOT_IN_WINDOWS_STORAGE");
    const recovered=await request(photo.photo.url);
    if(recovered.status!==200||digest(Buffer.from(await recovered.arrayBuffer()))!==digest(png))throw fail("PHOTO_RECOVERY_FAILED");
    report.checks.photoUploadAndRecovery=true;report.photoStorageKey=photo.photo.publicId;
    const bytes=await readFile(".media-test-fixtures/flower.mp4");
    if(bytes.length>5*1024**2)throw fail("VIDEO_FIXTURE_TOO_LARGE");
    const reservation=await json(`${origin}/api/admin/videos`,{method:"POST",headers:{...headers,Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({title:"Validacion tecnica temporal",description:"Comprobacion del despliegue; se oculta al finalizar.",file:{type:"video/mp4",size:bytes.length}})},201);
    video=reservation.video;report.videoId=video.id;
    if(!reservation.upload?.url?.startsWith(`${media}/v1/direct/`))throw fail("VIDEO_DIRECT_UPLOAD_MISSING");
    const uploaded=await request(reservation.upload.url,{method:"PUT",headers:{Origin:origin,Authorization:`Bearer ${reservation.upload.token}`,"Content-Type":"video/mp4","Content-Length":String(bytes.length)},body:bytes});
    if(uploaded.status!==201)throw fail("DIRECT_VIDEO_UPLOAD_FAILED");
    const patch=async(body)=>json(`${origin}/api/admin/videos/${video.id}`,{method:"PATCH",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({...body,expectedRevision:video.revision})});
    video=(await patch({action:"complete"})).video;
    video=(await patch({published:true})).video;
    const catalog=await json(`${origin}/api/videos`);
    if(!catalog.videos?.some((entry)=>entry.id===video.id))throw fail("PUBLISHED_VIDEO_NOT_VISIBLE");
    const videoRead=await request(video.video_url);
    if(videoRead.status!==200||digest(Buffer.from(await videoRead.arrayBuffer()))!==digest(bytes))throw fail("VIDEO_RECOVERY_FAILED");
    const range=await request(video.video_url,{headers:{Range:"bytes=0-31"}});
    if(range.status!==206||(await range.arrayBuffer()).byteLength!==32)throw fail("VIDEO_RANGE_FAILED");
    report.checks.videoDirectUploadAndRecovery=true;report.checks.videoPublishedOnly=true;report.checks.videoRange=true;
    report.ok=true;
  }catch(error){report.error=/^[A-Z0-9_]+$/.test(error.code||"")?error.code:"FUNCTIONAL_CHECK_FAILED";}
  finally{
    if(video){
      try{
        await json(`${origin}/api/admin/videos/${video.id}`,{method:"DELETE",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({expectedRevision:video.revision})});
        report.testVideoHidden=(await request(video.video_url)).status===404;
        if(!report.testVideoHidden)throw Error();
      }catch{report.ok=false;report.cleanupRequired=true;}
    }
    report.finishedAt=new Date().toISOString();
    await writeFile(path,JSON.stringify(report,null,2));
  }
  return report;
}
