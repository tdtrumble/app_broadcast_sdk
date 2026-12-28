param(
  [Parameter(Mandatory)][string]$UnityEditor,
  [Parameter(Mandatory)][string]$Output,
  [switch]$StandaloneTests
)
$ErrorActionPreference = 'Stop'
$editor = (Resolve-Path -LiteralPath $UnityEditor).Path
$data = Join-Path (Split-Path -Parent $editor) 'Data'
$csc = Join-Path $data 'DotNetSdkRoslyn/csc.dll'
$netstandard = Join-Path $data 'NetStandard/ref/2.1.0/netstandard.dll'
$newtonsoft = Join-Path $data 'Managed/Newtonsoft.Json.dll'
$sdk = Split-Path -Parent $PSScriptRoot
$dest = [IO.Path]::GetFullPath($Output)
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$sources = @(Get-ChildItem -LiteralPath (Join-Path $sdk 'sdk/unity/Runtime') -Filter '*.cs' | ForEach-Object FullName)
$target = 'library'
if ($StandaloneTests) {
  $target = 'exe'
  $sources += Join-Path $sdk 'tests/ClientSmoke.cs'
}
$assembly = Join-Path $dest 'AppBroadcast.Core.dll'
$previous = $env:DOTNET_ROLL_FORWARD
try {
  $env:DOTNET_ROLL_FORWARD = 'Major'
  & dotnet $csc -nologo -noconfig -nostdlib -langversion:8 -target:$target "-out:$assembly" "-r:$netstandard" "-r:$newtonsoft" @sources
  if ($LASTEXITCODE -ne 0) { throw 'C# compilation failed' }
  $unityAssembly = Join-Path $dest 'AppBroadcast.Unity.dll'
  $unityReference = Join-Path $data 'Managed/UnityEngine/UnityEngine.CoreModule.dll'
  $hostSource = Join-Path $sdk 'sdk/unity/Adapter/BroadcastHost.cs'
  $sampleSource = Join-Path $sdk 'sdk/unity/Samples~/Lifecycle/LifecycleExample.cs'
  & dotnet $csc -nologo -noconfig -nostdlib -langversion:8 -target:library "-out:$unityAssembly" "-r:$netstandard" "-r:$newtonsoft" "-r:$assembly" "-r:$unityReference" $hostSource $sampleSource
  if ($LASTEXITCODE -ne 0) { throw 'Unity adapter and sample compilation failed' }
} finally { $env:DOTNET_ROLL_FORWARD = $previous }
if ($StandaloneTests) {
  Copy-Item -LiteralPath $newtonsoft -Destination $dest
  '{"runtimeOptions":{"tfm":"net8.0","framework":{"name":"Microsoft.NETCore.App","version":"8.0.0"}}}' |
    Set-Content -LiteralPath (Join-Path $dest 'AppBroadcast.Core.runtimeconfig.json') -Encoding utf8
}
