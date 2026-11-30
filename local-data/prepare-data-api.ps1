$ErrorActionPreference = 'Stop'
$private = 'C:\MotoClubData\Private'
$secretPath = Join-Path $private 'data-api-secret.dpapi'
if (-not (Test-Path -LiteralPath $secretPath)) {
  $random = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($random) } finally { $rng.Dispose() }
  $newSecret = [BitConverter]::ToString($random).Replace('-','').ToLowerInvariant()
  $protected = ConvertTo-SecureString $newSecret -AsPlainText -Force
  [IO.File]::WriteAllText($secretPath,($protected | ConvertFrom-SecureString))
  $newSecret=$null; $protected.Dispose(); [Array]::Clear($random,0,$random.Length)
}
$secure = ConvertTo-SecureString ([IO.File]::ReadAllText($secretPath))
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
$migration = Import-Clixml -LiteralPath (Join-Path $private 'mcj_migration.credential.xml')
$runtimeCredential = Import-Clixml -LiteralPath (Join-Path $private 'mcj_runtime.credential.xml')
$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName='C:\Program Files\nodejs\node.exe'
$psi.Arguments='"'+(Join-Path $PSScriptRoot 'prepare-data-api.mjs')+'"'
$psi.WorkingDirectory=Split-Path $PSScriptRoot -Parent
$psi.UseShellExecute=$false; $psi.CreateNoWindow=$true
$psi.RedirectStandardInput=$true; $psi.RedirectStandardOutput=$true; $psi.RedirectStandardError=$true
foreach($name in @('NODE_DEBUG','NODE_OPTIONS','PGPASSWORD')) { $psi.EnvironmentVariables.Remove($name) }
$process=New-Object Diagnostics.Process; $process.StartInfo=$psi
[void]$process.Start()
$outTask=$process.StandardOutput.ReadToEndAsync(); $errTask=$process.StandardError.ReadToEndAsync()
$payload=@{secret=$secret;migrationPassword=$migration.GetNetworkCredential().Password;runtimePassword=$runtimeCredential.GetNetworkCredential().Password}|ConvertTo-Json -Compress
$bytes=[Text.Encoding]::UTF8.GetBytes($payload)
$process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length); $process.StandardInput.Close()
[Array]::Clear($bytes,0,$bytes.Length); $payload=$null; $secret=$null
$process.WaitForExit()
$output=$outTask.GetAwaiter().GetResult(); $discarded=$errTask.GetAwaiter().GetResult(); $discarded=$null
if($output){Write-Output $output}
if($process.ExitCode -ne 0){throw 'La preparacion o validacion local no termino correctamente. No se repitio automaticamente.'}
