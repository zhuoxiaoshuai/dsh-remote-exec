[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

function DesktopProfile([string] $homeDir) {
  if (-not $homeDir) { return $null }
  return [System.IO.Path]::GetFullPath((Join-Path $homeDir 'profiles\desktop'))
}

function HasProfilePackage([string] $profileDir) {
  return $profileDir -and (Test-Path -LiteralPath (Join-Path $profileDir 'package.json') -PathType Leaf)
}

# Official DeepSeek Harness: $DSH_HOME, otherwise %USERPROFILE%\.dsh.
# The Electron app loads profiles\desktop. The older %APPDATA%\dsh-desktop tree is not used.
$home = if ($env:DSH_HOME -and $env:DSH_HOME.Trim()) { $env:DSH_HOME.Trim() } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDir = DesktopProfile $home
if (HasProfilePackage $profileDir) {
  Write-Output $profileDir
  exit 0
}

throw @"
DeepSeek Harness desktop profile package.json was not found: $profileDir
Launch DeepSeek Harness once so it creates profiles\desktop, then retry.
"@
