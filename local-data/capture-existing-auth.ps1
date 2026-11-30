$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$private='C:\MotoClubData\Private'
$form=New-Object Windows.Forms.Form
$form.Text='Moto Club Jujuy - Supabase Auth existente'
$form.Size=New-Object Drawing.Size(710,460);$form.StartPosition='CenterScreen';$form.TopMost=$true;$form.FormBorderStyle='FixedDialog';$form.MaximizeBox=$false
$instructions=New-Object Windows.Forms.Label
$instructions.Location=New-Object Drawing.Point(20,15);$instructions.Size=New-Object Drawing.Size(655,85)
$instructions.Text="Vercel confirma estas variables como Sensitive pero no permite leer sus valores.`r`nPegar sus valores ORIGINALES desde la configuracion guardada o Supabase Dashboard.`r`nNo crear claves, no regenerarlas, no cambiar contrasenas ni compartirlas por chat.`r`nSe guardaran cifradas en esta PC, fuera del repositorio y sin mostrarlas en consola."
$form.Controls.Add($instructions)
$names=@('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY')
$boxes=@{}
for($index=0;$index -lt $names.Count;$index++) {
  $label=New-Object Windows.Forms.Label;$label.Text=$names[$index];$label.Location=New-Object Drawing.Point(20,(110+$index*70));$label.Size=New-Object Drawing.Size(650,23);$form.Controls.Add($label)
  $box=New-Object Windows.Forms.TextBox;$box.Location=New-Object Drawing.Point(20,(135+$index*70));$box.Size=New-Object Drawing.Size(650,25);$box.MaxLength=12000;$box.UseSystemPasswordChar=($index -gt 0);$form.Controls.Add($box);$boxes[$names[$index]]=$box
}
$save=New-Object Windows.Forms.Button;$save.Text='Guardar valores existentes';$save.Location=New-Object Drawing.Point(300,345);$save.Size=New-Object Drawing.Size(230,33);$form.Controls.Add($save)
$cancel=New-Object Windows.Forms.Button;$cancel.Text='Cancelar';$cancel.Location=New-Object Drawing.Point(550,345);$cancel.Size=New-Object Drawing.Size(120,33);$form.Controls.Add($cancel)
$cancel.Add_Click({foreach($box in $boxes.Values){$box.Clear()};$form.Close()})
$save.Add_Click({
  try {
    $values=@{}
    foreach($key in $names){$values[$key]=$boxes[$key].Text.Trim().Trim('"').Trim("'")}
    $values.NEXT_PUBLIC_SUPABASE_URL=$values.NEXT_PUBLIC_SUPABASE_URL.TrimEnd('/')
    if($values.NEXT_PUBLIC_SUPABASE_URL -notmatch '^https://([a-z0-9-]+)\.supabase\.co$'){throw 'invalid'}
    $projectRef=$Matches[1]
    foreach($key in @('NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY')) {
      $value=$values[$key];$isPublic=$key -eq 'NEXT_PUBLIC_SUPABASE_ANON_KEY'
      $prefix=if($isPublic){'^sb_publishable_[A-Za-z0-9_-]+$'}else{'^sb_secret_[A-Za-z0-9_-]+$'}
      if($value -match $prefix){continue}
      if($value -notmatch '^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'){throw 'invalid'}
      $part=($value -split '\.')[1].Replace('-','+').Replace('_','/');while($part.Length%4){$part+='='}
      $claims=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($part))|ConvertFrom-Json
      $expected=if($isPublic){'anon'}else{'service_role'}
      if($claims.role -ne $expected -or $claims.ref -ne $projectRef -or [long]$claims.exp -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()){throw 'invalid'}
    }
    $payload=@{values=$values;source='existing-values-entered-securely';storedAt=(Get-Date).ToUniversalTime().ToString('o');credentialsCreated=$false}|ConvertTo-Json -Depth 4 -Compress
    $secure=ConvertTo-SecureString $payload -AsPlainText -Force
    try{[IO.File]::WriteAllText((Join-Path $private 'existing-auth-input.dpapi'),($secure|ConvertFrom-SecureString))}finally{$secure.Dispose()}
    [IO.File]::WriteAllText((Join-Path $private 'existing-auth-input-status.json'),(@{saved=$true;keys=$names;credentialsCreated=$false;storedAt=(Get-Date).ToUniversalTime().ToString('o')}|ConvertTo-Json))
    if([Windows.Forms.Clipboard]::ContainsText() -and @($values.Values) -contains [Windows.Forms.Clipboard]::GetText()) {[Windows.Forms.Clipboard]::Clear()}
    foreach($box in $boxes.Values){$box.Clear()};$values=$null;$payload=$null;$value=$null;$claims=$null
    [Windows.Forms.MessageBox]::Show('Valores existentes guardados cifrados. No se cambio Vercel ni Supabase.','Moto Club Jujuy')|Out-Null
    $form.Close()
  } catch {[Windows.Forms.MessageBox]::Show('No se guardo. Revisar URL, tipo de claves existentes y que pertenezcan al mismo proyecto. No generar credenciales nuevas.','Revisar valores')|Out-Null}
})
$form.AcceptButton=$save;$form.CancelButton=$cancel
[void]$form.ShowDialog()
foreach($box in $boxes.Values){$box.Clear()};$form.Dispose()
