$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$existingApi = @()
if (-not (Get-Service -Name 'MotoClubJujuyMediaAPI' -ErrorAction SilentlyContinue)) {
  $existingApi = @(Get-NetTCPConnection -State Listen -LocalPort 4310 -ErrorAction SilentlyContinue)
}
if ($existingApi.Count) {
  $dataRuntime = Join-Path $projectRoot '.data-api-runtime.json'
  $oldRuntime = Join-Path $projectRoot '.media-runtime.json'
  if (Test-Path -LiteralPath $dataRuntime) {
    $record = Get-Content -LiteralPath $dataRuntime -Raw | ConvertFrom-Json
    if ($existingApi.OwningProcess -contains [int]$record.pid) {
      & (Join-Path $PSScriptRoot 'stop-app-local.ps1') -Component Api
    } else { throw 'El proceso de 4310 no coincide con el registro; no se detuvo nada.' }
  } elseif (Test-Path -LiteralPath $oldRuntime) {
    $record = Get-Content -LiteralPath $oldRuntime -Raw | ConvertFrom-Json
    if ($existingApi.OwningProcess -contains [int]$record.pid) {
      & (Join-Path $projectRoot 'media-server\stop-local.ps1')
    } else { throw 'El proceso multimedia de 4310 no coincide; no se detuvo nada.' }
  } else { throw 'El puerto 4310 esta ocupado por un proceso sin registro; no se detuvo nada.' }
}
& (Join-Path $PSScriptRoot 'start-app-local.ps1') -Component Api
if (-not (Get-NetTCPConnection -State Listen -LocalPort 3005 -ErrorAction SilentlyContinue)) {
  & (Join-Path $PSScriptRoot 'start-app-local.ps1') -Component Web -Backend postgres
} else { Write-Output 'El puerto 3005 ya estaba ocupado. No se reinicio ni duplico ese proceso; usar el nuevo lanzador para cambiar su entorno.' }
