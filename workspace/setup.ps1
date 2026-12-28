param(
  [string]$WebContentUrl
)
$ErrorActionPreference = 'Stop'
$sdk = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$parent = Split-Path -Parent $sdk
if ((Split-Path -Leaf $sdk) -cne 'app_broadcast_sdk') { throw 'Clone the SDK into a folder named app_broadcast_sdk' }
$content = Join-Path $parent 'app_broadcast_webcontent'

function Assert-GitRoot([string]$Path) {
  $root = & git -C $Path rev-parse --show-toplevel 2>$null
  if ($LASTEXITCODE -ne 0 -or !$root -or [IO.Path]::GetFullPath($root) -ne [IO.Path]::GetFullPath($Path)) {
    throw "Expected an independent Git root at $Path"
  }
}

Assert-GitRoot $sdk
$null = & git -C $parent rev-parse --show-toplevel 2>$null
if ($LASTEXITCODE -eq 0) { throw "Expected an unversioned parent at $parent" }
$webEntry = Get-Item -LiteralPath $content -Force -ErrorAction SilentlyContinue
if (!$webEntry) {
  if (!$WebContentUrl) { throw 'Content sibling missing. Supply -WebContentUrl or clone the content checkout beside the SDK.' }
  if ($WebContentUrl.StartsWith('-')) { throw 'Expected a Git clone URL or local path' }
  & git clone -- $WebContentUrl $content
  if ($LASTEXITCODE -ne 0) { throw 'Content clone failed' }
} elseif (!$webEntry.PSIsContainer -or $webEntry.LinkType) {
  throw "Expected an ordinary directory at $content"
}
Assert-GitRoot $content

$names = @('AGENTS.md', 'README.md')
$pending = @()
$missingLinks = @()
foreach ($name in $names) {
  $relative = "app_broadcast_sdk/workspace/$name"
  $canonical = Join-Path $parent $relative
  if (!(Test-Path -LiteralPath $canonical -PathType Leaf)) { throw "Missing canonical file at $canonical" }
  $body = Get-Content -Raw -LiteralPath $canonical
  if ([string]::IsNullOrWhiteSpace($body)) { throw "Empty canonical file at $canonical" }
  $entry = Get-Item -LiteralPath (Join-Path $parent $name) -Force -ErrorAction SilentlyContinue
  $pointer = "Canonical editable file: [$name]($relative)"
  if (!$entry) { $pending += $name; continue }
  if ($entry.LinkType -eq 'SymbolicLink' -and $entry.LinkTarget.Replace('\','/') -ceq $relative -and
      (Get-Content -Raw -LiteralPath $entry.FullName) -ceq $body) { continue }
  if (!$entry.LinkType -and !$entry.PSIsContainer -and (Get-Content -Raw -LiteralPath $entry.FullName).Trim() -ceq $pointer) {
    $missingLinks += $name
    continue
  }
  throw "Conflicting file or link at $($entry.FullName). Move it yourself after reviewing its content."
}

Push-Location -LiteralPath $parent
try {
  foreach ($name in $pending) {
    $relative = "app_broadcast_sdk/workspace/$name"
    try {
      $entry = New-Item -ItemType SymbolicLink -Path $name -Target $relative -ErrorAction Stop
    } catch {
      if (Get-Item -LiteralPath (Join-Path $parent $name) -Force -ErrorAction SilentlyContinue) { throw }
      Write-Warning "Symlink creation failed for $name. $($_.Exception.Message)"
      [IO.File]::WriteAllText((Join-Path $parent $name), "Canonical editable file: [$name]($relative)`n")
      $missingLinks += $name
      continue
    }
    if ($entry.LinkType -ne 'SymbolicLink' -or $entry.LinkTarget.Replace('\','/') -cne $relative -or
        (Get-Content -Raw -LiteralPath $entry.FullName) -cne (Get-Content -Raw -LiteralPath $relative)) {
      throw "Created link failed verification at $name"
    }
  }
} finally { Pop-Location }

if ($missingLinks.Count) {
  Write-Warning "Pointer files in use for $($missingLinks -join ', '). Enable Windows Developer Mode or run PowerShell with symlink privileges. Review and remove only these generated pointers, then rerun setup."
} else {
  Write-Host 'Both Git roots and relative workspace symlinks verified.'
}
