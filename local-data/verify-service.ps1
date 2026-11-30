param([Parameter(Mandatory=$true)][string]$RunId)
$ErrorActionPreference = 'Stop'
$root = 'C:\MotoClubData'
$resultPath = Join-Path $root 'postgres-service-result.json'
$result = Get-Content -LiteralPath $resultPath -Raw | ConvertFrom-Json
if ($result.runId -ne $RunId -or -not $result.ok) { throw ('El registro del servicio no terminó correctamente: ' + $result.error) }
if ($result.databaseVerified) { throw 'La respuesta de la base ya fue comprobada; no se repite.' }
$services = @(Get-CimInstance Win32_Service | Where-Object { $_.PathName -and $_.PathName.Replace('/','\').IndexOf('C:\MotoClubData\PostgreSQL',[StringComparison]::OrdinalIgnoreCase) -ge 0 })
if ($services.Count -ne 1 -or $services[0].Name -ne $result.serviceName -or $services[0].State -ne 'Running' -or $services[0].StartMode -ne 'Auto') { throw 'No hay un único servicio en ejecución con inicio automático.' }
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction Stop)
if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'La escucha no está limitada a 127.0.0.1:5432.' }
$ancestorId = $listeners[0].OwningProcess
$owned = $false
for ($level=0; $level -lt 8 -and $ancestorId -gt 0; $level++) {
  if ($ancestorId -eq $services[0].ProcessId) { $owned=$true; break }
  $entry = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $ancestorId)
  if (-not $entry) { break }
  $ancestorId = $entry.ParentProcessId
}
if (-not $owned) { throw 'El proceso que escucha no pertenece al servicio.' }

# Una conexión y un único SELECT de solo lectura, con la credencial existente.
$credential = Import-Clixml -LiteralPath (Join-Path $root 'Private\mcj_runtime.credential.xml')
$query = "select json_build_object('database',current_database(),'address',host(inet_server_addr()),'port',inet_server_port(),'listen',current_setting('listen_addresses'),'user',current_user);"
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = Join-Path $root 'Tools\PostgreSQL18\pgsql\bin\psql.exe'
$psi.Arguments = '-X -w -q -A -t --host=127.0.0.1 --port=5432 --dbname=motoclubjujuy --username=mcj_runtime --set=ON_ERROR_STOP=1'
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.EnvironmentVariables['PGPASSWORD'] = $credential.GetNetworkCredential().Password
$psi.EnvironmentVariables['PGCONNECT_TIMEOUT'] = '10'
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $psi
[void]$process.Start()
$outTask = $process.StandardOutput.ReadToEndAsync()
$errTask = $process.StandardError.ReadToEndAsync()
$process.StandardInput.WriteLine($query)
$process.StandardInput.Close()
$process.WaitForExit()
$output = $outTask.GetAwaiter().GetResult()
$errorText = $errTask.GetAwaiter().GetResult().Replace($credential.GetNetworkCredential().Password,'[REDACTED]')
if ($process.ExitCode -ne 0) { throw ('Falló la conexión de verificación: ' + $errorText) }
$database = $output.Trim() | ConvertFrom-Json
if ($database.database -ne 'motoclubjujuy' -or $database.address -ne '127.0.0.1' -or $database.port -ne 5432 -or $database.listen -ne '127.0.0.1') { throw 'La base no respondió con los parámetros esperados.' }
$result | Add-Member -NotePropertyName databaseVerified -NotePropertyValue $true -Force
$result | Add-Member -NotePropertyName verification -NotePropertyValue $database -Force
$result | Add-Member -NotePropertyName verifiedAt -NotePropertyValue ((Get-Date).ToUniversalTime().ToString('o')) -Force
[System.IO.File]::WriteAllText($resultPath,($result | ConvertTo-Json -Depth 5),(New-Object System.Text.UTF8Encoding($false)))
Write-Output ('Servicio: ' + $result.serviceName + '; estado: Running; inicio: Automatic; escucha: 127.0.0.1:5432; base motoclubjujuy: responde.')
