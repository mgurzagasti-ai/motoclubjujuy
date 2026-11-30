$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
$root='C:\MotoClubData\Caddy'
$version='2.11.9'
$archiveHash='ad93112d335ee687100c4c9f11bced16ca590377976b7fe7883882b9e797e472'
$checksumsHash='e4e1e43b78299733b19b8aeab8abebcf57aef4f5dae617be125016f9e4e0299f'
$report=[ordered]@{preparedAt=(Get-Date).ToUniversalTime().ToString('o');version=$version;publicActivation=$false;serviceMode='standby';root=$root}
foreach($directory in @($root,(Join-Path $root 'bin'),(Join-Path $root 'config'),(Join-Path $root 'data'),(Join-Path $root 'logs'),(Join-Path $root 'downloads'))) { [IO.Directory]::CreateDirectory($directory)|Out-Null }
# Restrict the new directory without changing existing media, database or private credentials.
$acl=Get-Acl -LiteralPath $root
$acl.SetAccessRuleProtection($true,$false)
foreach($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')) {
  $rule=New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)),'FullControl','ContainerInherit,ObjectInherit','None','Allow')
  $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
$archive=Join-Path $root ('downloads\caddy_'+$version+'_windows_amd64.zip')
$checksums=Join-Path $root ('downloads\caddy_'+$version+'_checksums.txt')
$base='https://github.com/caddyserver/caddy/releases/download/v'+$version+'/'
if(-not (Test-Path -LiteralPath $archive)){Invoke-WebRequest -Uri ($base+[IO.Path]::GetFileName($archive)) -OutFile $archive -UseBasicParsing -TimeoutSec 90}
if(-not (Test-Path -LiteralPath $checksums)){Invoke-WebRequest -Uri ($base+[IO.Path]::GetFileName($checksums)) -OutFile $checksums -UseBasicParsing -TimeoutSec 30}
if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $archiveHash){throw 'El archivo oficial de Caddy no coincide con su SHA256; no se ejecuta.'}
if((Get-FileHash -LiteralPath $checksums -Algorithm SHA256).Hash.ToLowerInvariant() -ne $checksumsHash){throw 'El manifiesto oficial no coincide con su SHA256; no se ejecuta.'}
$entryLine=@([IO.File]::ReadAllLines($checksums) | Where-Object {$_ -match ('\s+\*?caddy_'+[regex]::Escape($version)+'_windows_amd64\.zip$')})
if($entryLine.Count -ne 1){throw 'No hay una entrada unica del ZIP en el manifiesto oficial.'}
$publishedHash=($entryLine[0] -split '\s+')[0].ToLowerInvariant()
$publishedAlgorithm=if($publishedHash.Length -eq 128){'SHA512'}elseif($publishedHash.Length -eq 64){'SHA256'}else{throw 'Algoritmo de checksum oficial no admitido.'}
if((Get-FileHash -LiteralPath $archive -Algorithm $publishedAlgorithm).Hash.ToLowerInvariant() -ne $publishedHash){throw 'El ZIP no coincide con el manifiesto oficial.'}
$binary=Join-Path $root 'bin\caddy.exe'
if(-not (Test-Path -LiteralPath $binary)) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($archive)
  try {
    $entry=@($zip.Entries | Where-Object {$_.FullName -eq 'caddy.exe'})
    if($entry.Count -ne 1){throw 'El ZIP no contiene un unico caddy.exe.'}
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry[0],$binary,$false)
  } finally {$zip.Dispose()}
}
$versionOutput=(& $binary version | Out-String).Trim()
if($LASTEXITCODE -ne 0 -or $versionOutput -notmatch '^v2\.11\.9(?:\s|$)'){throw 'Version de Caddy inesperada; no se registra el servicio.'}
$storage=$root.Replace('\','/')
$global=@"
{
    admin 127.0.0.1:2019
    persist_config off
    storage file_system {
        root $storage/data
    }
    log default {
        output file $storage/logs/caddy.log {
            roll_size 10MiB
            roll_keep 5
        }
        format json
    }
}
"@
# No site in the active configuration: no HTTP/TLS listeners or ACME requests,
# even when the automatic Windows service starts at the next boot.
$active=Join-Path $root 'config\Caddyfile.active'
$public=Join-Path $root 'config\Caddyfile.https'
if(Test-Path -LiteralPath $active){throw 'Ya existe una configuracion activa. No se sobrescribe ni se duplica la preparacion.'}
[IO.File]::WriteAllText($active,$global+"`n",(New-Object Text.UTF8Encoding($false)))
$existing=[IO.File]::ReadAllText((Join-Path $projectRoot 'media-server\Caddyfile'))
if($existing -notmatch 'media\.motoclubjujuy\.com\.ar\s*\{' -or $existing -notmatch '127\.0\.0\.1:4310'){throw 'La configuracion existente no coincide con el dominio y API esperados.'}
[IO.File]::WriteAllText($public,$global+"`n"+$existing,(New-Object Text.UTF8Encoding($false)))
foreach($item in @(@{name='standby';path=$active},@{name='https';path=$public})) {
  $psi=New-Object Diagnostics.ProcessStartInfo
  $psi.FileName=$binary
  $psi.Arguments='adapt --adapter caddyfile --validate --config "'+$item.path+'"'
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $process=New-Object Diagnostics.Process;$process.StartInfo=$psi
  [void]$process.Start()
  $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $output=$outTask.GetAwaiter().GetResult();$errorText=$errTask.GetAwaiter().GetResult()
  [IO.File]::WriteAllText((Join-Path $root ('config\validated-'+$item.name+'.json')),$output)
  [IO.File]::WriteAllText((Join-Path $root ('logs\validation-'+$item.name+'.log')),$errorText)
  if($process.ExitCode -ne 0){throw ('Configuracion de Caddy invalida: '+$item.name+'. Consultar el registro de validacion local.')}
  $report[$item.name+'Validated']=$true
}
$standby=Get-Content -LiteralPath (Join-Path $root 'config\validated-standby.json') -Raw | ConvertFrom-Json
if($standby.apps.http -or $standby.apps.tls -or $standby.admin.listen -ne '127.0.0.1:2019'){throw 'La configuracion de espera no es exclusivamente administrativa en loopback.'}
$report.binary=$binary;$report.binarySha256=(Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash.ToLowerInvariant()
$report.archiveSha256=$archiveHash
$report.officialChecksumAlgorithm=$publishedAlgorithm;$report.officialChecksum=$publishedHash
$report.activeConfig=$active;$report.activeConfigSha256=(Get-FileHash -LiteralPath $active -Algorithm SHA256).Hash.ToLowerInvariant()
$report.httpsConfig=$public;$report.httpsConfigSha256=(Get-FileHash -LiteralPath $public -Algorithm SHA256).Hash.ToLowerInvariant()
$report.sourceConfigSha256=(Get-FileHash -LiteralPath (Join-Path $projectRoot 'media-server\Caddyfile') -Algorithm SHA256).Hash.ToLowerInvariant()
$report.blockers=@('DNS A apunta a 64.29.17.1 y 216.198.79.65, no a 201.252.169.134','Redireccion TCP 80/443 a 192.168.1.4 pendiente de verificar','No existe permiso de entrada especifico de Caddy en el firewall; perfil activo Public')
[IO.File]::WriteAllText((Join-Path $root 'prepared.json'),($report|ConvertTo-Json -Depth 5))
$report|ConvertTo-Json -Depth 5 -Compress
