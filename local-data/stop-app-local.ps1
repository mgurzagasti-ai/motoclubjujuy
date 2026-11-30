param([ValidateSet('Api','Web')][string]$Component = 'Api')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
if ($Component -eq 'Api') {
  $service = Get-Service -Name 'MotoClubJujuyMediaAPI' -ErrorAction SilentlyContinue
  if ($service) {
    if ($service.Status -ne 'Stopped') { Stop-Service -Name $service.Name }
    Write-Output 'Servicio API detenido. Datos y archivos conservados; el inicio automatico sigue configurado.'
    return
  }
}
$name = $Component.ToLowerInvariant()
$record = Get-Content -LiteralPath (Join-Path $projectRoot ('.data-' + $name + '-runtime.json')) -Raw | ConvertFrom-Json
$processRecord = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$record.pid)
if (-not $processRecord) { Write-Output 'El componente ya esta detenido.'; exit 0 }
if ($processRecord.ExecutablePath -ne 'C:\Program Files\nodejs\node.exe' -or $processRecord.CommandLine -notmatch ('data-server[/\\]run-local\.mjs\s+' + $name) -or [Math]::Abs(($processRecord.CreationDate.ToUniversalTime()-[DateTime]::Parse($record.started).ToUniversalTime()).TotalSeconds) -gt 10) { throw 'El PID no coincide con el componente registrado; no se detuvo nada.' }
if ($Component -eq 'Web') {
  # Only descendants of this recorded development launcher may be stopped.
  function Stop-RecordedDescendants([int]$parentId) {
    $children = @(Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $parentId))
    foreach ($child in $children) {
      Stop-RecordedDescendants -parentId ([int]$child.ProcessId)
      Stop-Process -Id ([int]$child.ProcessId) -ErrorAction SilentlyContinue
    }
  }
  Stop-RecordedDescendants -parentId ([int]$record.pid)
}
Stop-Process -Id ([int]$record.pid)
Write-Output ($Component + ' detenido. PostgreSQL y los archivos se conservan.')
