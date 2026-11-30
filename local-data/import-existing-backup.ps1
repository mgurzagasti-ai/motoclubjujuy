$ErrorActionPreference = 'Stop'
$private = 'C:\MotoClubData\Private'
$credential = Import-Clixml -LiteralPath (Join-Path $private 'mcj_migration.credential.xml')
$secure = ConvertTo-SecureString ([System.IO.File]::ReadAllText((Join-Path $private 'supabase-session-pooler.dpapi')))
$pointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $configured = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) | ConvertFrom-Json }
finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
$uri = [uri]$configured.uri
if ($uri.DnsSafeHost -notmatch '^[a-zA-Z0-9-]+\.pooler\.supabase\.com$') { throw 'La referencia de proyecto configurada no es de Supabase Session Pooler.' }
$userName = [uri]::UnescapeDataString(($uri.UserInfo -split ':',2)[0])
$projectRef = ($userName -split '\.')[-1]
if ($projectRef -notmatch '^[a-z0-9-]{10,64}$') { throw 'No se pudo identificar el proyecto Auth existente; no se importo nada.' }
$issuer = 'https://' + $projectRef + '.supabase.co/auth/v1'
$configured=$null; $uri=$null
# El origen no se contacta. Solo se usa su identificador para los FK de identidad locales.
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'C:\Program Files\nodejs\node.exe'
$psi.Arguments = '"' + (Join-Path $PSScriptRoot 'import-existing-backup.mjs') + '"'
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
$payload = @{user=$credential.UserName;password=$credential.GetNetworkCredential().Password;issuer=$issuer} | ConvertTo-Json -Compress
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
if ($process.ExitCode -ne 0) { throw 'La importacion no se confirmo. Revisar el resultado seguro; no se reintento.' }
