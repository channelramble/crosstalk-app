# Run on windows-2025 with .NET 10, Windows SDK and Inno Setup 6.7.
param(
    [string]$Output = "$PSScriptRoot/artifacts/installers",
    [ValidateSet('x64', 'arm64')][string[]]$Architecture = @('x64', 'arm64')
)
$ErrorActionPreference = 'Stop'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_NOLOGO = '1'
if (-not $IsWindows) { throw 'Use PowerShell 7 on Windows.' }
$version = (Get-Content -LiteralPath "$PSScriptRoot/../VERSION" -Raw).Trim()
if ($version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Check native/VERSION.' }
$compiler = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = (Get-Command ISCC.exe).Source }
$destination = (New-Item -ItemType Directory -Force -Path $Output).FullName
foreach ($arch in $Architecture) {
    $artifact = Join-Path $destination "Crosstalk-windows-$arch-setup.exe"
    if (Test-Path -LiteralPath $artifact) { throw "Installer already exists. Pick an empty output directory." }
    $platform = if ($arch -eq 'arm64') { 'ARM64' } else { 'x64' }
    $publish = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
    try {
        & dotnet publish "$PSScriptRoot/App/Crosstalk.csproj" -c Release -r "win-$arch" "-p:Platform=$platform" --self-contained true -o $publish
        if ($LASTEXITCODE) { throw "Could not build Crosstalk for $arch." }
        foreach ($name in 'Crosstalk.exe','Crosstalk.pri','Microsoft.WindowsAppRuntime.pri','icon.ico','Crosstalk.dll','BouncyCastle.Cryptography.dll') {
            if (-not (Test-Path -LiteralPath "$publish/$name")) { throw "$name is missing." }
        }
        & $compiler /Qp "/DAppVersion=$version" "/DPlatform=$arch" "/DSource=$publish" "/O$destination" "$PSScriptRoot/Setup.iss"
        if ($LASTEXITCODE -or -not (Test-Path -LiteralPath $artifact)) { throw "Could not package Crosstalk for $arch." }
        Get-FileHash -LiteralPath $artifact -Algorithm SHA256
    }
    finally { Remove-Item -LiteralPath $publish -Recurse -Force }
}
