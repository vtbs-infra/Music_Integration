# Run with Windows PowerShell 5.1. Does not invoke an external application or access user data.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$launcher = [Windows.System.Launcher,Windows.System,ContentType=WindowsRuntime]
$types = [Windows.System.LaunchQuerySupportType,Windows.System,ContentType=WindowsRuntime]
$status = [Windows.System.LaunchQuerySupportStatus,Windows.System,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Get-MusicProtocolSupport([string]$mode) {
    $asyncOp = $launcher::QueryUriSupportAsync([Uri]'orpheus://', [Enum]::Parse($types, $mode))
    $task = $asTask.MakeGenericMethod($status).Invoke($null, @($asyncOp))
    $task.GetAwaiter().GetResult().ToString()
}
$handler = Get-Item -LiteralPath 'Registry::HKEY_CLASSES_ROOT\orpheus\shell\open\command' -ErrorAction SilentlyContinue
$exe = if ($handler -and $handler.GetValue('') -match '^"([^"]+\.exe)"') { $Matches[1] }
$version = if ($exe -and (Test-Path -LiteralPath $exe)) { (Get-Item -LiteralPath $exe).VersionInfo.FileVersion }
$packageCount = 0
$providerCount = 0
Get-AppxPackage -Name '*CloudMusic*' | ForEach-Object {
    $packageCount++
    $manifest = Get-AppxPackageManifest -Package $_.PackageFullName
    $providerCount += $manifest.SelectNodes("//*[local-name()='WebAccountProvider']").Count
}
$clientName = if ($exe) { Split-Path $exe -Leaf }
[pscustomobject]@{
    Client = $clientName
    ClientVersion = $version
    ClientRunning = [bool](Get-Process -Name cloudmusic -ErrorAction SilentlyContinue)
    Protocol = 'orpheus'
    Uri = (Get-MusicProtocolSupport 'Uri')
    UriForResults = (Get-MusicProtocolSupport 'UriForResults')
    MatchingAppxPackages = $packageCount
    MatchingAccountProviders = $providerCount
} | ConvertTo-Json
