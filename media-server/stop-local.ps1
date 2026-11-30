$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$service = Get-Service -Name 'MotoClubJujuyMediaAPI' -ErrorAction SilentlyContinue
if ($service) {
  if ($service.Status -ne 'Stopped') { Stop-Service -Name $service.Name }
  Write-Output 'Servicio API detenido. Almacenamiento e inicio automatico conservados.'
  return
}
$pidFile = Join-Path $projectRoot '.media-runtime.json'
if (-not (Test-Path -LiteralPath $pidFile)) { throw 'No existe el registro de este proceso local.' }
$record = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
$processRecord = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$record.pid)
if (-not $processRecord) { Write-Output 'La API ya está detenida.'; exit 0 }
if ($processRecord.ExecutablePath -ne 'C:\Program Files\nodejs\node.exe' -or $processRecord.CommandLine -notmatch 'media-server[/\\]server\.mjs' -or [Math]::Abs(($processRecord.CreationDate.ToUniversalTime() - [DateTime]::Parse($record.started).ToUniversalTime()).TotalSeconds) -gt 10) { throw 'El PID no coincide con la API iniciada; no se detuvo ningún proceso.' }
Stop-Process -Id ([int]$record.pid)
Write-Output 'API multimedia detenida. Los archivos almacenados se conservan.'
