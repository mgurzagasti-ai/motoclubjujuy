$ErrorActionPreference='Stop'
$root='C:\MotoClubData\MediaAPI'
$projectRoot=Split-Path $PSScriptRoot -Parent
$name='MotoClubJujuyMediaAPI'
$node='C:\Program Files\nodejs\node.exe'
$expectedHash='4ebd9dc3e817f80b2bd8c18f5bfe0d550241c1d08b57bd9694777a6e56a7b24f'
$result=[ordered]@{startedAt=(Get-Date).ToUniversalTime().ToString('o');service=$name;phase='prepare';productionChanged=$false;databaseWrites=$false}
$envBefore=@{};$manualStopped=$false;$createdService=$false;$startedService=$false;$serviceSid=$null
function Invoke-PrivateProcess([string]$File,[string]$Arguments,[string]$InputJson=$null) {
  $psi=New-Object Diagnostics.ProcessStartInfo
  $psi.FileName=$File;$psi.Arguments=$Arguments;$psi.WorkingDirectory=$projectRoot
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardInput=($null -ne $InputJson);$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  foreach($variable in @('NODE_OPTIONS','NODE_DEBUG','NODE_TLS_REJECT_UNAUTHORIZED','PGPASSWORD')){$psi.EnvironmentVariables.Remove($variable)}
  $process=New-Object Diagnostics.Process;$process.StartInfo=$psi
  [void]$process.Start()
  $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
  if($null -ne $InputJson){$bytes=[Text.Encoding]::UTF8.GetBytes($InputJson);$process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length);$process.StandardInput.Close();[Array]::Clear($bytes,0,$bytes.Length)}
  $process.WaitForExit()
  return @{code=$process.ExitCode;output=$outTask.GetAwaiter().GetResult();error=$errTask.GetAwaiter().GetResult()}
}
function Add-ServiceAccess([string]$Path,[string]$Rights,[bool]$Children=$false) {
  $acl=Get-Acl -LiteralPath $Path
  if($Children){$rule=New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,$Rights,'ContainerInherit,ObjectInherit','None','Allow')}
  else{$rule=New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,$Rights,'Allow')}
  $acl.AddAccessRule($rule);Set-Acl -LiteralPath $Path -AclObject $acl
}
function Protect-File([string]$Path,[bool]$ServiceRead) {
  $acl=Get-Acl -LiteralPath $Path
  $acl.SetAccessRuleProtection($true,$false)
  foreach($entry in @($acl.Access)){$acl.RemoveAccessRuleSpecific($entry)}
  foreach($sidText in @('S-1-5-18','S-1-5-32-544')) {
    $sid=New-Object Security.Principal.SecurityIdentifier($sidText)
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')))
  }
  if($ServiceRead){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($serviceSid,'Read','Allow')))}
  Set-Acl -LiteralPath $Path -AclObject $acl
}
function Update-PublicMediaEnvironment([string]$Path) {
  if(-not (Test-Path -LiteralPath $Path)){return}
  $envBefore[$Path]=[IO.File]::ReadAllBytes($Path)
  $text=[IO.File]::ReadAllText($Path)
  $values=@{MEDIA_SERVER_URL='https://media.motoclubjujuy.com.ar';MEDIA_PUBLIC_URL='https://media.motoclubjujuy.com.ar';MEDIA_ALLOWED_ORIGINS='https://motoclubjujuy.com.ar'}
  foreach($key in $values.Keys){$pattern='(?m)^\s*'+$key+'\s*=.*$';$line=$key+'='+$values[$key];if([regex]::IsMatch($text,$pattern)){$text=[regex]::Replace($text,$pattern,$line)}else{$text=$text.TrimEnd()+"`r`n"+$line+"`r`n"}}
  [IO.File]::WriteAllText($Path,$text,(New-Object Text.UTF8Encoding($false)))
}
try {
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  if(-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMINISTRATOR_REQUIRED'}
  foreach($directory in @($root,(Join-Path $root 'config'),(Join-Path $root 'logs'),(Join-Path $root 'downloads'))){[IO.Directory]::CreateDirectory($directory)|Out-Null}
  if(Test-Path -LiteralPath (Join-Path $root 'verification-started.json')){throw 'FUNCTIONAL_VERIFICATION_ALREADY_STARTED'}
  $existing=@(Get-CimInstance Win32_Service|Where-Object {$_.Name -eq $name -or $_.PathName -match 'MotoClubJujuyMediaAPI|service-runner\.mjs'})
  if($existing.Count){throw 'API_SERVICE_ALREADY_EXISTS_NO_DUPLICATION'}
  $listener=@(Get-NetTCPConnection -State Listen -LocalPort 4310 -ErrorAction SilentlyContinue)
  if($listener.Count -gt 1 -or ($listener.Count -eq 1 -and $listener[0].LocalAddress -ne '127.0.0.1')){throw 'UNEXPECTED_API_LISTENER'}
  if($listener.Count) {
    $record=Get-Content -LiteralPath (Join-Path $projectRoot '.data-api-runtime.json') -Raw|ConvertFrom-Json
    $manual=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$record.pid)
    if($listener[0].OwningProcess -ne [int]$record.pid -or $manual.ExecutablePath -ne $node -or $manual.CommandLine -notmatch 'data-server[/\\]run-local\.mjs\s+api' -or [Math]::Abs(($manual.CreationDate.ToUniversalTime()-[DateTime]::Parse($record.started).ToUniversalTime()).TotalSeconds) -gt 10){throw 'MANUAL_API_NOT_RECOGNIZED'}
  }
  $archive=Join-Path $root 'downloads\WinSW-2.14.0-x64.exe'
  if(-not (Test-Path -LiteralPath $archive)){Invoke-WebRequest -Uri 'https://github.com/winsw/winsw/releases/download/v2.14.0/WinSW-x64.exe' -OutFile $archive -UseBasicParsing -TimeoutSec 90}
  if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expectedHash){throw 'OFFICIAL_WRAPPER_HASH_MISMATCH'}
  $wrapper=Join-Path $root ($name+'.exe')
  Copy-Item -LiteralPath $archive -Destination $wrapper
  $runtimeCredential=Import-Clixml -LiteralPath 'C:\MotoClubData\Private\mcj_runtime.credential.xml'
  $secure=ConvertTo-SecureString ([IO.File]::ReadAllText('C:\MotoClubData\Private\data-api-secret.dpapi'))
  $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try{$dataSecret=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer);$secure.Dispose()}
  $inputPayload=@{dataSecret=$dataSecret;runtimePassword=$runtimeCredential.GetNetworkCredential().Password}|ConvertTo-Json -Compress
  $collected=Invoke-PrivateProcess -File $node -Arguments ('"'+(Join-Path $PSScriptRoot 'collect-service-config.mjs')+'"') -InputJson $inputPayload
  $inputPayload=$null;$dataSecret=$null
  if($collected.code -ne 0){try{$safe=$collected.error|ConvertFrom-Json;$result.sourceConfigurationFailure=@{code=$safe.code;phase=$safe.phase;cause=$safe.cause}}catch{};throw 'SOURCE_CONFIGURATION_UNAVAILABLE'}
  $configuration=$collected.output|ConvertFrom-Json
  $missingAuth=@()
  foreach($key in @('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY')){if(-not $configuration.environment.$key){$missingAuth+=$key}}
  $result.pendingWindowsAuthVariables=$missingAuth
  Add-Type -AssemblyName System.Security
  $entropy=[Text.Encoding]::UTF8.GetBytes('MotoClubJujuyMediaAPI-v1')
  $bytes=[Text.Encoding]::UTF8.GetBytes($collected.output)
  $encrypted=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::LocalMachine)
  [Array]::Clear($bytes,0,$bytes.Length);$collected=$null
  $secretPath=Join-Path $root 'config\service.dpapi'
  [IO.File]::WriteAllBytes($secretPath,$encrypted)
  Protect-File -Path $secretPath -ServiceRead $false
  $xmlPath=Join-Path $root ($name+'.xml')
  $runner=[Security.SecurityElement]::Escape((Join-Path $PSScriptRoot 'service-runner.mjs'))
  $xml=@"
