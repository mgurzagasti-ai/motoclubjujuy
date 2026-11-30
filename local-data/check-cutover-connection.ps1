$ErrorActionPreference='Stop'
$secretSecure=ConvertTo-SecureString ([IO.File]::ReadAllText('C:\MotoClubData\Private\data-api-secret.dpapi'))
$pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
try{$secret=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer);$secretSecure.Dispose()}
$psi=New-Object Diagnostics.ProcessStartInfo
$psi.FileName='C:\Program Files\nodejs\node.exe';$psi.Arguments='"'+(Join-Path $PSScriptRoot 'check-cutover-connection.mjs')+'"'
$psi.WorkingDirectory=Split-Path $PSScriptRoot -Parent;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
$psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
foreach($variable in @('NODE_OPTIONS','NODE_DEBUG','NODE_TLS_REJECT_UNAUTHORIZED')){$psi.EnvironmentVariables.Remove($variable)}
$child=[Diagnostics.Process]::Start($psi)
$outTask=$child.StandardOutput.ReadToEndAsync();$errTask=$child.StandardError.ReadToEndAsync()
$bytes=[Text.Encoding]::UTF8.GetBytes((@{secret=$secret}|ConvertTo-Json -Compress));$child.StandardInput.BaseStream.Write($bytes,0,$bytes.Length);$child.StandardInput.Close()
[Array]::Clear($bytes,0,$bytes.Length);$secret=$null
$child.WaitForExit();$output=$outTask.GetAwaiter().GetResult();$null=$errTask.GetAwaiter().GetResult()
if($output){Write-Output $output}
exit $child.ExitCode
