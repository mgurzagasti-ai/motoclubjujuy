$ErrorActionPreference = 'Stop'
$data = 'C:\MotoClubData\PostgreSQL'
$bin = 'C:\MotoClubData\Tools\PostgreSQL18\pgsql\bin'
if ((Get-Content -LiteralPath (Join-Path $data 'PG_VERSION') -Raw).Trim() -ne '18') { throw 'Versión de cluster inesperada.' }
$service = Get-CimInstance Win32_Service -Filter "Name='MotoClubJujuyPostgreSQL'" -ErrorAction Stop
if ($service) {
  if ($service.PathName.Replace('/','\').IndexOf($data,[StringComparison]::OrdinalIgnoreCase) -lt 0) { throw 'El servicio apunta a otro cluster; no se detuvo.' }
  if ($service.State -ne 'Stopped') { Stop-Service -Name $service.Name -ErrorAction Stop }
  Write-Output 'Servicio MotoClubJujuyPostgreSQL detenido; los datos se conservan.'
  exit 0
}
& (Join-Path $bin 'pg_ctl.exe') stop -D $data -m fast -w -t 30
if ($LASTEXITCODE -ne 0) { throw 'No se pudo detener PostgreSQL local.' }
