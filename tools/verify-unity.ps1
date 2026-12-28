param(
  [Parameter(Mandatory)][string]$UnityEditor,
  [Parameter(Mandatory)][string]$Output,
  [int]$TimeoutSeconds = 180
)
$ErrorActionPreference = 'Stop'
$editor = (Resolve-Path -LiteralPath $UnityEditor).Path
$sdk = Split-Path -Parent $PSScriptRoot
$root = [IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $root) { throw 'Use a new Unity test output path' }
$project = Join-Path $root 'consumer'
New-Item -ItemType Directory -Path (Join-Path $project 'Assets'),(Join-Path $project 'Packages'),(Join-Path $project 'ProjectSettings') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $sdk 'sdk/unity') -Destination (Join-Path $root 'package') -Recurse
Copy-Item -LiteralPath (Join-Path $sdk 'sdk/unity/Samples~/Lifecycle/LifecycleExample.cs') -Destination (Join-Path $project 'Assets')
@{
  dependencies = @{
    'com.appbroadcast.client' = 'file:../../package'
    'com.unity.test-framework' = '1.4.2'
  }
  testables = @('com.appbroadcast.client')
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $project 'Packages/manifest.json') -Encoding utf8
$version = Split-Path -Leaf (Split-Path -Parent (Split-Path -Parent $editor))
"m_EditorVersion: $version" | Set-Content -LiteralPath (Join-Path $project 'ProjectSettings/ProjectVersion.txt') -Encoding utf8
$log = Join-Path $root 'unity.log'
$xml = Join-Path $root 'results.xml'
$info = [Diagnostics.ProcessStartInfo]::new($editor)
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
foreach ($arg in @('-batchmode','-nographics','-projectPath',$project,'-runTests','-testPlatform','EditMode','-testResults',$xml,'-logFile',$log)) {
  $info.ArgumentList.Add($arg)
}
$process = [Diagnostics.Process]::Start($info)
try {
  if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
    $process.Kill($true)
    $process.WaitForExit()
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 45 }
    throw "Unity timed out after $TimeoutSeconds seconds. See $log"
  }
  if (!(Test-Path -LiteralPath $xml)) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 45 }
    throw "Unity exited with $($process.ExitCode) before returning EditMode results. See $log"
  }
  [xml]$result = Get-Content -Raw -LiteralPath $xml
  if ($process.ExitCode -ne 0 -or [int]$result.'test-run'.passed -lt 2 -or [int]$result.'test-run'.failed -gt 0) {
    Get-Content -LiteralPath $log -Tail 45
    throw 'Unity package EditMode checks failed'
  }
  Write-Host "Unity sample package installation and $($result.'test-run'.passed) EditMode tests passed."
} finally { $process.Dispose() }
