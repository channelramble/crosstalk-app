# Run on a Windows x64 desktop or a Windows hosted runner, never on a paired hub.
param([string]$Pictures = "$PSScriptRoot/artifacts/pictures", [switch]$BuildOnly)
$ErrorActionPreference = 'Stop'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_NOLOGO = '1'
if (-not $IsWindows) { throw 'Use PowerShell 7 on Windows.' }
if (-not ((dotnet --list-sdks) -match '^10\.0\.')) { throw 'Install the .NET 10 SDK and run this check again.' }
& dotnet run --project "$PSScriptRoot/Tests/Tests.csproj" -c Release
if ($LASTEXITCODE) { throw 'The protocol tests failed.' }
if (Get-Command node -ErrorAction SilentlyContinue) {
    & node --test "$PSScriptRoot/Tests/ReviewPrivacy.test.mjs"
    if ($LASTEXITCODE) { throw 'The local storage policy check failed.' }
    & dotnet "$PSScriptRoot/Tests/bin/Release/net10.0/Tests.dll" --sample-bootstrap | node "$PSScriptRoot/Tests/bootstrap.mjs"
    if ($LASTEXITCODE) { throw 'The Windows bootstrap test failed.' }
}
$out = "$PSScriptRoot/artifacts/x64"
& dotnet publish "$PSScriptRoot/App/Crosstalk.csproj" -c Release -r win-x64 -p:Platform=x64 --self-contained true -o $out
if ($LASTEXITCODE) { throw 'The Windows app did not build.' }
# WinUI looks its own texts up in here. Without it the app builds, and ends as soon as it starts.
if (-not (Test-Path "$out/Crosstalk.pri")) { throw 'Crosstalk.pri is missing from the published app.' }

# GitHub's Windows image normally has WebView2. On a clean image install only the Microsoft-signed runtime.
$edge = @("${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application", "$env:LOCALAPPDATA\Microsoft\EdgeWebView\Application")
if (-not ($edge | Where-Object { Test-Path "$_\*\msedgewebview2.exe" })) {
    if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Install the WebView2 Runtime, then run this check again.' }
    $installer = "$env:RUNNER_TEMP\MicrosoftEdgeWebview2Setup.exe"
    Invoke-WebRequest https://go.microsoft.com/fwlink/p/?LinkId=2124703 -OutFile $installer
    $signature = Get-AuthenticodeSignature $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
        throw 'The WebView2 installer signature could not be verified.'
    }
    $install = Start-Process -FilePath $installer -ArgumentList '/silent','/install' -PassThru -Wait
    if ($install.ExitCode) { throw 'The WebView2 Runtime could not be installed.' }
}

$fixture = "$PSScriptRoot/artifacts/fixture"
& dotnet publish "$PSScriptRoot/App/Crosstalk.csproj" -c Fixture -r win-x64 -p:Platform=x64 --self-contained true -o $fixture
if ($LASTEXITCODE) { throw 'The Windows test app did not build.' }
if ($BuildOnly) {
    & dotnet publish "$PSScriptRoot/Audit/Audit.csproj" -c Release -r win-x64 --self-contained false -o "$PSScriptRoot/artifacts/audit"
    if ($LASTEXITCODE) { throw 'The accessibility scanner did not build.' }
    Get-ChildItem "$PSScriptRoot/artifacts" -Recurse -Filter *.pri | ForEach-Object { Write-Host "$($_.Length) $($_.FullName)" }
    return
}
$folder = (New-Item -ItemType Directory -Path $Pictures -Force).FullName
foreach ($theme in 'light','dark') {
    $image = Join-Path $folder "phase1-windows-$theme.png"
    if (Test-Path $image) { throw "Choose a new pictures folder. $theme already exists." }
    $process = Start-Process "$fixture/Crosstalk.exe" -WorkingDirectory $folder -ArgumentList '--demo',"--$theme",'--capture' -PassThru -RedirectStandardError "$folder/windows-$theme.log"
    if (-not $process.WaitForExit(90000)) { $process.Kill(); throw "Timed out rendering $theme." }
    if ($process.ExitCode -ne 0) { throw "Could not capture the $theme window (exit $($process.ExitCode))." }
    if ((Get-Item $image).Length -lt 10000) { throw "The $theme capture was empty." }
    Write-Host "Captured the Windows app in $theme mode."
}
