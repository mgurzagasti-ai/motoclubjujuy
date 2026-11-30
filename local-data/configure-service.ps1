param([Parameter(Mandatory=$true)][string]$RunId)
$ErrorActionPreference = 'Stop'
$serviceName = 'MotoClubJujuyPostgreSQL'
$root = 'C:\MotoClubData'
$data = Join-Path $root 'PostgreSQL'
$installation = Join-Path $root 'Tools\PostgreSQL18\pgsql'
$bin = Join-Path $installation 'bin'
$pgCtl = Join-Path $bin 'pg_ctl.exe'
$resultPath = Join-Path $root 'postgres-service-result.json'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$result = @{ runId=$RunId; serviceName=$serviceName; data=$data; ok=$false }

function Grant-ServicePath([string]$Path,[System.Security.Principal.SecurityIdentifier]$Sid,[string]$Rights,[bool]$Inherit) {
  $resolved = [System.IO.Path]::GetFullPath($Path)
  if (-not $resolved.StartsWith($root + '\',[StringComparison]::OrdinalIgnoreCase) -and $resolved -ne $root) { throw 'Destino NTFS fuera de PostgreSQL.' }
  if ((Get-Item -LiteralPath $resolved).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'No se cambian permisos de enlaces.' }
  $acl = Get-Acl -LiteralPath $resolved
  $flags = if ($Inherit) { 'ContainerInherit, ObjectInherit' } else { 'None' }
  $acl.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($Sid,$Rights,$flags,'None','Allow')))
  Set-Acl -LiteralPath $resolved -AclObject $acl
}

