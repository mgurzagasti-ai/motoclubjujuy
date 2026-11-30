param([ValidateSet('runtime','migration')][string]$Role = 'runtime')
$ErrorActionPreference = 'Stop'
$credential = Import-Clixml -LiteralPath ('C:\MotoClubData\Private\mcj_' + $Role + '.credential.xml')
$oldPassword = [Environment]::GetEnvironmentVariable('PGPASSWORD','Process')
$oldEncoding = [Environment]::GetEnvironmentVariable('PGCLIENTENCODING','Process')
try {
  [Environment]::SetEnvironmentVariable('PGPASSWORD',$credential.GetNetworkCredential().Password,'Process')
  [Environment]::SetEnvironmentVariable('PGCLIENTENCODING','UTF8','Process')
  & 'C:\MotoClubData\Tools\PostgreSQL18\pgsql\bin\psql.exe' -X -w --host=127.0.0.1 --port=5432 --dbname=motoclubjujuy --username=$credential.UserName
} finally {
  [Environment]::SetEnvironmentVariable('PGPASSWORD',$oldPassword,'Process')
  [Environment]::SetEnvironmentVariable('PGCLIENTENCODING',$oldEncoding,'Process')
}
