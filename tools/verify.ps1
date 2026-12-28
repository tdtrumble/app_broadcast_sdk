param(
  [string]$UnityEditor,
  [string]$Dart,
  [switch]$DotNetSdk,
  [switch]$Offline,
  [switch]$RequireUnity,
  [switch]$SkipSetup
)
$ErrorActionPreference = 'Stop'
$sdk = Split-Path -Parent $PSScriptRoot
$parent = Split-Path -Parent $sdk
$content = Join-Path $parent 'app_broadcast_webcontent'
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
$work = Join-Path $temp ('app-broadcast-verify-' + [guid]::NewGuid().ToString('N'))

function Run([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command exited with $LASTEXITCODE" }
}

function Test-Setup([string]$Root) {
  $setupRoot = Join-Path $Root 'setup'
  $setupSdk = Join-Path $setupRoot 'app_broadcast_sdk'
  $setupWeb = Join-Path $setupRoot 'app_broadcast_webcontent'
  New-Item -Force -ItemType Directory -Path (Join-Path $setupSdk 'workspace'),$setupWeb | Out-Null
  Copy-Item -Path (Join-Path $sdk 'workspace/*') -Destination (Join-Path $setupSdk 'workspace')
  Run git @('-C', $setupSdk, 'init', '-b', 'main')
  Run git @('-C', $setupWeb, 'init', '-b', 'main')
  $setupScript = Join-Path $setupSdk 'workspace/setup.ps1'
  Run pwsh @('-NoProfile','-File',$setupScript)
  Run pwsh @('-NoProfile','-File',$setupScript)
  $link = Get-Item -LiteralPath (Join-Path $setupRoot 'README.md') -Force
  if ($link.LinkType -eq 'SymbolicLink') {
    if ($link.LinkTarget.Replace('\','/') -cne 'app_broadcast_sdk/workspace/README.md') { throw 'Wrong target' }
  } elseif ((Get-Content -Raw -LiteralPath $link.FullName).Trim() -cne 'Canonical editable file: [README.md](app_broadcast_sdk/workspace/README.md)') {
    throw 'Expected the documented Windows fallback pointer'
  }
  Move-Item -LiteralPath $link.FullName -Destination (Join-Path $setupRoot 'original-link.md')
  Set-Content -LiteralPath (Join-Path $setupRoot 'README.md') -Value 'Unrelated README'
  $result = & pwsh -NoProfile -File $setupScript 2>&1
  if ($LASTEXITCODE -eq 0 -or ($result | Out-String) -notmatch 'Conflicting file or link') {
    throw 'Setup should reject an unrelated file'
  }
  if ((Get-Content -Raw -LiteralPath (Join-Path $setupRoot 'README.md')).Trim() -cne 'Unrelated README') {
    throw 'Setup replaced unrelated data'
  }
  Write-Host 'Setup creation, idempotent rerun and conflict handling passed.'
}

New-Item -ItemType Directory -Path $work | Out-Null
try {
  if (!$SkipSetup) { Test-Setup $work }
  $assembly = '-'
  if ($UnityEditor) {
    $standalone = Join-Path $work 'standalone'
    & (Join-Path $PSScriptRoot 'compile-unity-core.ps1') -UnityEditor $UnityEditor -Output $standalone -StandaloneTests
    $assembly = Join-Path $standalone 'AppBroadcast.Core.dll'
  } elseif ($DotNetSdk) {
    $standalone = Join-Path $work 'standalone'
    Run dotnet @('build', (Join-Path $sdk 'tests/Standalone.csproj'), '-o', $standalone)
    $assembly = Join-Path $standalone 'AppBroadcast.Core.dll'
  } else { Write-Warning 'C# execution skipped. Supply -UnityEditor or -DotNetSdk.' }

  $consumer = '-'
  if ($Dart) {
    $Dart = (Get-Command $Dart).Source
    if ($IsWindows -and [IO.Path]::GetExtension($Dart) -eq '.bat') {
      $native = Join-Path (Split-Path -Parent $Dart) 'cache/dart-sdk/bin/dart.exe'
      if (!(Test-Path -LiteralPath $native)) { throw 'Pass the native dart.exe path to -Dart' }
      $Dart = $native
    }
    $consumer = Join-Path $work 'dart-consumer'
    New-Item -ItemType Directory -Path (Join-Path $consumer 'bin') -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $sdk 'tests/dart_consumer/client_smoke.dart') -Destination (Join-Path $consumer 'bin')
    $package = @{
      name = 'app_broadcast_sample_consumer'
      publish_to = 'none'
      environment = @{ sdk = '^3.12.2' }
      dependencies = @{ app_broadcast = @{ path = (Join-Path $sdk 'sdk/dart') } }
    }
    $package | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $consumer 'pubspec.yaml') -Encoding utf8
    Push-Location -LiteralPath $consumer
    try {
      $get = @('pub', 'get')
      if ($Offline) { $get += '--offline' }
      Run $Dart $get
      Run $Dart @('analyze', 'bin')
    } finally { Pop-Location }
  } else {
    $Dart = '-'
    Write-Warning 'Dart execution skipped. Supply the Dart executable with -Dart.'
  }

  if (!(Test-Path -LiteralPath $content -PathType Container)) {
    $content = '-'
    Write-Warning 'Content sibling absent. Cross-repository drift check skipped.'
  }
  Run node @((Join-Path $sdk 'tests/verify.mjs'), (Join-Path $work 'roundtrip'), $assembly, $Dart, $consumer, $content)
  Run npm @('pack', (Join-Path $sdk 'sdk/unity'), '--pack-destination', $work, '--ignore-scripts')
  if ($RequireUnity) {
    if (!$UnityEditor) { throw '-RequireUnity needs -UnityEditor' }
    & (Join-Path $PSScriptRoot 'verify-unity.ps1') -UnityEditor $UnityEditor -Output (Join-Path $work 'unity')
  } else { Write-Warning 'The Unity Editor test is separate. Add -RequireUnity to run it.' }
} finally {
  if ((Split-Path -Parent $work).TrimEnd([IO.Path]::DirectorySeparatorChar) -eq $temp -and
      (Split-Path -Leaf $work) -match '^app-broadcast-verify-[a-f0-9]{32}$' -and
      (Test-Path -LiteralPath $work)) {
    Remove-Item -LiteralPath $work -Recurse -Force
  }
}
