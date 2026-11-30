param([switch]$ApplyAuthorizedCutover)
$ErrorActionPreference='Stop'
$private='C:\MotoClubData\Private'
$projectRoot=Split-Path $PSScriptRoot -Parent
$secure=ConvertTo-SecureString ([IO.File]::ReadAllText((Join-Path $private 'supabase-session-pooler.dpapi')))
$pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try{$source=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)|ConvertFrom-Json}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer);$secure.Dispose()}
$localCredential=Import-Clixml -LiteralPath (Join-Path $private 'mcj_migration.credential.xml')
$payload=@{source=$source;localPassword=$localCredential.GetNetworkCredential().Password}
if($ApplyAuthorizedCutover){$payload.applyAuthorized=$true}
foreach($file in @('.vercel\auth\auth.json','.vercel\project.json')){if(-not (Test-Path -LiteralPath (Join-Path $projectRoot $file))){continue};$data=[IO.File]::ReadAllText((Join-Path $projectRoot $file))|ConvertFrom-Json;if($file -like '*auth.json'){$payload.vercelToken=$data.token}else{$payload.vercelProject=@{projectId=$data.projectId;orgId=$data.orgId}}}
$psi=New-Object Diagnostics.ProcessStartInfo
$psi.FileName='C:\Program Files\nodejs\node.exe';$psi.Arguments='"'+(Join-Path $PSScriptRoot 'prepare-final-sync.mjs')+'"'
$psi.WorkingDirectory=$projectRoot;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
$psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
foreach($variable in @('NODE_OPTIONS','NODE_DEBUG','NODE_TLS_REJECT_UNAUTHORIZED','PGPASSWORD')){$psi.EnvironmentVariables.Remove($variable)}
$child=New-Object Diagnostics.Process;$child.StartInfo=$psi;[void]$child.Start()
$outTask=$child.StandardOutput.ReadToEndAsync();$errTask=$child.StandardError.ReadToEndAsync()
$bytes=[Text.Encoding]::UTF8.GetBytes(($payload|ConvertTo-Json -Depth 5 -Compress));$child.StandardInput.BaseStream.Write($bytes,0,$bytes.Length);$child.StandardInput.Close()
[Array]::Clear($bytes,0,$bytes.Length);$payload=$null;$source=$null
$child.WaitForExit();$output=$outTask.GetAwaiter().GetResult();$discarded=$errTask.GetAwaiter().GetResult();$discarded=$null
if($output){Write-Output $output}
if($child.ExitCode -ne 0){throw 'La preparacion se detuvo sin aplicar cambios; no se repitio la comparacion.'}
