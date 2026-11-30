$ErrorActionPreference='Stop'
$root='C:\MotoClubData\Caddy'
$name='MotoClubJujuyCaddy'
$result=[ordered]@{service=$name;publicActivated=$false;startedAt=(Get-Date).ToUniversalTime().ToString('o')}
try {
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  $principal=New-Object Security.Principal.WindowsPrincipal($identity)
  if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMINISTRATOR_REQUIRED'}
  $prepared=Get-Content -LiteralPath (Join-Path $root 'prepared.json') -Raw|ConvertFrom-Json
  if(-not $prepared.standbyValidated -or -not $prepared.httpsValidated){throw 'VALIDATION_REQUIRED'}
  foreach($item in @(@{path=$prepared.binary;hash=$prepared.binarySha256},@{path=$prepared.activeConfig;hash=$prepared.activeConfigSha256})) {
    if((Get-FileHash -LiteralPath $item.path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.hash){throw 'PREPARED_FILES_CHANGED'}
  }
  $standby=Get-Content -LiteralPath (Join-Path $root 'config\validated-standby.json') -Raw|ConvertFrom-Json
  if($standby.apps.http -or $standby.apps.tls -or $standby.admin.listen -ne '127.0.0.1:2019'){throw 'STANDBY_ONLY_REQUIRED'}
  $services=@(Get-CimInstance Win32_Service|Where-Object {$_.Name -eq $name -or $_.PathName -match '(?i)caddy\.exe'})
  if(@($services|Where-Object {$_.Name -ne $name}).Count){throw 'ANOTHER_CADDY_SERVICE_EXISTS'}
  $binPath='"'+$prepared.binary+'" run --adapter caddyfile --config "'+$prepared.activeConfig+'"'
  if($services.Count) {
    if($services.Count -ne 1 -or $services[0].PathName -ne $binPath -or $services[0].StartName -ne ('NT SERVICE\'+$name)){throw 'EXISTING_SERVICE_DIFFERS'}
  } else {
    & sc.exe create $name 'start=' 'auto' 'binPath=' $binPath 'obj=' ('NT SERVICE\'+$name) 'DisplayName=' 'Moto Club Jujuy - Caddy' | Out-Null
    if($LASTEXITCODE -ne 0){throw 'SERVICE_CREATE_FAILED'}
  }
  & sc.exe config $name 'start=' 'auto' | Out-Null
  if($LASTEXITCODE -ne 0){throw 'SERVICE_CONFIG_FAILED'}
  & sc.exe sidtype $name unrestricted | Out-Null
  if($LASTEXITCODE -ne 0){throw 'SERVICE_SID_FAILED'}
  $serviceAccount=New-Object Security.Principal.NTAccount('NT SERVICE',$name)
  $serviceSid=$serviceAccount.Translate([Security.Principal.SecurityIdentifier])
  # Ancestor traversal only. No access to Private, PostgreSQL or MotoClubMedia.
  $parentAcl=Get-Acl -LiteralPath 'C:\MotoClubData'
  $parentAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,'Traverse','None','None','Allow')))
  Set-Acl -LiteralPath 'C:\MotoClubData' -AclObject $parentAcl
  $acl=Get-Acl -LiteralPath $root
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')))
  Set-Acl -LiteralPath $root -AclObject $acl
  foreach($directory in @('data','logs')) {
    $path=Join-Path $root $directory
    $childAcl=Get-Acl -LiteralPath $path
    $childAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,'Modify','ContainerInherit,ObjectInherit','None','Allow')))
    Set-Acl -LiteralPath $path -AclObject $childAcl
  }
  Start-Service -Name $name
  (Get-Service -Name $name).WaitForStatus('Running',[TimeSpan]::FromSeconds(10))
  $service=Get-CimInstance Win32_Service -Filter ("Name='"+$name+"'")
  $config=Invoke-RestMethod -Uri 'http://127.0.0.1:2019/config/' -TimeoutSec 5
  if($config.apps.http -or $config.apps.tls){throw 'UNEXPECTED_PUBLIC_CONFIG'}
  $listeners=@(Get-NetTCPConnection -State Listen -OwningProcess $service.ProcessId)
  if($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or $listeners[0].LocalPort -ne 2019){throw 'UNEXPECTED_LISTENERS'}
  $result.ok=$true;$result.state=$service.State;$result.startMode=$service.StartMode;$result.account=$service.StartName
  $result.mode='standby';$result.adminListen='127.0.0.1:2019';$result.publicPortsListening=$false
} catch {
  $result.ok=$false
  $message=$_.Exception.Message
  $result.error=if($message -match '^[A-Z_]{3,80}$'){$message}else{'SERVICE_SETUP_FAILED'}
}
$result.finishedAt=(Get-Date).ToUniversalTime().ToString('o')
[IO.File]::WriteAllText((Join-Path $root 'service-result.json'),($result|ConvertTo-Json -Depth 5))
if(-not $result.ok){exit 1}
