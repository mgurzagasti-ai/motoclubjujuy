$ErrorActionPreference='Stop'
$root='C:\MotoClubData\Caddy'
$result=[ordered]@{startedAt=(Get-Date).ToUniversalTime().ToString('o');publicActivated=$false;stage='prepare'}
try {
  & (Join-Path $PSScriptRoot 'prepare-caddy.ps1') | Out-Null
  $result.stage='register-service'
  & (Join-Path $PSScriptRoot 'register-caddy-service.ps1')
  if($LASTEXITCODE -ne 0){throw 'SERVICE_REGISTRATION_FAILED'}
  $result.ok=$true
} catch {
  $result.ok=$false
  # This workflow never handles application credentials or Auth tokens.
  $result.error=$_.Exception.Message
}
$result.finishedAt=(Get-Date).ToUniversalTime().ToString('o')
[IO.File]::WriteAllText((Join-Path $root 'installation-result.json'),($result|ConvertTo-Json -Depth 4))
if(-not $result.ok){exit 1}
