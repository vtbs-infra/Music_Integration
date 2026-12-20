# Run once with -Initialize, then use package.ps1 -SignUpdate for each release.
[CmdletBinding(DefaultParameterSetName='Sign')]
param(
    [Parameter(Mandatory,ParameterSetName='Init')][switch]$Initialize,
    [Parameter(Mandatory,ParameterSetName='Sign')][switch]$Sign,
    [Parameter(ParameterSetName='Sign')][string]$Notes = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$publicFile = Join-Path $root 'update.pub'
$keyName = 'vtbs-infra.Music_Integration.Windows.Update.v1'
$provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
$encoding = [Text.UTF8Encoding]::new($false)
$crypto = $null
$key = $null
try {
    if ([Security.Cryptography.CngKey]::Exists($keyName, $provider)) {
        $key = [Security.Cryptography.CngKey]::Open($keyName, $provider)
    } else {
        if (!$Initialize -or (Test-Path -LiteralPath $publicFile)) {
            throw 'This Windows user has no matching update key. Use the original signing account. No keys were changed.'
        }
        $options = [Security.Cryptography.CngKeyCreationParameters]::new()
        $options.Provider = $provider
        $options.KeyUsage = [Security.Cryptography.CngKeyUsages]::Signing
        $options.ExportPolicy = [Security.Cryptography.CngExportPolicies]::AllowExport
        $key = [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::ECDsaP256, $keyName, $options)
    }

    # Public CNG blobs have an 8-byte header followed by the two big-endian coordinates.
    $blob = $key.Export([Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
    if ($blob.Length -ne 72 -or [Text.Encoding]::ASCII.GetString($blob, 0, 4) -ne 'ECS1') {
        throw 'Expected an ECDSA P-256 key.'
    }
    $public = [Convert]::ToBase64String([byte[]](@(4) + $blob[8..71]))
    if (Test-Path -LiteralPath $publicFile) {
        if ([IO.File]::ReadAllText($publicFile).Trim() -cne $public) { throw 'Pinned public key mismatch.' }
    } elseif ($Initialize) {
        $file = [IO.File]::Open($publicFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try {
            $bytes = $encoding.GetBytes($public + [Environment]::NewLine)
            $file.Write($bytes, 0, $bytes.Length)
        } finally { $file.Dispose() }
    } else { throw 'Missing update.pub' }
    if ($Initialize) {
        Write-Output 'Pinned public key in update.pub. The signing key stays in the current Windows user CNG key store.'
        return
    }

    $config = [IO.File]::ReadAllText((Join-Path $root 'tauri.conf.json')) | ConvertFrom-Json
    $exe = Get-Item -LiteralPath (Join-Path $root 'dist/Soundweave.exe')
    if ($exe.VersionInfo.ProductVersion -cne $config.version -or $exe.VersionInfo.ProductName -cne $config.productName) {
        throw 'The built executable and tauri.conf.json must have the same version and product name.'
    }
    if ($config.version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$' -or
        $config.identifier -cne 'io.soundweave.musiclab' -or $exe.Length -gt 100MB -or
        $encoding.GetByteCount($Notes) -gt 4096) { throw 'Invalid stable version, identifier, executable size or release notes.' }
    $record = [ordered]@{
        app = $config.identifier
        target = 'windows-x86_64'
        version = [string]$config.version
        bytes = $exe.Length
        sha256 = (Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        notes = $Notes
    }
    $payload = $encoding.GetBytes(($record | ConvertTo-Json -Compress))
    $crypto = [Security.Cryptography.ECDsaCng]::new($key)
    $crypto.HashAlgorithm = [Security.Cryptography.CngAlgorithm]::Sha256
    $signature = $crypto.SignData($payload)
    if ($signature.Length -ne 64 -or !$crypto.VerifyData($payload, $signature)) { throw 'Signature verification failed.' }
    $manifest = [ordered]@{
        payload = [Convert]::ToBase64String($payload)
        signature = [Convert]::ToBase64String($signature)
    } | ConvertTo-Json
    [IO.File]::WriteAllText((Join-Path $root 'dist/Soundweave-Windows-x64.json'), $manifest, $encoding)
    Write-Output "Signed Soundweave $($config.version) for windows-x86_64"
} finally {
    if ($crypto) { $crypto.Dispose() }
    if ($key) { $key.Dispose() }
}