try {
  $principal = New-Object System.Security.Principal.WindowsPrincipal([System.Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'El registro del servicio requiere elevación UAC de Administrador.' }
  if ((Get-Content -LiteralPath (Join-Path $data 'PG_VERSION') -Raw).Trim() -ne '18') { throw 'Cluster distinto de PostgreSQL 18; no se modificó.' }
  if (-not (Test-Path -LiteralPath $pgCtl)) { throw 'No se encontró la instalación existente.' }
  $configFiles = @('postgresql.conf','pg_hba.conf','motoclub-local.conf')
  $originalHashes = @{}
  foreach ($file in $configFiles) { $originalHashes[$file] = (Get-FileHash -LiteralPath (Join-Path $data $file) -Algorithm SHA256).Hash }
  foreach ($directory in @($installation,$data,(Join-Path $root 'Logs\PostgreSQL'))) {
    foreach ($entry in Get-ChildItem -LiteralPath $directory -Recurse -Force) {
      if ($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Hay enlaces en la instalación; se requiere revisar sus destinos antes de conceder acceso al servicio.' }
    }
  }

  $services = @(Get-CimInstance Win32_Service)
  $matching = @($services | Where-Object { $_.PathName -and $_.PathName.Replace('/','\').IndexOf($data,[StringComparison]::OrdinalIgnoreCase) -ge 0 })
  if ($matching.Count -gt 1) { throw 'Hay más de un servicio asociado al cluster; no se creó otro.' }
  $sameName = $services | Where-Object { $_.Name -eq $serviceName }
  if ($sameName -and $matching.Count -eq 0) { throw 'El nombre propuesto pertenece a otro servicio; no se modificó.' }
  $created = $matching.Count -eq 0
  if ($created) {
    # Cuenta virtual administrada por Windows: no crea usuario SAM ni solicita contraseña.
    $registration = & $pgCtl register -N $serviceName -D $data -S demand -U ('NT SERVICE\' + $serviceName) -w -t 60 2>&1
    if ($LASTEXITCODE -ne 0) { throw ('No se pudo registrar el servicio: ' + ($registration -join ' ')) }
  } else {
    $serviceName = $matching[0].Name
    $result.serviceName = $serviceName
  }

  $service = Get-CimInstance Win32_Service -Filter ("Name='" + $serviceName.Replace("'","''") + "'")
  if ($service.PathName.Replace('/','\').IndexOf($pgCtl,[StringComparison]::OrdinalIgnoreCase) -lt 0) { throw 'El servicio no utiliza los binarios existentes; no se inició.' }
  if ($created -or $service.StartName -eq ('NT SERVICE\' + $serviceName)) {
    $sid = (New-Object System.Security.Principal.NTAccount('NT SERVICE',$serviceName)).Translate([System.Security.Principal.SecurityIdentifier])
    $sidConfig = & sc.exe sidtype $serviceName unrestricted 2>&1
    if ($LASTEXITCODE -ne 0) { throw ('No se pudo establecer la identidad del servicio: ' + ($sidConfig -join ' ')) }
    # Acceso de recorrido a padres, lectura de binarios y modificación solo de datos/logs.
    # Private y Downloads no heredan nuevos permisos.
    foreach ($parent in @($root,(Join-Path $root 'Tools'),(Join-Path $root 'Tools\PostgreSQL18'),(Join-Path $root 'Logs'))) {
      Grant-ServicePath $parent $sid 'ReadAndExecute' $false
    }
    Grant-ServicePath $installation $sid 'ReadAndExecute' $true
    Grant-ServicePath $data $sid 'Modify' $true
    Grant-ServicePath (Join-Path $root 'Logs\PostgreSQL') $sid 'Modify' $true
  }

  $controller = Get-Service -Name $serviceName
  if ($controller.Status -ne 'Running') {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) {
      if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'El puerto 5432 tiene una escucha inesperada; no se detuvo ningún proceso.' }
      $pidLines = Get-Content -LiteralPath (Join-Path $data 'postmaster.pid') -TotalCount 2
      if ([int]$pidLines[0] -ne $listeners[0].OwningProcess -or $pidLines[1].Replace('/','\').TrimEnd('\') -ne $data) { throw 'La escucha no pertenece al cluster indicado; no se detuvo.' }
      $postmaster = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$pidLines[0])
      if ($postmaster.ExecutablePath -ne (Join-Path $bin 'postgres.exe')) { throw 'El proceso no corresponde a la instalación existente.' }
      $shutdown = & $pgCtl stop -D $data -m fast -w -t 60 2>&1
      if ($LASTEXITCODE -ne 0) { throw ('No se pudo realizar la parada ordenada: ' + ($shutdown -join ' ')) }
    }
    Start-Service -Name $serviceName
    $controller = Get-Service -Name $serviceName
    $controller.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Running,[TimeSpan]::FromSeconds(60))
  }
  Set-Service -Name $serviceName -StartupType Automatic
  if ($created) { Set-Service -Name $serviceName -DisplayName 'Moto Club Jujuy PostgreSQL 18.7' }
  foreach ($file in $configFiles) {
    if ((Get-FileHash -LiteralPath (Join-Path $data $file) -Algorithm SHA256).Hash -ne $originalHashes[$file]) { throw 'Cambió inesperadamente un archivo de configuración de PostgreSQL.' }
  }
  $service = Get-CimInstance Win32_Service -Filter ("Name='" + $serviceName.Replace("'","''") + "'")
  $result.ok = $true
  $result.created = $created
  $result.state = $service.State
  $result.startMode = $service.StartMode
  $result.account = $service.StartName
  $result.serviceProcessId = $service.ProcessId
  $result.configurationUnchanged = $true
  $result.completedAt = (Get-Date).ToUniversalTime().ToString('o')
  $metadataPath = Join-Path $root 'postgres-local.json'
  if (Test-Path -LiteralPath $metadataPath) {
    $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
    $metadata | Add-Member -NotePropertyName automaticStartup -NotePropertyValue $true -Force
    $metadata | Add-Member -NotePropertyName serviceName -NotePropertyValue $serviceName -Force
    [System.IO.File]::WriteAllText($metadataPath,($metadata | ConvertTo-Json),$utf8)
  }
} catch {
  $result.error = $_.Exception.Message
} finally {
  [System.IO.File]::WriteAllText($resultPath,($result | ConvertTo-Json -Depth 5),$utf8)
}
if (-not $result.ok) { exit 1 }
