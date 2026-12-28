param(
  [string]$ContentRoot = (Join-Path $PSScriptRoot '../../app_broadcast_webcontent'),
  [string]$PrivateKey = '-',
  [string]$DraftDirectory = (Join-Path $PSScriptRoot '../.publisher/drafts'),
  [switch]$UrlOnly
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node).Source
$script = Join-Path $PSScriptRoot 'desktop.mjs'
if ($UrlOnly) {
  & $node $script $ContentRoot $PrivateKey $DraftDirectory
  exit $LASTEXITCODE
}
$info = [Diagnostics.ProcessStartInfo]::new($node)
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardOutput = $true
foreach ($arg in @($script, $ContentRoot, $PrivateKey, $DraftDirectory)) { $info.ArgumentList.Add($arg) }
$process = [Diagnostics.Process]::Start($info)
try {
  $launchUrl = $process.StandardOutput.ReadLine()
  if (!$launchUrl -or !$launchUrl.StartsWith('http://127.0.0.1:')) { throw 'Publisher failed to start' }
  $edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
  if (Test-Path -LiteralPath $edge) {
    Start-Process -FilePath $edge -ArgumentList "--app=$launchUrl"
  } else {
    Start-Process $launchUrl
  }
  Write-Host 'Publisher running locally. Press Ctrl+C in this terminal to stop.'
  while (!$process.WaitForExit(500)) {}
} finally {
  if (!$process.HasExited) { $process.Kill() }
  $process.Dispose()
}
