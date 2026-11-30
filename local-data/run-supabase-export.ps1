$ErrorActionPreference = 'Stop'
$private = 'C:\MotoClubData\Private'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$secretPath = Join-Path $private 'supabase-session-pooler.dpapi'
if (-not (Test-Path -LiteralPath $secretPath)) { throw 'Falta la credencial cifrada. No se intento exportar.' }
$secure = ConvertTo-SecureString ([System.IO.File]::ReadAllText($secretPath))
$pointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $payload = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) | ConvertFrom-Json }
finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
if (-not $payload.ca) {
  $caPath = Join-Path $private 'supabase-root-ca-2021.crt'
  # URL usada por el Dashboard oficial (ssl:certificate_url en custom-content.json).
  & curl.exe --fail --location --proto '=https' --proto-redir '=https' --silent --show-error --connect-timeout 10 --max-time 30 'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt' --output $caPath
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo obtener el CA desde el dominio oficial. No se desactivo TLS ni se intento importar.' }
}
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'C:\Program Files\nodejs\node.exe'
$psi.Arguments = '"' + (Join-Path $PSScriptRoot 'export-supabase.mjs') + '"'
$psi.WorkingDirectory = Split-Path $PSScriptRoot -Parent
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
foreach ($name in @('NODE_DEBUG','NODE_OPTIONS','NODE_TLS_REJECT_UNAUTHORIZED','PGPASSWORD')) { $psi.EnvironmentVariables.Remove($name) }
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $psi
[void]$process.Start()
$outTask = $process.StandardOutput.ReadToEndAsync()
$errTask = $process.StandardError.ReadToEndAsync()
$bytes = $utf8.GetBytes(($payload | ConvertTo-Json -Compress))
$process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
$process.StandardInput.Close()
[Array]::Clear($bytes,0,$bytes.Length)
$payload=$null
$process.WaitForExit()
$safeOutput = $outTask.GetAwaiter().GetResult()
$discardedError = $errTask.GetAwaiter().GetResult()
$discardedError=$null
if ($safeOutput) { Write-Output $safeOutput }
if ($process.ExitCode -ne 0) { throw 'La exportacion se detuvo. Revisar el informe seguro; no hubo importacion ni reintentos automaticos.' }
