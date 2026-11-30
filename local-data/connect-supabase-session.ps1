$ErrorActionPreference = 'Stop'
$private = 'C:\MotoClubData\Private'
$secretPath = Join-Path $private 'supabase-session-pooler.dpapi'
$reportPath = Join-Path $private 'supabase-session-pooler-check.json'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$script:encryptedInput = $null
$report = @{ ok=$false; connectionAttempts=0; credentialsSaved=$false; exportPerformed=$false; persistentChanges=$false; checkedAt=(Get-Date).ToUniversalTime().ToString('o') }

function Protect-LocalFile([string]$Path) {
  $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl = New-Object System.Security.AccessControl.FileSecurity
  $acl.SetOwner($owner)
  $acl.SetAccessRuleProtection($true,$false)
  foreach ($sid in @($owner,(New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-18'),(New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-32-544'))) {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')))
  }
  Set-Acl -LiteralPath $Path -AclObject $acl
}

try {
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  if ($identity.Name -match 'CodexSandbox' -or -not [Environment]::UserInteractive) { throw 'INTERACTIVE_USER_REQUIRED' }
  if (-not (Test-Path -LiteralPath $private)) { throw 'PROTECTED_DIRECTORY_REQUIRED' }
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'Moto Club Jujuy - Supabase Session Pooler'
  $form.ClientSize = New-Object System.Drawing.Size(700,370)
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.TopMost = $true
  $info = New-Object System.Windows.Forms.Label
  $info.Location = New-Object System.Drawing.Point(20,15)
  $info.Size = New-Object System.Drawing.Size(660,55)
  $info.Text = "En Supabase: Connect > Session pooler (puerto 5432).`nPegue la URI y escriba la clave de PostgreSQL por separado. Ambos campos quedan ocultos."
  $uriLabel = New-Object System.Windows.Forms.Label
  $uriLabel.Location = New-Object System.Drawing.Point(20,78)
  $uriLabel.Size = New-Object System.Drawing.Size(650,20)
  $uriLabel.Text = 'URI de Session Pooler'
  $uriBox = New-Object System.Windows.Forms.TextBox
  $uriBox.Location = New-Object System.Drawing.Point(20,102)
  $uriBox.Size = New-Object System.Drawing.Size(655,26)
  $uriBox.MaxLength = 8192
  $uriBox.UseSystemPasswordChar = $true
  $passwordLabel = New-Object System.Windows.Forms.Label
  $passwordLabel.Location = New-Object System.Drawing.Point(20,145)
  $passwordLabel.Size = New-Object System.Drawing.Size(650,20)
  $passwordLabel.Text = 'Clave de PostgreSQL (no la API key de Supabase)'
  $passwordBox = New-Object System.Windows.Forms.TextBox
  $passwordBox.Location = New-Object System.Drawing.Point(20,169)
  $passwordBox.Size = New-Object System.Drawing.Size(655,26)
  $passwordBox.MaxLength = 8192
  $passwordBox.UseSystemPasswordChar = $true
  $caLabel = New-Object System.Windows.Forms.Label
  $caLabel.Location = New-Object System.Drawing.Point(20,210)
  $caLabel.Size = New-Object System.Drawing.Size(650,20)
  $caLabel.Text = 'Certificado CA de Supabase (.crt/.pem), opcional si ya es de confianza'
  $caBox = New-Object System.Windows.Forms.TextBox
  $caBox.Location = New-Object System.Drawing.Point(20,234)
  $caBox.Size = New-Object System.Drawing.Size(540,26)
  $caBox.ReadOnly = $true
  $browse = New-Object System.Windows.Forms.Button
  $browse.Location = New-Object System.Drawing.Point(570,231)
  $browse.Size = New-Object System.Drawing.Size(105,30)
  $browse.Text = 'Seleccionar'
  $browse.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Filter = 'Certificado CA (*.crt;*.pem)|*.crt;*.pem'
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $caBox.Text = $dialog.FileName }
    $dialog.Dispose()
  })
  $replace = New-Object System.Windows.Forms.CheckBox
  $replace.Location = New-Object System.Drawing.Point(20,274)
  $replace.Size = New-Object System.Drawing.Size(650,24)
  $replace.Text = 'Confirmo reemplazar la credencial local cifrada existente'
  $replace.Visible = Test-Path -LiteralPath $secretPath
  $save = New-Object System.Windows.Forms.Button
  $save.Location = New-Object System.Drawing.Point(335,315)
  $save.Size = New-Object System.Drawing.Size(215,34)
  $save.Text = 'Guardar y verificar una vez'
  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Location = New-Object System.Drawing.Point(565,315)
  $cancel.Size = New-Object System.Drawing.Size(110,34)
  $cancel.Text = 'Cancelar'
  $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $form.AcceptButton = $save
  $form.CancelButton = $cancel
  $save.Add_Click({
    try {
      $uri = $null
      if (-not [uri]::TryCreate($uriBox.Text.Trim(),[UriKind]::Absolute,[ref]$uri)) { throw 'INVALID_URI' }
      if ($uri.Scheme -notin @('postgres','postgresql') -or $uri.DnsSafeHost -notmatch '^[a-zA-Z0-9-]+\.pooler\.supabase\.com$' -or $uri.Port -notin @(-1,5432)) { throw 'INVALID_SESSION_POOLER' }
      $userName = [uri]::UnescapeDataString(($uri.UserInfo -split ':',2)[0])
      $database = [uri]::UnescapeDataString($uri.AbsolutePath.TrimStart('/'))
      if (-not $userName -or $userName -notmatch '\.' -or -not $database -or -not $passwordBox.Text) { throw 'MISSING_INPUT' }
      if ((Test-Path -LiteralPath $secretPath) -and -not $replace.Checked) { throw 'REPLACEMENT_NOT_CONFIRMED' }
      $normalizedUri = 'postgresql://' + [uri]::EscapeDataString($userName) + '@' + $uri.DnsSafeHost.ToLowerInvariant() + ':5432/' + [uri]::EscapeDataString($database)
      $payload = @{ uri=$normalizedUri; password=$passwordBox.Text }
      if ($caBox.Text) {
        $certificate = [System.IO.File]::ReadAllText($caBox.Text)
        if (-not $certificate.Contains('-----BEGIN CERTIFICATE-----') -or $certificate.Contains('PRIVATE KEY')) { throw 'INVALID_CA' }
        $payload.ca = $certificate
      }
      $serialized = $payload | ConvertTo-Json -Compress
      $secure = ConvertTo-SecureString $serialized -AsPlainText -Force
      try { $script:encryptedInput = ConvertFrom-SecureString $secure } finally { $secure.Dispose() }
      $payload = $null; $serialized = $null; $uri = $null; $normalizedUri = $null
      $uriBox.Clear(); $passwordBox.Clear()
      $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
      $form.Close()
    } catch {
      [void][System.Windows.Forms.MessageBox]::Show('Revise la URI de Session Pooler (5432), el usuario con referencia del proyecto y la clave. Si existe una credencial, confirme su reemplazo. El CA opcional debe ser un certificado PEM. No se intento una conexion.','Revisar campos',[System.Windows.Forms.MessageBoxButtons]::OK,[System.Windows.Forms.MessageBoxIcon]::Information)
    }
  })
  $form.Controls.AddRange(@($info,$uriLabel,$uriBox,$passwordLabel,$passwordBox,$caLabel,$caBox,$browse,$replace,$save,$cancel))
  $decision = $form.ShowDialog()
  $uriBox.Clear(); $passwordBox.Clear(); $form.Dispose()
  if ($decision -ne [System.Windows.Forms.DialogResult]::OK -or -not $script:encryptedInput) {
    $report.reason = 'input_cancelled'
  } else {
    # The file contains DPAPI ciphertext for BOTH URI and password, not a plaintext username.
    [System.IO.File]::WriteAllText($secretPath,$script:encryptedInput,$utf8)
    Protect-LocalFile $secretPath
    $script:encryptedInput = $null
    $report.credentialsSaved = $true
    $secure = ConvertTo-SecureString ([System.IO.File]::ReadAllText($secretPath,$utf8))
    $pointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'C:\Program Files\nodejs\node.exe'
    $psi.Arguments = '"' + (Join-Path $PSScriptRoot 'check-supabase-session.mjs') + '"'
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
    $bytes = $utf8.GetBytes($plain)
    $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
    $process.StandardInput.Close()
    [Array]::Clear($bytes,0,$bytes.Length)
    $plain = $null
    $process.WaitForExit()
    $safeOutput = $outTask.GetAwaiter().GetResult()
    $discardedError = $errTask.GetAwaiter().GetResult()
    # Never forward raw stderr, which may contain details from a driver/OS error.
    $discardedError = $null
    try {
      $checked = $safeOutput | ConvertFrom-Json
      foreach ($property in $checked.PSObject.Properties) { $report[$property.Name] = $property.Value }
    } catch { $report.reason = 'verification_process_failed'; $report.connectionAttempts = 1 }
  }
} catch {
  $report.reason = 'secure_input_or_storage_unavailable'
} finally {
  if (Test-Path -LiteralPath $private) {
    [System.IO.File]::WriteAllText($reportPath,($report | ConvertTo-Json -Depth 4),$utf8)
    Protect-LocalFile $reportPath
  }
}
if ($report.ok) {
  Write-Output 'Conexion Session Pooler correcta: TLS verificado y sesion/transaccion de solo lectura. Una conexion; sin exportacion ni cambios persistentes.'
} elseif ($report.reason -eq 'input_cancelled') {
  Write-Output 'Ingreso cancelado. No se intento ninguna conexion.'
} else {
  Write-Output ('Conexion no verificada. Motivo seguro: ' + $report.reason + '; intentos: ' + $report.connectionAttempts + '. No se reintento.')
}
