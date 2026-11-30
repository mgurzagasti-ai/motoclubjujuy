$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$service = Get-Service -Name 'MotoClubJujuyMediaAPI' -ErrorAction SilentlyContinue
if ($service) {
  if ($service.Status -ne 'Running') { Start-Service -Name $service.Name }
  Write-Output 'API administrada por MotoClubJujuyMediaAPI. No se creo un proceso manual.'
  return
}
$nodePath = 'C:\Program Files\nodejs\node.exe'
$pidFile = Join-Path $projectRoot '.media-runtime.json'
$listener = Get-NetTCPConnection -State Listen -LocalPort 4310 -ErrorAction SilentlyContinue
if ($listener) { throw 'El puerto 4310 ya está ocupado. No se inició otro proceso.' }
$child = Start-Process -FilePath $nodePath -ArgumentList '--env-file=.env.media.local', 'media-server/server.mjs' -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $projectRoot 'media-local.log') -RedirectStandardError (Join-Path $projectRoot 'media-local-error.log')
@{ pid = $child.Id; script = (Join-Path $PSScriptRoot 'server.mjs'); started = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $pidFile -Encoding UTF8
Start-Sleep -Milliseconds 700
if ($child.HasExited) { throw 'La API finalizó al iniciar. Consultar media-local-error.log.' }
Write-Output ('API iniciada manualmente en 127.0.0.1:4310. PID ' + $child.Id + '. No se configuró arranque automático.')
