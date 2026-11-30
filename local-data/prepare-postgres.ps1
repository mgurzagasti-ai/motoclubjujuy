$ErrorActionPreference = 'Stop'
$root = 'C:\MotoClubData'
$bin = Join-Path $root 'Tools\PostgreSQL18\pgsql\bin'
$data = Join-Path $root 'PostgreSQL'
$private = Join-Path $root 'Private'
$logs = Join-Path $root 'Logs\PostgreSQL'
$utf8 = New-Object System.Text.UTF8Encoding($false)
if (-not (Test-Path -LiteralPath (Join-Path $bin 'initdb.exe'))) { throw 'Primero instalar los binarios oficiales.' }
if (Test-Path -LiteralPath (Join-Path $data 'PG_VERSION')) { throw 'El cluster ya existe. No se inicializa ni reemplaza.' }
if ((Test-Path -LiteralPath $data) -and @(Get-ChildItem -LiteralPath $data -Force).Count -gt 0) { throw 'La carpeta de datos no está vacía; no se modificó.' }
if (Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction SilentlyContinue) { throw 'El puerto 5432 ya está ocupado.' }
foreach ($directory in @($data,$private,$logs)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }

function New-LocalCredential([string]$name) {
  $path = Join-Path $private ($name + '.credential.xml')
  if (Test-Path -LiteralPath $path) { throw ('Ya existe una credencial para ' + $name + '; no se reemplazó.') }
  $random = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($random) } finally { $rng.Dispose() }
  $password = ([BitConverter]::ToString($random)).Replace('-','').ToLowerInvariant()
  $credential = New-Object System.Management.Automation.PSCredential($name,(ConvertTo-SecureString $password -AsPlainText -Force))
  $credential | Export-Clixml -LiteralPath $path
  return $credential
}
function Invoke-PrivateSql([System.Management.Automation.PSCredential]$credential,[string]$database,[string]$sql) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = Join-Path $bin 'psql.exe'
  $psi.Arguments = '-X -w --host=127.0.0.1 --port=5432 --dbname=' + $database + ' --username=' + $credential.UserName + ' --set=ON_ERROR_STOP=1 --quiet'
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables['PGPASSWORD'] = $credential.GetNetworkCredential().Password
  $psi.EnvironmentVariables['PGCLIENTENCODING'] = 'UTF8'
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $psi
  [void]$process.Start()
  $outTask = $process.StandardOutput.ReadToEndAsync()
  $errTask = $process.StandardError.ReadToEndAsync()
  $bytes = $utf8.GetBytes($sql)
  $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
  $process.StandardInput.Close()
  $process.WaitForExit()
  $output = $outTask.GetAwaiter().GetResult()
  $errorText = $errTask.GetAwaiter().GetResult()
  if ($process.ExitCode -ne 0) {
    foreach ($secret in @($bootstrap,$migration,$runtime)) {
      if ($secret) { $errorText = $errorText.Replace($secret.GetNetworkCredential().Password,'[REDACTED]') }
    }
    throw ('Falló SQL local: ' + $errorText)
  }
}

$bootstrap = New-LocalCredential 'mcj_bootstrap'
$migration = New-LocalCredential 'mcj_migration'
$runtime = New-LocalCredential 'mcj_runtime'
$temporaryPassword = Join-Path $private 'initdb-password.tmp'
try {
  [System.IO.File]::WriteAllText($temporaryPassword,$bootstrap.GetNetworkCredential().Password,$utf8)
  & (Join-Path $bin 'initdb.exe') --pgdata=$data --username=mcj_bootstrap --pwfile=$temporaryPassword --auth-host=scram-sha-256 --auth-local=scram-sha-256 --encoding=UTF8 --locale=C --data-checksums
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo inicializar el cluster.' }
} finally {
  if (Test-Path -LiteralPath $temporaryPassword) { Remove-Item -LiteralPath $temporaryPassword }
}

$localConfig = @"
# Configuración local de Moto Club Jujuy. No escucha en LAN ni IPv6.
listen_addresses = '127.0.0.1'
port = 5432
unix_socket_directories = ''
password_encryption = 'scram-sha-256'
ssl = off
cluster_name = 'MotoClubJujuy-local'
max_connections = 30
shared_buffers = '256MB'
timezone = 'UTC'
log_timezone = 'UTC'
lc_messages = 'C'
logging_collector = on
log_directory = 'C:/MotoClubData/Logs/PostgreSQL'
log_filename = 'postgresql-%Y-%m-%d.log'
log_statement = 'none'
log_min_error_statement = 'panic'
"@
[System.IO.File]::WriteAllText((Join-Path $data 'motoclub-local.conf'),$localConfig,$utf8)
[System.IO.File]::AppendAllText((Join-Path $data 'postgresql.conf'),"`ninclude = 'motoclub-local.conf'`n",$utf8)
$hba = @"
# Solo TCP IPv4 loopback, SCRAM y roles específicos.
host motoclubjujuy mcj_runtime 127.0.0.1/32 scram-sha-256
host motoclubjujuy mcj_migration 127.0.0.1/32 scram-sha-256
host all mcj_bootstrap 127.0.0.1/32 scram-sha-256
host all all 0.0.0.0/0 reject
host all all ::/0 reject
"@
[System.IO.File]::WriteAllText((Join-Path $data 'pg_hba.conf'),$hba,$utf8)
& (Join-Path $bin 'pg_ctl.exe') start -D $data -l (Join-Path $logs 'startup.log') -w -t 30
if ($LASTEXITCODE -ne 0) { throw 'No se pudo iniciar PostgreSQL. Los archivos y logs se conservaron.' }

$migrationPassword = $migration.GetNetworkCredential().Password
$runtimePassword = $runtime.GetNetworkCredential().Password
$bootstrapSql = @"
create role mcj_owner nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role mcj_migration login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 2 password '$migrationPassword';
create role mcj_runtime login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 8 password '$runtimePassword';
grant mcj_owner to mcj_migration with inherit false;
grant mcj_owner to mcj_migration with set true;
create database motoclubjujuy owner mcj_owner template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C';
revoke all on database motoclubjujuy from public;
grant connect on database motoclubjujuy to mcj_migration,mcj_runtime;
alter role mcj_runtime in database motoclubjujuy set statement_timeout = '30s';
alter role mcj_runtime in database motoclubjujuy set idle_in_transaction_session_timeout = '30s';
alter role mcj_runtime in database motoclubjujuy set lock_timeout = '5s';
alter role mcj_runtime in database motoclubjujuy set search_path = public;
"@
Invoke-PrivateSql $bootstrap 'postgres' $bootstrapSql
$schema = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'schema.sql'),$utf8)
Invoke-PrivateSql $migration 'motoclubjujuy' $schema
$publicConfig = @{ host = '127.0.0.1'; port = 5432; database = 'motoclubjujuy'; data = $data; bin = $bin; schema = '001-local-empty'; automaticStartup = $false; preparedAt = (Get-Date).ToUniversalTime().ToString('o') }
$publicConfig | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'postgres-local.json') -Encoding UTF8
Write-Output 'Base motoclubjujuy y esquema local preparados. Credenciales cifradas con DPAPI; no se imprimieron ni pasaron como argumentos.'
