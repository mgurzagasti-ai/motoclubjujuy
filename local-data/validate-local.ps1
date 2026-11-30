param([switch]$Resume)
$ErrorActionPreference = 'Stop'
$private = 'C:\MotoClubData\Private'
$projectRoot = Split-Path $PSScriptRoot -Parent
$outputPath = Join-Path $projectRoot '.postgres-local-validation.json'
if ((Test-Path -LiteralPath $outputPath) -and -not $Resume) { throw 'Ya hay un informe de validación. No se repite automáticamente; revisar el informe existente.' }
if ($Resume) {
  $previous = Get-Content -LiteralPath $outputPath -Raw | ConvertFrom-Json
  if ($previous.ok -or -not $previous.syntheticDataRemoved) { throw 'La validación ya terminó o falta confirmar la limpieza; no se continúa.' }
}
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction Stop)
if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'PostgreSQL no escucha exclusivamente en 127.0.0.1:5432.' }
$credentials = @{}
foreach ($role in @('bootstrap','migration','runtime')) {
  $credentials[$role] = Import-Clixml -LiteralPath (Join-Path $private ('mcj_' + $role + '.credential.xml'))
}
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'C:\Program Files\nodejs\node.exe'
$psi.Arguments = '"' + (Join-Path $PSScriptRoot 'validate.mjs') + '"'
if ($Resume) { $psi.Arguments += ' --resume' }
$psi.WorkingDirectory = $projectRoot
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
foreach ($role in @('bootstrap','migration','runtime')) { $psi.EnvironmentVariables['MCJ_PG_' + $role.ToUpperInvariant() + '_PASSWORD'] = $credentials[$role].GetNetworkCredential().Password }
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $psi
[void]$process.Start()
$outTask = $process.StandardOutput.ReadToEndAsync()
$errTask = $process.StandardError.ReadToEndAsync()
$process.WaitForExit()
$output = $outTask.GetAwaiter().GetResult()
$errorText = $errTask.GetAwaiter().GetResult()
foreach ($credential in $credentials.Values) {
  $output = $output.Replace($credential.GetNetworkCredential().Password,'[REDACTED]')
  $errorText = $errorText.Replace($credential.GetNetworkCredential().Password,'[REDACTED]')
}
Write-Output $output
if ($errorText) { Write-Output $errorText }
if ($process.ExitCode -ne 0) { throw 'Falló la única validación local. Revisar el informe; no se ejecutó una segunda pasada.' }
