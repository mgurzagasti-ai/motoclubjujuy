import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function readServiceEnvironment() {
  const helper=fileURLToPath(new URL("./service-secrets.ps1",import.meta.url)).replaceAll("'","''");
  const script=`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); . '${helper}'; $c=Read-MediaServiceConfiguration; @{configuration=$c;identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Depth 5 -Compress`;
  const child=spawnSync(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-Command",script],{windowsHide:true,maxBuffer:131072});
  try {
    if(child.status!==0)throw new Error();
    const result=JSON.parse(child.stdout.toString("utf8").replace(/^\uFEFF/,""));
    const config=result.configuration;
    if(config?.version!==1||config.service!=="MotoClubJujuyMediaAPI"||!config.environment)throw new Error();
    const env=config.environment;
    if(env.MEDIA_ROOT!==String.raw`C:\MotoClubMedia`||env.MEDIA_HOST!=="127.0.0.1"||env.MEDIA_PORT!=="4310"||
      env.MEDIA_SERVER_URL!=="https://media.motoclubjujuy.com.ar"||env.MEDIA_PUBLIC_URL!==env.MEDIA_SERVER_URL||
      env.MEDIA_ALLOWED_ORIGINS!=="https://motoclubjujuy.com.ar"||env.DATA_API_ENABLED!=="true"||
      !/^[a-f0-9]{64}$/i.test(env.MEDIA_SERVER_SECRET||"")||!/^[a-f0-9]{64}$/i.test(env.DATA_API_SECRET||"")||!env.MCJ_PG_RUNTIME_PASSWORD)throw new Error();
    return {environment:env,identity:result.identity};
  } catch {throw Object.assign(new Error("No se pudo abrir la configuracion protegida del servicio."),{code:"SERVICE_CONFIG_UNAVAILABLE"});}
  finally {child.stdout?.fill(0);child.stderr?.fill(0);}
}
