# Dot-source only from a private child pipe. Never print the returned object in a console.
function Read-MediaServiceConfiguration {
  $ErrorActionPreference='Stop'
  Add-Type -AssemblyName System.Security
  $path='C:\MotoClubData\MediaAPI\config\service.dpapi'
  $entropy=[Text.Encoding]::UTF8.GetBytes('MotoClubJujuyMediaAPI-v1')
  $encrypted=[IO.File]::ReadAllBytes($path)
  $plain=[Security.Cryptography.ProtectedData]::Unprotect($encrypted,$entropy,[Security.Cryptography.DataProtectionScope]::LocalMachine)
  try { return ([Text.Encoding]::UTF8.GetString($plain)|ConvertFrom-Json) }
  finally {[Array]::Clear($plain,0,$plain.Length)}
}
