$ErrorActionPreference = 'Stop'
$credential = Import-Clixml -LiteralPath 'C:\MotoClubData\Private\mcj_migration.credential.xml'
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'C:\Program Files\nodejs\node.exe'
$psi.Arguments = '"' + (Join-Path $PSScriptRoot 'compare-export-local.mjs') + '"'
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
$payload = @{user=$credential.UserName;password=$credential.GetNetworkCredential().Password} | ConvertTo-Json -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
$process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
$process.StandardInput.Close()
[Array]::Clear($bytes,0,$bytes.Length)
$payload=$null
$process.WaitForExit()
$output=$outTask.GetAwaiter().GetResult()
$discardedError=$errTask.GetAwaiter().GetResult()
$discardedError=$null
if ($output) { Write-Output $output }
if ($process.ExitCode -ne 0) { throw 'La comparación local se detuvo; no se importaron datos.' }
