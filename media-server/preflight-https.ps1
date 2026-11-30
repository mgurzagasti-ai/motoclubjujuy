$ErrorActionPreference='Stop'
$root='C:\MotoClubData\Caddy'
$domain='media.motoclubjujuy.com.ar'
$report=[ordered]@{checkedAt=(Get-Date).ToUniversalTime().ToString('o');domain=$domain;expectedPublicIpv4='201.252.169.134';expectedLan='192.168.1.4';changesMade=$false}
$blockers=@()
$report.network=@(Get-NetIPConfiguration | Where-Object {$_.IPv4DefaultGateway} | ForEach-Object {@{ipv4=@($_.IPv4Address.IPAddress);gateway=$_.IPv4DefaultGateway.NextHop;interfaceIndex=$_.InterfaceIndex}})
if(-not @($report.network | Where-Object {$_.ipv4 -contains $report.expectedLan}).Count){$blockers+='LAN_ADDRESS_MISMATCH'}
try {$report.publicIpv4=(Invoke-RestMethod -Uri 'https://api.ipify.org?format=json' -TimeoutSec 10).ip} catch {$report.publicIpv4='unconfirmed'}
if($report.publicIpv4 -ne $report.expectedPublicIpv4){$blockers+='PUBLIC_IP_MISMATCH_OR_UNCONFIRMED'}
$dns=[ordered]@{}
foreach($resolver in @('google','cloudflare')) {
  try {
    $url=if($resolver -eq 'google'){'https://dns.google/resolve?name='+$domain+'&type=A'}else{'https://cloudflare-dns.com/dns-query?name='+$domain+'&type=A'}
    $answer=Invoke-RestMethod -Uri $url -Headers @{Accept='application/dns-json'} -TimeoutSec 10
    $addresses=@($answer.Answer|Where-Object {$_.type -eq 1}|ForEach-Object {$_.data})
    $dns[$resolver]=@{status=$answer.Status;addresses=$addresses}
    if($answer.Status -ne 0 -or $addresses.Count -ne 1 -or $addresses[0] -ne $report.expectedPublicIpv4){$blockers+=('DNS_A_NOT_READY_'+$resolver.ToUpperInvariant())}
  } catch {$dns[$resolver]=@{error='DNS_QUERY_FAILED'};$blockers+=('DNS_UNCONFIRMED_'+$resolver.ToUpperInvariant())}
}
try {
  $answer=Invoke-RestMethod -Uri ('https://dns.google/resolve?name='+$domain+'&type=AAAA') -TimeoutSec 10
  $report.ipv6Dns=@($answer.Answer|Where-Object {$_.type -eq 28}|ForEach-Object {$_.data})
  if($report.ipv6Dns.Count){$blockers+='UNVERIFIED_IPV6_DNS'}
} catch {$blockers+='IPV6_DNS_UNCONFIRMED'}
$report.dns=$dns
$listeners=@(Get-NetTCPConnection -State Listen | Where-Object {$_.LocalPort -in 80,443,2019,4310,5432})
$report.listeners=@($listeners|ForEach-Object {@{address=$_.LocalAddress;port=$_.LocalPort;pid=$_.OwningProcess}})
foreach($port in @(4310,5432)) {
  $matching=@($listeners|Where-Object {$_.LocalPort -eq $port})
  if($matching.Count -ne 1 -or $matching[0].LocalAddress -ne '127.0.0.1'){$blockers+=('PRIVATE_LISTENER_INVALID_'+$port)}
}
try {$report.apiHealthy=(Invoke-RestMethod -Uri 'http://127.0.0.1:4310/health' -TimeoutSec 5).ok} catch {$report.apiHealthy=$false}
if(-not $report.apiHealthy){$blockers+='API_UNAVAILABLE'}
$service=Get-CimInstance Win32_Service -Filter "Name='MotoClubJujuyCaddy'"
if(-not $service){$blockers+='CADDY_SERVICE_MISSING'}
$report.service=@{name=$service.Name;state=$service.State;startMode=$service.StartMode;account=$service.StartName}
if($service.State -ne 'Running' -or $service.StartMode -ne 'Auto'){$blockers+='CADDY_SERVICE_NOT_READY'}
if(@($listeners|Where-Object {$_.LocalPort -in 80,443 -and $_.OwningProcess -ne $service.ProcessId}).Count){$blockers+='PUBLIC_PORT_CONFLICT'}
$prepared=Get-Content -LiteralPath (Join-Path $root 'prepared.json') -Raw | ConvertFrom-Json
foreach($item in @(@{path=$prepared.binary;hash=$prepared.binarySha256},@{path=$prepared.httpsConfig;hash=$prepared.httpsConfigSha256})) {
  if((Get-FileHash -LiteralPath $item.path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.hash){$blockers+='PREPARED_FILE_CHANGED'}
}
$report.activeConfigSha256=(Get-FileHash -LiteralPath $prepared.activeConfig -Algorithm SHA256).Hash.ToLowerInvariant()
$report.httpsConfigSha256=$prepared.httpsConfigSha256
$report.blockers=$blockers
$report.ready=($blockers.Count -eq 0)
[IO.File]::WriteAllText((Join-Path $root 'https-preflight.json'),($report|ConvertTo-Json -Depth 7))
$report|ConvertTo-Json -Depth 7 -Compress
