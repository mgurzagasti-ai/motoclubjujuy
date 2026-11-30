param(
  [ValidateSet('Api','Web')][string]$Component = 'Api',
  [ValidateSet('postgres','supabase')][string]$Backend = 'postgres'
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
if ($Component -eq 'Api') {
  $service = Get-Service -Name 'MotoClubJujuyMediaAPI' -ErrorAction SilentlyContinue
  if ($service) {
    if ($service.Status -ne 'Running') { Start-Service -Name $service.Name }
    Write-Output 'La API usa el servicio MotoClubJujuyMediaAPI. No se creo otro proceso.'
    return
  }
}
$port = if ($Component -eq 'Api') { 4310 } else { 3005 }
if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw ('El puerto ' + $port + ' ya esta ocupado; no se creo otro proceso.') }
$name = $Component.ToLowerInvariant()
$runtimeFile = Join-Path $projectRoot ('.data-' + $name + '-runtime.json')
$child = Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList 'data-server/run-local.mjs',$name,$Backend -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $projectRoot ('data-' + $name + '-local.log')) -RedirectStandardError (Join-Path $projectRoot ('data-' + $name + '-error.log'))
@{ pid=$child.Id; started=(Get-Date).ToUniversalTime().ToString('o'); component=$name; backend=$Backend } | ConvertTo-Json | Set-Content -LiteralPath $runtimeFile -Encoding UTF8
Start-Sleep -Milliseconds 800
if ($child.HasExited) { throw 'El componente termino al iniciar. Consultar el registro local sin publicar su contenido.' }
Write-Output ('Inicio manual de ' + $Component + ' solicitado en loopback:' + $port + ', backend ' + $Backend + '. Sin arranque automatico.')
