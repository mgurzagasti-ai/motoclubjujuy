$ErrorActionPreference = 'Stop'
$report = [ordered]@{checkedAt=(Get-Date).ToUniversalTime().ToString('o');domain='media.motoclubjujuy.com.ar';changesMade=$false}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
$report.administrator=$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$report.services=@(Get-CimInstance Win32_Service | Where-Object {$_.Name -match 'caddy|MotoClubJujuy' -or $_.DisplayName -match 'caddy'} | ForEach-Object {@{name=$_.Name;state=$_.State;startMode=$_.StartMode;account=$_.StartName}})
$report.listeners=@(Get-NetTCPConnection -State Listen | Where-Object {$_.LocalPort -in 80,443,2019,3005,4310,5432} | ForEach-Object {@{address=$_.LocalAddress;port=$_.LocalPort;pid=$_.OwningProcess}})
$report.network=@(Get-NetIPConfiguration | Where-Object {$_.IPv4DefaultGateway} | ForEach-Object {@{ipv4=@($_.IPv4Address.IPAddress);gateway=$_.IPv4DefaultGateway.NextHop;interfaceIndex=$_.InterfaceIndex}})
try {$report.publicIpv4=(Invoke-RestMethod -Uri 'https://api.ipify.org?format=json' -TimeoutSec 10).ip} catch {$report.publicIpv4='unconfirmed'}
$dns=[ordered]@{}
foreach($type in @('A','AAAA')) {
  try {
    $answer=Invoke-RestMethod -Uri ('https://dns.google/resolve?name='+$report.domain+'&type='+$type) -TimeoutSec 10
    $dns[$type]=@{status=$answer.Status;answers=@($answer.Answer|ForEach-Object {@{type=$_.type;data=$_.data}});authority=@($answer.Authority|ForEach-Object {@{type=$_.type;data=$_.data}})}
  } catch {$dns[$type]=@{error='DNS_QUERY_FAILED'}}
}
$report.publicDns=$dns
try {$report.apiHealthy=(Invoke-RestMethod -Uri 'http://127.0.0.1:4310/health' -TimeoutSec 5).ok} catch {$report.apiHealthy=$false}
$ready='C:\MotoClubData\Tools\PostgreSQL18\pgsql\bin\pg_isready.exe'
if(Test-Path -LiteralPath $ready){$null=& $ready -h 127.0.0.1 -p 5432 -d motoclubjujuy -t 3 2>&1;$report.postgresReady=($LASTEXITCODE -eq 0)}
$known=@('C:\caddy\caddy.exe','C:\MotoClubData\Caddy\bin\caddy.exe','C:\MotoClubData\Caddy\caddy.exe','C:\MotoClubData\Tools\Caddy\caddy.exe','C:\Program Files\Caddy\caddy.exe')
$command=Get-Command caddy.exe -ErrorAction SilentlyContinue
$report.caddyBinaries=@(@($command.Source)+@($known | Where-Object {Test-Path -LiteralPath $_}) | Where-Object {$_} | Select-Object -Unique)
try {
  $report.firewallProfiles=@(Get-NetFirewallProfile -PolicyStore ActiveStore | ForEach-Object {@{name=$_.Name;enabled=$_.Enabled.ToString();defaultInbound=$_.DefaultInboundAction.ToString()}})
  $report.activeNetworkProfiles=@(Get-NetConnectionProfile | ForEach-Object {@{interfaceIndex=$_.InterfaceIndex;category=$_.NetworkCategory.ToString()}})
  $relevant=@()
  foreach($rule in @(Get-NetFirewallRule -PolicyStore ActiveStore -Enabled True -Direction Inbound)) {
    $port=$rule | Get-NetFirewallPortFilter
    $program=$rule | Get-NetFirewallApplicationFilter
    $specific=($port.Protocol -in 'TCP','6','Any') -and (@($port.LocalPort|Where-Object {$_ -in '80','443'}).Count -gt 0)
    $caddy=$program.Program -match '(?i)caddy'
    $broad=($port.Protocol -in 'TCP','6','Any') -and ($port.LocalPort -contains 'Any') -and ($program.Program -eq 'Any') -and (-not $program.Package -or $program.Package -eq 'Any')
    if($specific -or $caddy -or $broad) {
      $service=$rule | Get-NetFirewallServiceFilter
      $relevant+=@{name=$rule.DisplayName;action=$rule.Action.ToString();profile=$rule.Profile.ToString();ports=@($port.LocalPort);program=$program.Program;service=$service.Service}
    }
  }
  $report.relevantInboundRules=$relevant
} catch {$report.firewallInspection='ACCESS_DENIED_OR_UNAVAILABLE'}
$projectRoot=Split-Path $PSScriptRoot -Parent
$settings=[ordered]@{}
foreach($file in @('.env.media.local','.env.development.local','.env.local')) {
  $path=Join-Path $projectRoot $file
  if(Test-Path -LiteralPath $path) {
    $values=[ordered]@{}
    foreach($line in [IO.File]::ReadAllLines($path)) {
      if($line -match '^\s*(MEDIA_HOST|MEDIA_PORT|MEDIA_PUBLIC_URL|MEDIA_SERVER_URL|MEDIA_ALLOWED_ORIGINS|DATA_BACKEND|DATA_API_URL)\s*=\s*(.*)$') {$values[$Matches[1]]=$Matches[2].Trim().Trim('"').Trim("'")}
    }
    $settings[$file]=$values
  }
}
$report.localPublicSettings=$settings
$report.routerForwarding='not_verified_no_router_changes'
$report.garageSession='no_user_session_available_no_auth_changes'
$report | ConvertTo-Json -Depth 9
