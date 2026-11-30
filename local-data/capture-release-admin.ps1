$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form=New-Object Windows.Forms.Form
$form.Text='Moto Club Jujuy - ADMIN existente para verificacion'
$form.Size=New-Object Drawing.Size(520,290)
$form.StartPosition='CenterScreen';$form.TopMost=$true;$form.FormBorderStyle='FixedDialog';$form.MaximizeBox=$false
$info=New-Object Windows.Forms.Label
$info.Location=New-Object Drawing.Point(18,15);$info.Size=New-Object Drawing.Size(470,55)
$info.Text='Ingresar usuario y contrasena ADMIN actuales. No se crean ni cambian credenciales. Se guardan cifradas solo para la comprobacion de este despliegue.'
$form.Controls.Add($info)
$fields=@{}
$y=80
foreach($name in @('Usuario','Contrasena')){
 $label=New-Object Windows.Forms.Label;$label.Text=$name;$label.Location=New-Object Drawing.Point(18,$y);$label.Size=New-Object Drawing.Size(100,25);$form.Controls.Add($label)
 $field=New-Object Windows.Forms.TextBox;$field.Location=New-Object Drawing.Point(130,$y);$field.Size=New-Object Drawing.Size(345,25);$field.UseSystemPasswordChar=$true;$form.Controls.Add($field);$fields[$name]=$field;$y+=40
}
$button=New-Object Windows.Forms.Button;$button.Text='Guardar cifrado';$button.Location=New-Object Drawing.Point(300,180);$button.Size=New-Object Drawing.Size(175,35)
$form.Controls.Add($button)
$button.Add_Click({
 if([string]::IsNullOrWhiteSpace($fields.Usuario.Text) -or [string]::IsNullOrWhiteSpace($fields.Contrasena.Text)){return}
 try{
  $path='C:\MotoClubData\Private\release-admin-existing.dpapi'
  if(Test-Path -LiteralPath $path){throw 'Ya hay una entrada pendiente; no se reemplazo.'}
  $plain=@{username=$fields.Usuario.Text;password=$fields.Contrasena.Text}|ConvertTo-Json -Compress
  $secure=ConvertTo-SecureString $plain -AsPlainText -Force
  try{[IO.File]::WriteAllText($path,(ConvertFrom-SecureString $secure),[Text.Encoding]::ASCII)}finally{$secure.Dispose();$plain=$null}
  $fields.Usuario.Clear();$fields.Contrasena.Clear();$form.DialogResult='OK';$form.Close()
 }catch{[void][Windows.Forms.MessageBox]::Show('No se pudo guardar la entrada protegida. No se mostraron valores.','Moto Club Jujuy')}
})
$form.AcceptButton=$button
$form.Add_Shown({$form.WindowState='Normal';$form.Show();$form.BringToFront();$form.Activate();$fields.Usuario.Focus()})
[void]$form.ShowDialog()
$form.Dispose()
