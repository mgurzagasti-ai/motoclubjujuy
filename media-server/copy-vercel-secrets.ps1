param()
$ErrorActionPreference='Stop'
# Read-only local UI. No network calls, files containing plaintext, or Vercel changes.
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $arguments=@('-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',('"'+$PSCommandPath+'"'))
  try {[void](Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Normal -ArgumentList $arguments)} catch {}
  return
}
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$script:secrets=@{}
$script:lastCopiedName=$null
$script:clipboardData=$null
$script:clipboardStreams=@()
$script:deadline=[DateTime]::MinValue

try {
  $cipher=[IO.File]::ReadAllBytes('C:\MotoClubData\MediaAPI\config\service.dpapi')
  $entropy=[Text.Encoding]::UTF8.GetBytes('MotoClubJujuyMediaAPI-v1')
  $clear=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$entropy,[Security.Cryptography.DataProtectionScope]::LocalMachine)
  try {
    $json=[Text.Encoding]::UTF8.GetString($clear)
    # Use .NET directly: never pipe plaintext configuration into PowerShell cmdlets.
    foreach($name in @('DATA_API_SECRET','MEDIA_SERVER_SECRET')) {
      $pattern='"'+$name+'"\s*:\s*"([a-fA-F0-9]{64})"'
      $keyMatches=[regex]::Matches($json,$pattern)
      if($keyMatches.Count -ne 1){throw 'SECRET_NOT_FOUND'}
      $script:secrets[$name]=$keyMatches[0].Groups[1].Value
    }
  } finally {[Array]::Clear($clear,0,$clear.Length);$clear=$null;$json=$null;$keyMatches=$null}
} catch {
  [void][Windows.Forms.MessageBox]::Show('No se pudieron abrir los secretos existentes. Revisar permisos de administrador y almacenamiento protegido. No se cambiaron claves.','Moto Club Jujuy')
  return
}

function Clear-OwnedClipboard {
  if($script:lastCopiedName) {
    if([Windows.Forms.Clipboard]::ContainsText() -and [Windows.Forms.Clipboard]::GetText() -ceq $script:secrets[$script:lastCopiedName]) {
      [Windows.Forms.Clipboard]::Clear()
    }
  }
  $script:lastCopiedName=$null
  $script:clipboardData=$null
  foreach($stream in $script:clipboardStreams){$stream.Dispose()}
  $script:clipboardStreams=@()
  $script:deadline=[DateTime]::MinValue
}
function Copy-ExistingSecret([string]$Name) {
  try {
    Clear-OwnedClipboard
    $data=New-Object Windows.Forms.DataObject
    $data.SetText($script:secrets[$Name],[Windows.Forms.TextDataFormat]::UnicodeText)
    # Windows consumes these registered formats as raw serialized DWORDs.
    foreach($format in @('CanIncludeInClipboardHistory','CanUploadToCloudClipboard')) {
      $stream=New-Object IO.MemoryStream
      $zeroBytes=[BitConverter]::GetBytes([uint32]0)
      $stream.Write($zeroBytes,0,$zeroBytes.Length);$stream.Position=0
      $data.SetData($format,$false,$stream)
      $script:clipboardStreams+=$stream
    }
    $script:clipboardData=$data
    $script:lastCopiedName=$Name
    $script:deadline=[DateTime]::UtcNow.AddSeconds(60)
    [Windows.Forms.Clipboard]::SetDataObject($data,$false,10,100)
    # Refuse to leave a secret if Windows did not retain the privacy markers.
    $placed=[Windows.Forms.Clipboard]::GetDataObject()
    foreach($format in @('CanIncludeInClipboardHistory','CanUploadToCloudClipboard')) {
      $marker=$placed.GetData($format,$false)
      if($marker -is [IO.MemoryStream]){$bytes=$marker.ToArray()}
      elseif($marker -is [byte[]]){$bytes=$marker}
      else{throw 'CLIPBOARD_PRIVACY_MARKER_MISSING'}
      if($bytes.Length -ne 4 -or [BitConverter]::ToUInt32($bytes,0) -ne 0){throw 'CLIPBOARD_PRIVACY_MARKER_INVALID'}
    }
    $status.Text=$Name+' copiado. Pegalo en su campo Secret de Vercel. Se borra en 60 segundos.'
  } catch {
    try{Clear-OwnedClipboard}catch{}
    $status.Text='No se copio. El portapapeles puede estar ocupado. Volve a pulsar el boton.'
  }
}

$form=New-Object Windows.Forms.Form
$form.Text='Moto Club Jujuy - copiar secretos existentes a Vercel'
$form.Size=New-Object Drawing.Size(720,340)
$form.StartPosition='CenterScreen';$form.FormBorderStyle='FixedDialog';$form.MaximizeBox=$false;$form.TopMost=$true
$instructions=New-Object Windows.Forms.Label
$instructions.Location=New-Object Drawing.Point(20,18);$instructions.Size=New-Object Drawing.Size(665,80)
$instructions.Text="En Vercel: proyecto motoclubjujuy > Settings > Environment Variables.`r`nCrear cada variable en Production, tipo Secret (Sensitive).`r`nPreparar el campo, copiar desde aqui, pegar con Ctrl+V y guardar. No redeploy.`r`nLos botones leen las claves actuales; no las muestran ni generan otras."
$form.Controls.Add($instructions)
$dataButton=New-Object Windows.Forms.Button
$dataButton.Text='Copiar DATA_API_SECRET';$dataButton.Location=New-Object Drawing.Point(20,115);$dataButton.Size=New-Object Drawing.Size(320,42)
$dataButton.Add_Click({Copy-ExistingSecret -Name 'DATA_API_SECRET'});$form.Controls.Add($dataButton)
$mediaButton=New-Object Windows.Forms.Button
$mediaButton.Text='Copiar MEDIA_SERVER_SECRET';$mediaButton.Location=New-Object Drawing.Point(365,115);$mediaButton.Size=New-Object Drawing.Size(320,42)
$mediaButton.Add_Click({Copy-ExistingSecret -Name 'MEDIA_SERVER_SECRET'});$form.Controls.Add($mediaButton)
$status=New-Object Windows.Forms.Label
$status.Location=New-Object Drawing.Point(20,175);$status.Size=New-Object Drawing.Size(665,45)
$status.Text='Solo memoria y portapapeles temporal. Historial y sincronizacion de Windows excluidos.'
$form.Controls.Add($status)
$close=New-Object Windows.Forms.Button
$close.Text='Limpiar portapapeles y cerrar';$close.Location=New-Object Drawing.Point(370,240);$close.Size=New-Object Drawing.Size(315,34)
$close.Add_Click({$form.Close()});$form.Controls.Add($close)
$timer=New-Object Windows.Forms.Timer;$timer.Interval=1000
$timer.Add_Tick({
  if($script:lastCopiedName -and [DateTime]::UtcNow -ge $script:deadline) {
    try{Clear-OwnedClipboard;$status.Text='Portapapeles limpiado. Podes volver a copiar si aun no pegaste el valor.'}catch{$status.Text='Portapapeles ocupado; se reintentara su limpieza.'}
  }
})
$form.Add_FormClosing({
  param($sender,$eventArgs)
  try{Clear-OwnedClipboard;$timer.Stop()}catch{$eventArgs.Cancel=$true;$status.Text='Portapapeles ocupado. Volve a pulsar cerrar para limpiarlo.'}
})
$timer.Start()
try{[void]$form.ShowDialog()}
finally {
  $timer.Stop();$timer.Dispose()
  try{Clear-OwnedClipboard}catch{}
  $script:secrets.Clear();$form.Dispose()
}
