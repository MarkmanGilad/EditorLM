param(
  [Parameter(Mandatory=$true)][ValidateSet('protect','unprotect','secure-directory')][string]$Action,
  [string]$Directory
)
$ErrorActionPreference = 'Stop'
if ($Action -eq 'secure-directory') {
  if (-not [System.IO.Path]::IsPathRooted($Directory) -or (Test-Path -LiteralPath $Directory)) { throw 'A new absolute key directory is required.' }
  $item = New-Item -ItemType Directory -Path $Directory
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.SetOwner($sid)
  $acl.AddAccessRule($rule)
  # Use the Windows .NET API directly; a parent PowerShell 7 process may supply
  # a module search path incompatible with Windows PowerShell's Set-Acl module.
  $item.SetAccessControl($acl)
  exit 0
}
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
try {
  if ($Action -eq 'protect') {
    $result = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
  } else {
    $result = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')
  }
  [Console]::Out.Write([Convert]::ToBase64String($result))
} finally {
  [Array]::Clear($bytes, 0, $bytes.Length)
  if ($result) { [Array]::Clear($result, 0, $result.Length) }
}
