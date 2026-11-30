$ErrorActionPreference='Stop'
$private='C:\MotoClubData\Private'
$psi=New-Object Diagnostics.ProcessStartInfo
$psi.FileName='C:\Program Files\nodejs\node.exe'
$psi.Arguments='"'+(Join-Path $PSScriptRoot 'read-existing-vercel-config.mjs')+'"'
$psi.WorkingDirectory=Split-Path $PSScriptRoot -Parent
$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
foreach($name in @('NODE_DEBUG','NODE_OPTIONS','NODE_TLS_REJECT_UNAUTHORIZED')){$psi.EnvironmentVariables.Remove($name)}
$child=New-Object Diagnostics.Process;$child.StartInfo=$psi
[void]$child.Start()
$outTask=$child.StandardOutput.ReadToEndAsync();$errTask=$child.StandardError.ReadToEndAsync()
$child.WaitForExit()
$json=$outTask.GetAwaiter().GetResult();$discarded=$errTask.GetAwaiter().GetResult();$discarded=$null
try{$payload=$json|ConvertFrom-Json}catch{throw 'No se pudo leer el resultado privado de Vercel; no se mostraron valores.'}
$secure=ConvertTo-SecureString $json -AsPlainText -Force
try{[IO.File]::WriteAllText((Join-Path $private 'existing-vercel-config.dpapi'),($secure|ConvertFrom-SecureString))}finally{$secure.Dispose()}
$json=$null
[IO.File]::WriteAllText((Join-Path $private 'existing-vercel-config-report.json'),($payload.report|ConvertTo-Json -Depth 8))
$payload.report|ConvertTo-Json -Depth 8 -Compress
$payload=$null
