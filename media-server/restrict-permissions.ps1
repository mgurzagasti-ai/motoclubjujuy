$ErrorActionPreference = 'Stop'
$mediaRoot = [System.IO.Path]::GetFullPath('C:\MotoClubMedia')
if ($mediaRoot -ne 'C:\MotoClubMedia') { throw 'Destino de permisos inesperado.' }
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$adminSid = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-32-544'
$systemSid = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-18'
New-Item -ItemType Directory -Path $mediaRoot -Force | Out-Null
foreach ($entry in @((Get-Item -LiteralPath $mediaRoot)) + @(Get-ChildItem -LiteralPath $mediaRoot -Force -Recurse)) {
  if ($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Se detectó un enlace en el almacenamiento; no se cambiaron permisos.' }
}
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetOwner($currentSid)
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($currentSid, $adminSid, $systemSid)) {
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $mediaRoot -AclObject $acl
# Reset descendants to the protected parent; never reset the root to C:\ permissions.
foreach ($child in Get-ChildItem -LiteralPath $mediaRoot -Force) {
  & icacls.exe $child.FullName /reset /T /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'No se pudieron restringir todos los archivos.' }
}
foreach ($file in @('.env.media.local', '.env.development.local')) {
  $path = Join-Path (Split-Path $PSScriptRoot -Parent) $file
  $fileAcl = New-Object System.Security.AccessControl.FileSecurity
  $fileAcl.SetOwner($currentSid)
  $fileAcl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($currentSid, $adminSid, $systemSid)) {
    $fileAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
  }
  Set-Acl -LiteralPath $path -AclObject $fileAcl
}
Write-Output 'Permisos restringidos al usuario actual, SYSTEM y Administradores; sin cambios de cuentas o servicios.'
