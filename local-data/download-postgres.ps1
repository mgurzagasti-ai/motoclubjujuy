$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = 'C:\MotoClubData'
$archiveName = 'postgresql-18.7-2-windows-x64-binaries.zip'
$sourceUrl = 'https://get.enterprisedb.com/postgresql/' + $archiveName
$downloads = Join-Path $root 'Downloads'
$installation = Join-Path $root 'Tools\PostgreSQL18'
$bin = Join-Path $installation 'pgsql\bin'
if (Test-Path -LiteralPath (Join-Path $root 'PostgreSQL\PG_VERSION')) { throw 'Ya existe un cluster. No se descarga ni reemplaza una instalación existente.' }
if (Test-Path -LiteralPath (Join-Path $bin 'postgres.exe')) { throw 'Ya existen los binarios; revisar la instalación antes de continuar.' }

New-Item -ItemType Directory -Path $root -Force | Out-Null
if ((Get-Item -LiteralPath $root).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'La raíz no puede ser un enlace.' }
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.SetOwner($identity)
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity, (New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-18'), (New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-32-544'))) {
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
}
Set-Acl -LiteralPath $root -AclObject $acl
New-Item -ItemType Directory -Path $downloads -Force | Out-Null
$archive = Join-Path $downloads $archiveName
$checksumFile = $archive + '.sha256'
& curl.exe --fail --location --silent --show-error --retry 2 --connect-timeout 15 --max-time 300 ($sourceUrl + '.sha256') --output $checksumFile
if ($LASTEXITCODE -ne 0) { throw 'No se pudo obtener el checksum oficial de EDB.' }
$checksumText = Get-Content -LiteralPath $checksumFile -Raw
$expected = [regex]::Match($checksumText, '(?i)\b[a-f0-9]{64}\b').Value
if (-not $expected) { throw 'El checksum oficial no contiene un SHA-256 válido.' }
Write-Output 'Descargando PostgreSQL desde EDB y verificando SHA-256 oficial...'
& curl.exe --fail --location --silent --show-error --retry 2 --connect-timeout 15 --max-time 600 $sourceUrl --output $archive
if ($LASTEXITCODE -ne 0) { throw 'No se pudo descargar PostgreSQL.' }
$actual = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw 'El archivo no coincide con el checksum oficial. No se instalaron binarios.' }
Write-Output 'Checksum correcto. Extrayendo binarios sin instalar servicios...'
Expand-Archive -LiteralPath $archive -DestinationPath $installation
if (-not (Test-Path -LiteralPath (Join-Path $bin 'initdb.exe'))) { throw 'El archivo no contiene la estructura de PostgreSQL esperada.' }
$manifest = @{ source = $sourceUrl; sha256 = $actual; bin = $bin; downloadedAt = (Get-Date).ToUniversalTime().ToString('o') }
$manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'installation.json') -Encoding UTF8
& (Join-Path $bin 'postgres.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'Los binarios no pueden ejecutarse en este Windows.' }
Write-Output 'Binarios oficiales instalados. No se creó servicio ni se cambió PATH.'