<service>
  <id>$name</id>
  <name>Moto Club Jujuy - API multimedia</name>
  <description>API multimedia y datos privada en 127.0.0.1:4310. HTTPS mediante Caddy.</description>
  <executable>$node</executable>
  <arguments>&quot;$runner&quot;</arguments>
  <workingdirectory>$projectRoot</workingdirectory>
  <startmode>Automatic</startmode>
  <depend>MotoClubJujuyPostgreSQL</depend>
  <stoptimeout>30sec</stoptimeout>
  <onfailure action="restart" delay="60sec"/>
  <onfailure action="none"/>
  <logpath>$root\logs</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>
  <env name="NODE_OPTIONS" value=""/>
  <env name="NODE_DEBUG" value=""/>
  <env name="NODE_TLS_REJECT_UNAUTHORIZED" value="1"/>
</service>
"@
  [xml]$parsed=$xml
  [IO.File]::WriteAllText($xmlPath,$xml,(New-Object Text.UTF8Encoding($false)))
  $result.phase='register-service'
  $installed=Invoke-PrivateProcess -File $wrapper -Arguments 'install'
  [IO.File]::WriteAllText((Join-Path $root 'logs\wrapper-install.log'),$installed.output+$installed.error)
  if($installed.code -ne 0){throw 'WRAPPER_SERVICE_INSTALL_FAILED'}
  $createdService=$true
  & sc.exe config $name 'obj=' ('NT SERVICE\'+$name) 'start=' 'auto' | Out-Null
  if($LASTEXITCODE -ne 0){throw 'VIRTUAL_ACCOUNT_CONFIG_FAILED'}
  & sc.exe sidtype $name unrestricted | Out-Null
  if($LASTEXITCODE -ne 0){throw 'SERVICE_SID_CONFIG_FAILED'}
  $serviceSid=(New-Object Security.Principal.NTAccount('NT SERVICE',$name)).Translate([Security.Principal.SecurityIdentifier])
  $acl=Get-Acl -LiteralPath $root;$acl.SetAccessRuleProtection($true,$false)
  foreach($entry in @($acl.Access)){$acl.RemoveAccessRuleSpecific($entry)}
  foreach($sidText in @('S-1-5-18','S-1-5-32-544')){$sid=New-Object Security.Principal.SecurityIdentifier($sidText);$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
  foreach($sid in @($identity.User,$serviceSid)){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')))}
  Set-Acl -LiteralPath $root -AclObject $acl
  Add-ServiceAccess -Path 'C:\MotoClubData' -Rights 'Traverse'
  Add-ServiceAccess -Path (Join-Path $root 'logs') -Rights 'Modify' -Children $true
  Protect-File -Path $secretPath -ServiceRead $true
  foreach($ancestor in @('C:\proyectos','C:\proyectos\motoclubjujuy',$projectRoot)){Add-ServiceAccess -Path $ancestor -Rights 'Traverse'}
  foreach($directory in @((Join-Path $projectRoot 'media-server'),(Join-Path $projectRoot 'data-server'),(Join-Path $projectRoot 'node_modules'),'C:\Program Files\nodejs')){Add-ServiceAccess -Path $directory -Rights 'ReadAndExecute' -Children $true}
  Add-ServiceAccess -Path (Join-Path $projectRoot 'local-data') -Rights 'Traverse'
  Add-ServiceAccess -Path (Join-Path $projectRoot 'local-data\postgres.mjs') -Rights 'ReadAndExecute'
  Add-ServiceAccess -Path (Join-Path $projectRoot 'package.json') -Rights 'Read'
  Add-ServiceAccess -Path 'C:\MotoClubMedia' -Rights 'Modify' -Children $true
  $result.phase='public-configuration'
  foreach($file in @('.env.media.local','.env.development.local')){Update-PublicMediaEnvironment -Path (Join-Path $projectRoot $file)}
  $snapshot=@{}
  foreach($path in $envBefore.Keys){$snapshot[$path]=[Convert]::ToBase64String($envBefore[$path])}
  $beforeBytes=[Text.Encoding]::UTF8.GetBytes(($snapshot|ConvertTo-Json -Compress))
  [IO.File]::WriteAllBytes((Join-Path $root 'config\environment-before.dpapi'),[Security.Cryptography.ProtectedData]::Protect($beforeBytes,$entropy,[Security.Cryptography.DataProtectionScope]::LocalMachine))
  [Array]::Clear($beforeBytes,0,$beforeBytes.Length)
  Protect-File -Path (Join-Path $root 'config\environment-before.dpapi') -ServiceRead $false
  $result.phase='start-service'
  if($listener.Count){& (Join-Path $projectRoot 'local-data\stop-app-local.ps1') -Component Api;$manualStopped=$true}
  if(Get-NetTCPConnection -State Listen -LocalPort 4310 -ErrorAction SilentlyContinue){throw 'API_PORT_STILL_OCCUPIED'}
  Start-Service -Name $name;$startedService=$true
  (Get-Service -Name $name).WaitForStatus('Running',[TimeSpan]::FromSeconds(15))
  $deadline=[DateTime]::UtcNow.AddSeconds(20)
  $statusPath=Join-Path $root 'logs\runtime.json'
  while(-not (Test-Path -LiteralPath $statusPath) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 500}
  if(-not (Test-Path -LiteralPath $statusPath)){throw 'API_STARTUP_NOT_CONFIRMED'}
  $runtime=Get-Content -LiteralPath $statusPath -Raw|ConvertFrom-Json
  $service=Get-CimInstance Win32_Service -Filter ("Name='"+$name+"'")
  $apiProcess=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$runtime.pid)
  $listening=@(Get-NetTCPConnection -State Listen -LocalPort 4310)
  if($service.State -ne 'Running' -or $service.StartMode -ne 'Auto' -or $runtime.identity -ne $serviceSid.Value -or $apiProcess.ParentProcessId -ne $service.ProcessId -or $listening.Count -ne 1 -or $listening[0].LocalAddress -ne '127.0.0.1' -or $listening[0].OwningProcess -ne [int]$runtime.pid){throw 'SERVICE_IDENTITY_OR_LISTENER_INVALID'}
  $result.phase='single-verification'
  $verified=Invoke-PrivateProcess -File $node -Arguments ('"'+(Join-Path $PSScriptRoot 'verify-service-once.mjs')+'"')
  $check=Get-Content -LiteralPath (Join-Path $root 'verification-result.json') -Raw|ConvertFrom-Json
  $result.verification=$check
  if($verified.code -ne 0 -or -not $check.ok){throw 'SERVICE_FUNCTIONAL_VERIFICATION_FAILED'}
  $privatePg=@(Get-NetTCPConnection -State Listen -LocalPort 5432)
  if($privatePg.Count -ne 1 -or $privatePg[0].LocalAddress -ne '127.0.0.1'){throw 'POSTGRES_LISTENER_NOT_PRIVATE'}
  $result.services=@(Get-CimInstance Win32_Service|Where-Object {$_.Name -in $name,'MotoClubJujuyCaddy','MotoClubJujuyPostgreSQL'}|ForEach-Object {@{name=$_.Name;state=$_.State;startMode=$_.StartMode}})
  $result.configuration=@{MEDIA_PUBLIC_URL=$runtime.publicUrl;MEDIA_SERVER_URL=$runtime.serverUrl;MEDIA_ALLOWED_ORIGINS=$runtime.allowedOrigins;MEDIA_ROOT=$runtime.mediaRoot}
  $result.wrapper=@{version='2.14.0';sha256=$expectedHash}
  $result.account=$service.StartName;$result.nodeProcessId=$runtime.pid;$result.privateListenersUnchanged=$true
  $result.serviceSecretsProtected=$true;$result.signingKeysReused=$true;$result.ok=$true;$result.phase='complete'
} catch {
  $result.ok=$false
  $message=$_.Exception.Message
  $result.error=if($message -match '^[A-Z0-9_]{3,90}$'){$message}else{'API_SERVICE_SETUP_FAILED'}
  if($createdService) {try{Stop-Service -Name $name -Force -ErrorAction SilentlyContinue;Set-Service -Name $name -StartupType Disabled;$result.failedServiceDisabled=$true}catch{$result.serviceRollbackFailed=$true}}
  foreach($path in $envBefore.Keys){try{[IO.File]::WriteAllBytes($path,$envBefore[$path])}catch{$result.environmentRollbackFailed=$true}}
  if($manualStopped) {
    try {
      if(-not (Get-NetTCPConnection -State Listen -LocalPort 4310 -ErrorAction SilentlyContinue)) {
        $child=Start-Process -FilePath $node -ArgumentList 'data-server/run-local.mjs','api','postgres' -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $projectRoot 'data-api-local.log') -RedirectStandardError (Join-Path $projectRoot 'data-api-error.log')
        @{pid=$child.Id;started=(Get-Date).ToUniversalTime().ToString('o');component='api';backend='postgres'}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $projectRoot '.data-api-runtime.json') -Encoding UTF8
        $result.manualApiRestored=$true
      }
    } catch {$result.manualApiRestoreFailed=$true}
  }
}
$result.finishedAt=(Get-Date).ToUniversalTime().ToString('o')
[IO.File]::WriteAllText((Join-Path $root 'installation-result.json'),($result|ConvertTo-Json -Depth 12))
if(-not $result.ok){exit 1}
