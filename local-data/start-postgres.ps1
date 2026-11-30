$ErrorActionPreference = 'Stop'
$data = 'C:\MotoClubData\PostgreSQL'
$bin = 'C:\MotoClubData\Tools\PostgreSQL18\pgsql\bin'
if ((Get-Content -LiteralPath (Join-Path $data 'PG_VERSION') -Raw).Trim() -ne '18') { throw 'Versión de cluster inesperada.' }
$service = Get-CimInstance Win32_Service -Filter "Name='MotoClubJujuyPostgreSQL'" -ErrorAction Stop
if ($service) {
  if ($service.PathName.Replace('/','\').IndexOf($data,[StringComparison]::OrdinalIgnoreCase) -lt 0) { throw 'El servicio apunta a otro cluster; no se inició.' }
  if ($service.State -ne 'Running') { Start-Service -Name $service.Name }
  Write-Output 'PostgreSQL se administra mediante el servicio MotoClubJujuyPostgreSQL; no se inició una instancia manual.'
  exit 0
}
if (Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction SilentlyContinue) { throw 'El puerto 5432 está ocupado; no se inició otro proceso.' }
& (Join-Path $bin 'pg_ctl.exe') start -D $data -l 'C:\MotoClubData\Logs\PostgreSQL\startup.log' -w -t 30
if ($LASTEXITCODE -ne 0) { throw 'No se pudo iniciar PostgreSQL local.' }
