[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string] $ProfileDir
)

$ErrorActionPreference = 'Stop'
$profilePackage = Join-Path $ProfileDir 'package.json'
if (-not (Test-Path -LiteralPath $profilePackage -PathType Leaf)) {
  throw @"
DSH profile package.json does not exist: $profilePackage
This file is the desktop profile dependency list (including other plugins' file: tarballs).
It must be %USERPROFILE%\.dsh\profiles\desktop, or %DSH_HOME%\profiles\desktop when DSH_HOME is set.
Launch DeepSeek Harness once so that profile exists.
"@
}

$dependencies = (Get-Content -LiteralPath $profilePackage -Raw | ConvertFrom-Json).dependencies
if ($null -eq $dependencies) { exit 0 }

foreach ($property in $dependencies.PSObject.Properties) {
  $specifier = [string] $property.Value
  if (-not $specifier.StartsWith('file:', [StringComparison]::OrdinalIgnoreCase)) { continue }

  $target = $specifier.Substring(5)
  if (-not [System.IO.Path]::IsPathRooted($target)) {
    $target = Join-Path $ProfileDir $target
  }
  $tarball = [System.IO.Path]::GetFullPath($target)
  if (Test-Path -LiteralPath $tarball -PathType Leaf) { continue }

  $sourceDir = Split-Path -LiteralPath $tarball -Parent
  $sourcePackage = Join-Path $sourceDir 'package.json'
  if (-not (Test-Path -LiteralPath $sourcePackage -PathType Leaf)) {
    throw "Local dependency '$($property.Name)' points to a missing tarball and has no package source to rebuild: $tarball"
  }

  Write-Host "Rebuilding missing local dependency '$($property.Name)': $tarball"
  Push-Location -LiteralPath $sourceDir
  try {
    & pnpm pack --pack-destination $sourceDir
    if ($LASTEXITCODE -ne 0) {
      throw "pnpm pack failed for local dependency '$($property.Name)'"
    }
  } finally {
    Pop-Location
  }

  if (-not (Test-Path -LiteralPath $tarball -PathType Leaf)) {
    throw "Packing '$($property.Name)' did not produce the profile's expected tarball: $tarball"
  }
}
