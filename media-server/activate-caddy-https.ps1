$ErrorActionPreference='Stop'
$root='C:\MotoClubData\Caddy'
$name='MotoClubJujuyCaddy'
$projectRoot=Split-Path $PSScriptRoot -Parent
$runId=[guid]::NewGuid().ToString('N')
$result=[ordered]@{runId=$runId;startedAt=(Get-Date).ToUniversalTime().ToString('o');service=$name;publicActivated=$false;databaseWrites=$false;phase='preflight'}
$createdRules=@();$reenabledRules=@();$configurationChanged=$false;$standbyBytes=$null;$prepared=$null
function Reload-Caddy {
  $psi=New-Object Diagnostics.ProcessStartInfo
  $psi.FileName=$prepared.binary
  $psi.Arguments='reload --adapter caddyfile --config "'+$prepared.activeConfig+'"'
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $process=New-Object Diagnostics.Process;$process.StartInfo=$psi
  [void]$process.Start()
  $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $output=$outTask.GetAwaiter().GetResult();$errorText=$errTask.GetAwaiter().GetResult()
  [IO.File]::AppendAllText((Join-Path $root 'logs\https-reload.log'),$output+$errorText)
  return ($process.ExitCode -eq 0)
}
function Assert-PrivateListeners {
  foreach($port in @(5432,4310)) {
    $found=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
    if($found.Count -ne 1 -or $found[0].LocalAddress -ne '127.0.0.1'){throw ('PRIVATE_LISTENER_INVALID_'+$port)}
  }
}
try {
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  if(-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMINISTRATOR_REQUIRED'}
  $preflight=Get-Content -LiteralPath (Join-Path $root 'https-preflight.json') -Raw|ConvertFrom-Json
  if(-not $preflight.ready -or ([DateTime]::UtcNow-[DateTime]::Parse($preflight.checkedAt).ToUniversalTime()).TotalMinutes -gt 15){throw 'PREFLIGHT_NOT_READY_OR_STALE'}
  $prepared=Get-Content -LiteralPath (Join-Path $root 'prepared.json') -Raw|ConvertFrom-Json
  foreach($item in @(@{path=$prepared.binary;hash=$prepared.binarySha256},@{path=$prepared.activeConfig;hash=$preflight.activeConfigSha256},@{path=$prepared.httpsConfig;hash=$prepared.httpsConfigSha256})) {
    if((Get-FileHash -LiteralPath $item.path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.hash){throw 'PREPARED_FILE_CHANGED'}
  }
  if($preflight.activeConfigSha256 -ne $prepared.activeConfigSha256){throw 'EXPECTED_STANDBY_CONFIG_REQUIRED'}
  $service=Get-CimInstance Win32_Service -Filter ("Name='"+$name+"'")
  if($service.State -ne 'Running' -or $service.StartMode -ne 'Auto' -or $service.StartName -ne ('NT SERVICE\'+$name)){throw 'SERVICE_NOT_READY'}
  Assert-PrivateListeners
  $standbyBytes=[IO.File]::ReadAllBytes($prepared.activeConfig)
  $backup=Join-Path $root ('config\Caddyfile.standby-'+$runId)
  [IO.File]::WriteAllBytes($backup,$standbyBytes)
  $result.standbyBackup=$backup
  $result.phase='firewall'
  foreach($port in @(80,443)) {
    $ruleName='MotoClubJujuy-Caddy-TCP-'+$port
    $rule=Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
    if($rule) {
      $app=$rule|Get-NetFirewallApplicationFilter;$ports=$rule|Get-NetFirewallPortFilter
      $address=$rule|Get-NetFirewallAddressFilter;$serviceFilter=$rule|Get-NetFirewallServiceFilter
      if($app.Program -ne $prepared.binary -or $ports.Protocol -notin 'TCP','6' -or @($ports.LocalPort).Count -ne 1 -or $ports.LocalPort -ne [string]$port -or
        $rule.Direction -ne 'Inbound' -or $rule.Action -ne 'Allow' -or @($address.LocalAddress).Count -ne 1 -or $address.LocalAddress -ne '192.168.1.4' -or $serviceFilter.Service -ne $name){throw 'EXISTING_FIREWALL_RULE_DIFFERS'}
      if($rule.Enabled.ToString() -ne 'True'){Enable-NetFirewallRule -Name $ruleName;$reenabledRules+=$ruleName}
    } else {
      New-NetFirewallRule -Name $ruleName -DisplayName ('Moto Club Jujuy - Caddy TCP '+$port) -Group 'MotoClubJujuy Caddy' -Direction Inbound -Action Allow -Enabled True -Profile Any -Program $prepared.binary -Service $name -Protocol TCP -LocalPort $port -LocalAddress '192.168.1.4' -RemoteAddress Any -EdgeTraversalPolicy Block | Out-Null
      $createdRules+=$ruleName
    }
  }
  $result.firewallRules=@('MotoClubJujuy-Caddy-TCP-80','MotoClubJujuy-Caddy-TCP-443')
  $result.firewallScope=@{protocol='TCP';localPorts=@(80,443);localAddress='192.168.1.4';program=$prepared.binary;service=$name}
  $result.phase='activate'
  [IO.File]::WriteAllText((Join-Path $root 'https-activation-pending.json'),(@{runId=$runId;startedAt=$result.startedAt}|ConvertTo-Json))
  [IO.File]::WriteAllBytes($prepared.activeConfig,[IO.File]::ReadAllBytes($prepared.httpsConfig))
  $configurationChanged=$true
  if(-not (Reload-Caddy)){throw 'CADDY_HTTPS_RELOAD_FAILED'}
  $result.phase='certificate-issuance'
  $deadline=[DateTime]::UtcNow.AddSeconds(150)
  $certificate=$null
  while([DateTime]::UtcNow -lt $deadline) {
    $certificate=Get-ChildItem -LiteralPath (Join-Path $root 'data\certificates') -Filter 'media.motoclubjujuy.com.ar.crt' -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if($certificate){break}
    Start-Sleep -Seconds 2
  }
  if(-not $certificate){throw 'PUBLIC_CERTIFICATE_NOT_ISSUED'}
  Start-Sleep -Seconds 1
  $result.phase='single-functional-verification'
  $psi=New-Object Diagnostics.ProcessStartInfo
  $psi.FileName='C:\Program Files\nodejs\node.exe'
  $psi.Arguments='"'+(Join-Path $PSScriptRoot 'verify-https-once.mjs')+'"'
  $psi.WorkingDirectory=$projectRoot;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  foreach($variable in @('NODE_DEBUG','NODE_OPTIONS','NODE_TLS_REJECT_UNAUTHORIZED')){$psi.EnvironmentVariables.Remove($variable)}
  $process=New-Object Diagnostics.Process;$process.StartInfo=$psi
  [void]$process.Start()
  $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $output=$outTask.GetAwaiter().GetResult();$discarded=$errTask.GetAwaiter().GetResult();$discarded=$null
  $functional=Get-Content -LiteralPath (Join-Path $root 'https-functional-result.json') -Raw|ConvertFrom-Json
  $result.functional=$functional
  if($process.ExitCode -ne 0 -or -not $functional.ok){throw 'HTTPS_FUNCTIONAL_VERIFICATION_FAILED'}
  Assert-PrivateListeners
  $service=Get-CimInstance Win32_Service -Filter ("Name='"+$name+"'")
  $listeners=@(Get-NetTCPConnection -State Listen -OwningProcess $service.ProcessId)
  if(-not @($listeners|Where-Object {$_.LocalPort -eq 80}).Count -or -not @($listeners|Where-Object {$_.LocalPort -eq 443}).Count){throw 'CADDY_PUBLIC_LISTENERS_MISSING'}
  if(@($listeners|Where-Object {$_.LocalPort -eq 2019 -and $_.LocalAddress -ne '127.0.0.1'}).Count){throw 'ADMIN_LISTENER_NOT_PRIVATE'}
  $result.ok=$true;$result.publicActivated=$true;$result.state=$service.State;$result.startMode=$service.StartMode
  $result.privateListenersUnchanged=$true;$result.phase='complete'
} catch {
  $result.ok=$false
  $message=$_.Exception.Message
  $result.error=if($message -match '^[A-Z0-9_]{3,80}$'){$message}else{'HTTPS_ACTIVATION_FAILED'}
  if($configurationChanged) {
    try {
      [IO.File]::WriteAllBytes($prepared.activeConfig,$standbyBytes)
      if(-not (Reload-Caddy)){Stop-Service -Name $name -Force}
      $result.safeModeRestored=$true
    } catch {
      try {Stop-Service -Name $name -Force;Set-Service -Name $name -StartupType Disabled;$result.safeServiceStopped=$true} catch {$result.safeRollbackFailed=$true}
    }
  }
  foreach($ruleName in @($createdRules)+@($reenabledRules)) {try{Disable-NetFirewallRule -Name $ruleName}catch{$result.firewallRollbackFailed=$true}}
  # Classify ACME failures without printing challenge URLs, account identifiers or tokens.
  $causes=@()
  foreach($line in @(Get-Content -LiteralPath (Join-Path $root 'logs\caddy.log') -Tail 70 -ErrorAction SilentlyContinue)) {
    try {
      $entry=$line|ConvertFrom-Json
      if($entry.ts -and [DateTimeOffset]::FromUnixTimeSeconds([long]$entry.ts).UtcDateTime -lt [DateTime]::Parse($result.startedAt).ToUniversalTime()){continue}
      $details=([string]$entry.error)+' '+([string]$entry.problem.detail)
      if($details -match '(?i)timeout during connect|i/o timeout|connection timed out'){$causes+='ACME_CONNECTION_TIMEOUT'}
      elseif($details -match '(?i)connection refused'){$causes+='ACME_CONNECTION_REFUSED'}
      elseif($details -match '(?i)NXDOMAIN|DNS problem|no valid A records'){$causes+='ACME_DNS_ERROR'}
      elseif($details -match '(?i)unauthorized|Invalid response'){$causes+='ACME_CHALLENGE_REJECTED'}
      elseif($details -match '(?i)access is denied|permission denied'){$causes+='CERTIFICATE_STORAGE_PERMISSION'}
    } catch {}
  }
  if($causes.Count){$result.causes=@($causes|Select-Object -Unique)}
  $result.safeState=@{service=(Get-Service -Name $name -ErrorAction SilentlyContinue).Status.ToString();publicPortsListening=@(Get-NetTCPConnection -State Listen -LocalPort 80,443 -ErrorAction SilentlyContinue).Count -gt 0}
}
$result.finishedAt=(Get-Date).ToUniversalTime().ToString('o')
[IO.File]::WriteAllText((Join-Path $root 'https-activation-result.json'),($result|ConvertTo-Json -Depth 12))
if(-not $result.ok){exit 1}
