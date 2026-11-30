param([switch]$ConfigureOnly,[switch]$VerifyOnly)
$ErrorActionPreference='Stop'
$root='C:\MotoClubData\MediaAPI'
$private='C:\MotoClubData\Private'
$projectRoot=Split-Path $PSScriptRoot -Parent
$name='MotoClubJujuyMediaAPI'
$secretPath=Join-Path $root 'config\service.dpapi'
$result=[ordered]@{startedAt=(Get-Date).ToUniversalTime().ToString('o');service=$name;phase='prepare';credentialsCreated=$false;credentialsReplaced=$false;vercelChanged=$false;productionRecordsChanged=$false}
$original=$null;$changed=$false
function Read-CurrentUserSecret([string]$Path) {
  $secure=ConvertTo-SecureString ([IO.File]::ReadAllText($Path))
  $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try{return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer);$secure.Dispose()}
}
try {
  if($ConfigureOnly -and $VerifyOnly){throw 'INVALID_OPERATION_MODE'}
  $principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMINISTRATOR_REQUIRED'}
  if(Test-Path -LiteralPath (Join-Path $root 'garage-auth-verification-started.json')){throw 'REAL_SESSION_ALREADY_VERIFIED_NO_REPEAT'}
  $authInput=Read-CurrentUserSecret -Path (Join-Path $private 'existing-auth-input.dpapi')|ConvertFrom-Json
  $keys=@('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY')
  foreach($key in $keys){if(-not $authInput.values.$key){throw 'EXISTING_AUTH_VALUES_INCOMPLETE'}}
  if(-not $ConfigureOnly) {
  $accessToken=Read-CurrentUserSecret -Path (Join-Path $private 'garage-readonly-session.dpapi')
  $part=($accessToken -split '\.')[1].Replace('-','+').Replace('_','/');while($part.Length%4){$part+='='}
  $claims=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($part))|ConvertFrom-Json
  if($claims.role -ne 'authenticated' -or $claims.iss -ne ($authInput.values.NEXT_PUBLIC_SUPABASE_URL.TrimEnd('/')+'/auth/v1') -or [long]$claims.exp -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()+60){throw 'EXISTING_SESSION_NOT_READY'}
  }
  . (Join-Path $projectRoot 'media-server\service-secrets.ps1')
  $config=Read-MediaServiceConfiguration
  foreach($key in $keys){if($config.environment.$key -and $config.environment.$key -ne $authInput.values.$key){throw 'EXISTING_SERVICE_VALUE_CONFLICT'}}
  foreach($key in $keys){$config.environment|Add-Member -NotePropertyName $key -NotePropertyValue $authInput.values.$key -Force}
  if(-not $VerifyOnly) {
  $original=[IO.File]::ReadAllBytes($secretPath)
  $backup=Join-Path $root 'config\service-before-auth.dpapi'
  if(Test-Path -LiteralPath $backup){throw 'PREVIOUS_AUTH_UPDATE_EXISTS'}
  [IO.File]::WriteAllBytes($backup,$original)
  $backupAcl=Get-Acl -LiteralPath $backup;$backupAcl.SetAccessRuleProtection($true,$false)
  foreach($entry in @($backupAcl.Access)){$backupAcl.RemoveAccessRuleSpecific($entry)}
  foreach($sidText in @('S-1-5-18','S-1-5-32-544')){$sid=New-Object Security.Principal.SecurityIdentifier($sidText);$backupAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')))}
  Set-Acl -LiteralPath $backup -AclObject $backupAcl
  Add-Type -AssemblyName System.Security
  $plain=[Text.Encoding]::UTF8.GetBytes(($config|ConvertTo-Json -Depth 6 -Compress))
  $entropy=[Text.Encoding]::UTF8.GetBytes('MotoClubJujuyMediaAPI-v1')
  $encrypted=[Security.Cryptography.ProtectedData]::Protect($plain,$entropy,[Security.Cryptography.DataProtectionScope]::LocalMachine)
  [Array]::Clear($plain,0,$plain.Length)
  $runtimePath=Join-Path $root 'logs\runtime.json'
  $oldRuntime=Get-Content -LiteralPath $runtimePath -Raw|ConvertFrom-Json
  $result.phase='service-config'
  [IO.File]::WriteAllBytes($secretPath,$encrypted);$changed=$true
  Restart-Service -Name $name -Force
  $deadline=[DateTime]::UtcNow.AddSeconds(25);$ready=$false
  while([DateTime]::UtcNow -lt $deadline){
    $runtime=Get-Content -LiteralPath $runtimePath -Raw|ConvertFrom-Json
    if($runtime.pid -ne $oldRuntime.pid -and (Get-Service -Name $name).Status -eq 'Running'){$ready=$true;break}
    Start-Sleep -Milliseconds 500
  }
  if(-not $ready){throw 'UPDATED_SERVICE_NOT_READY'}
  }
  $result.authVariablesInstalled=$keys;$result.existingMediaAndDataKeysPreserved=$true
  if($ConfigureOnly) {
    $result.ok=$true;$result.phase='auth-configured';$result.realSessionVerificationPending=$true;$result.state=(Get-Service -Name $name).Status.ToString()
  } else {
  $result.phase='single-real-session-verification'
  $psi=New-Object Diagnostics.ProcessStartInfo
  $psi.FileName='C:\Program Files\nodejs\node.exe'
  $psi.Arguments='"'+(Join-Path $PSScriptRoot 'verify-garage-session-once.mjs')+'"'
  $psi.WorkingDirectory=$projectRoot;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  foreach($variable in @('NODE_OPTIONS','NODE_DEBUG','NODE_TLS_REJECT_UNAUTHORIZED')){$psi.EnvironmentVariables.Remove($variable)}
  $child=New-Object Diagnostics.Process;$child.StartInfo=$psi
  [void]$child.Start();$outTask=$child.StandardOutput.ReadToEndAsync();$errTask=$child.StandardError.ReadToEndAsync()
  $payload=@{accessToken=$accessToken}|ConvertTo-Json -Compress
  $bytes=[Text.Encoding]::UTF8.GetBytes($payload);$child.StandardInput.BaseStream.Write($bytes,0,$bytes.Length);$child.StandardInput.Close()
  [Array]::Clear($bytes,0,$bytes.Length);$payload=$null;$accessToken=$null
  $child.WaitForExit();$safeOutput=$outTask.GetAwaiter().GetResult();$discarded=$errTask.GetAwaiter().GetResult();$discarded=$null
  $verification=Get-Content -LiteralPath (Join-Path $root 'garage-auth-verification.json') -Raw|ConvertFrom-Json
  $result.verification=$verification
  if($child.ExitCode -ne 0 -or -not $verification.ok){throw 'REAL_SESSION_VERIFICATION_FAILED'}
  $result.ok=$true;$result.phase='complete';$result.state=(Get-Service -Name $name).Status.ToString()
  Remove-Item -LiteralPath (Join-Path $private 'garage-readonly-session.dpapi')
  [IO.File]::WriteAllText((Join-Path $private 'garage-readonly-session-status.json'),(@{saved=$false;consumed=$true;newSessionCreated=$false;verifiedAt=(Get-Date).ToUniversalTime().ToString('o')}|ConvertTo-Json))
  }
} catch {
  $result.ok=$false;$message=$_.Exception.Message
  $result.error=if($message -match '^[A-Z0-9_]{3,90}$'){$message}else{'EXISTING_AUTH_UPDATE_FAILED'}
  if($changed -and -not $result.authVariablesInstalled){try{[IO.File]::WriteAllBytes($secretPath,$original);Restart-Service -Name $name -Force;$result.previousConfigurationRestored=$true}catch{$result.restoreFailed=$true}}
}
$result.finishedAt=(Get-Date).ToUniversalTime().ToString('o')
[IO.File]::WriteAllText((Join-Path $root 'auth-integration-result.json'),($result|ConvertTo-Json -Depth 10))
if(-not $result.ok){exit 1}
