param(
    [switch]$Offline,
    [string]$TargetDir = $(if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'target' }),
    [switch]$SignUpdate,
    [string]$Notes = ''
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$buildArgs = @('build', '--release', '--locked', '--target-dir', $TargetDir)
if ($Offline) { $buildArgs += '--offline' }
cargo @buildArgs
if ($LASTEXITCODE -ne 0) { throw "Windows build failed" }
New-Item -ItemType Directory -Path dist -Force | Out-Null
$manifest = 'dist/Soundweave-Windows-x64.json'
$exe = 'dist/Soundweave.exe'
$source = Join-Path $TargetDir 'release/soundweave.exe'
if (!(Test-Path -LiteralPath $exe) -or (Get-FileHash -LiteralPath $exe).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
    Copy-Item -LiteralPath $source -Destination $exe
}
# Preserve the previous signed package if Windows is still running its executable.
if (Test-Path -LiteralPath $manifest) { Remove-Item -LiteralPath $manifest }
Copy-Item -LiteralPath LICENSE.md -Destination dist/LICENSE.md
Copy-Item -LiteralPath vendor/rustmusic/LICENSE -Destination dist/LICENSE-RustMusic.txt
Copy-Item -LiteralPath WINDOWS.md -Destination dist/README.md
if ($Offline) { node tools/notices.mjs --offline } else { node tools/notices.mjs }
if ($LASTEXITCODE -ne 0) { throw "Notice generation failed" }
Compress-Archive -LiteralPath $exe,dist/README.md,dist/LICENSE.md,dist/LICENSE-RustMusic.txt,dist/THIRD-PARTY-NOTICES.txt -DestinationPath dist/Soundweave-Windows-x64.zip -Force
Get-FileHash -LiteralPath $exe,dist/Soundweave-Windows-x64.zip -Algorithm SHA256
if ($SignUpdate) {
    & (Join-Path $PSScriptRoot 'update-signing.ps1') -Sign -Notes $Notes
    Get-FileHash -LiteralPath $manifest -Algorithm SHA256
}
