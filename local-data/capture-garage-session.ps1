$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$private='C:\MotoClubData\Private'
$form=New-Object Windows.Forms.Form
$form.Text='Moto Club Jujuy - sesion Garage existente'
$form.Size=New-Object Drawing.Size(650,370)
$form.StartPosition='CenterScreen';$form.TopMost=$true;$form.FormBorderStyle='FixedDialog';$form.MaximizeBox=$false
$description=New-Object Windows.Forms.Label
$description.Location=New-Object Drawing.Point(20,18);$description.Size=New-Object Drawing.Size(600,115)
$description.Text="Usar una sesion que YA este iniciada. No iniciar ni refrescar otra.`r`n`r`nEn el navegador: F12 > Application/Almacenamiento > Local Storage del sitio.`r`nElegir sb-...-auth-token y copiar solo access_token. Tambien se admite el JSON`r`nexistente: se conserva unicamente access_token, nunca refresh_token.`r`nNo pegar contrasenas ni claves anon/service_role. No enviar valores al chat."
$form.Controls.Add($description)
$label=New-Object Windows.Forms.Label;$label.Text='Token existente (entrada oculta):';$label.Location=New-Object Drawing.Point(20,145);$label.Size=New-Object Drawing.Size(590,24);$form.Controls.Add($label)
$box=New-Object Windows.Forms.TextBox;$box.Location=New-Object Drawing.Point(20,176);$box.Size=New-Object Drawing.Size(590,25);$box.UseSystemPasswordChar=$true;$box.MaxLength=40000;$form.Controls.Add($box)
$notice=New-Object Windows.Forms.Label;$notice.Text='Se guardara cifrado fuera del repositorio para UNA consulta de solo lectura.';$notice.Location=New-Object Drawing.Point(20,217);$notice.Size=New-Object Drawing.Size(590,35);$form.Controls.Add($notice)
$save=New-Object Windows.Forms.Button;$save.Text='Guardar token existente';$save.Location=New-Object Drawing.Point(265,270);$save.Size=New-Object Drawing.Size(200,32);$form.Controls.Add($save)
$cancel=New-Object Windows.Forms.Button;$cancel.Text='Cancelar';$cancel.Location=New-Object Drawing.Point(485,270);$cancel.Size=New-Object Drawing.Size(125,32);$form.Controls.Add($cancel)
$cancel.Add_Click({$box.Clear();$form.Close()})
$save.Add_Click({
  try {
    $raw=$box.Text.Trim();$token=$raw
    if($raw.StartsWith('{')){$parsed=$raw|ConvertFrom-Json;$token=[string]$parsed.access_token;$parsed=$null}
    $token=($token -replace '^Bearer\s+','').Trim().Trim('"').Trim("'")
    if($token.Length -gt 8192 -or $token -notmatch '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'){throw 'invalid'}
    $part=($token -split '\.')[1].Replace('-','+').Replace('_','/')
    while($part.Length%4){$part+='='}
    $claims=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($part))|ConvertFrom-Json
    if($claims.role -ne 'authenticated' -or $claims.iss -notmatch '^https://[a-z0-9-]+\.supabase\.co/auth/v1$' -or $claims.sub -notmatch '^[a-f0-9-]{36}$' -or [long]$claims.exp -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()+60){throw 'invalid'}
    $secure=ConvertTo-SecureString $token -AsPlainText -Force
    try{[IO.File]::WriteAllText((Join-Path $private 'garage-readonly-session.dpapi'),($secure|ConvertFrom-SecureString))}finally{$secure.Dispose()}
    [IO.File]::WriteAllText((Join-Path $private 'garage-readonly-session-status.json'),(@{saved=$true;expiresAt=[long]$claims.exp;storedAt=(Get-Date).ToUniversalTime().ToString('o');source='existing-browser-session';newSessionCreated=$false}|ConvertTo-Json))
    if([Windows.Forms.Clipboard]::ContainsText() -and [Windows.Forms.Clipboard]::GetText() -eq $raw){[Windows.Forms.Clipboard]::Clear()}
    $box.Clear();$token=$null;$raw=$null;$claims=$null
    [Windows.Forms.MessageBox]::Show('Token existente guardado de forma cifrada. No se inicio ninguna sesion.','Moto Club Jujuy')|Out-Null
    $form.Close()
  } catch {[Windows.Forms.MessageBox]::Show('No se guardo. Revisar que sea access_token de una sesion Garage existente, vigente y del proyecto correcto. No usar refresh_token ni claves del proyecto.','Revisar token')|Out-Null}
})
$form.AcceptButton=$save;$form.CancelButton=$cancel
[void]$form.ShowDialog()
$box.Clear();$form.Dispose()
