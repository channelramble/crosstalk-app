# The installed app puts newer versions in its own place, with the setup program the way SelfUpdate.cs starts it.
# A good one has to come up as the window stood, a broken one has to give way to the version before.
# Only on a disposable GitHub-hosted runner, after smoke.ps1 has removed its copy.
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Use a disposable GitHub-hosted Windows runner.'
}
$target = Join-Path $env:LOCALAPPDATA 'Programs\Crosstalk'
$profile = Join-Path $env:LOCALAPPDATA 'Crosstalk'
$exe = "$target/Crosstalk.exe"
$listed = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{285FD62F-628A-49B5-916A-60F2679813B2}_is1'
if ((Test-Path $target) -or (Get-Process -Name Crosstalk -ErrorAction SilentlyContinue)) { throw 'Expected a clean test runner.' }
$compiler = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = (Get-Command ISCC.exe).Source }
$work = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
$first = (Get-Content -LiteralPath "$PSScriptRoot/../VERSION" -Raw).Trim()

function Wait-Condition([scriptblock]$Predicate, [string]$Description, [int]$Seconds = 60) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        if (& $Predicate) { return }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for $Description."
}
function Version { (Get-Item $exe -ErrorAction SilentlyContinue).VersionInfo.ProductVersion -replace '[+].*' }
function App { Get-Process -Name Crosstalk -ErrorAction SilentlyContinue | Select-Object -First 1 }
function Saved { Get-Content "$profile/desktop.json" -Raw | ConvertFrom-Json }
function Put-In([string]$Version, [string]$How) {
    $log = "$work/$Version-$How.log"
    $setup = Start-Process "$work/$Version/Crosstalk-windows-x64-setup.exe" -PassThru -ArgumentList '/SP-','/VERYSILENT','/SUPPRESSMSGBOXES','/NOCANCEL','/NORESTART',"/UPDATE=$How","/LOG=$log"
    # The app writes down what it tries before it starts the setup program. Here that can only be done once it's closed,
    # because it saves its own words then.
    Wait-Condition { Test-Path "$target-before" } 'the version before to make room'
    $words = if (Test-Path "$profile/desktop.json") { Saved } else { [pscustomobject]@{} }
    $words | Add-Member UpdateTried "$Version v$Version" -Force
    $words | ConvertTo-Json | Set-Content "$profile/desktop.json"
    if (!$setup.WaitForExit(180000)) { throw "The setup program for $Version never ended." }
    Get-Content $log | Select-String -Pattern 'Update:|Exception|failed|error' | Select-Object -First 20 | Out-Host
}
function Expect([string]$Version, [bool]$Runs, [string]$What) {
    if ((Version) -ne $Version) { throw "$What. The installed version is $(Version), not $Version." }
    if ((Get-ItemProperty $listed).DisplayVersion -ne $Version) { throw "$What. Windows lists version $((Get-ItemProperty $listed).DisplayVersion)." }
    if (Test-Path "$target-before") { throw "$What. The version before was left behind." }
    if (!(Test-Path "$target/unins000.exe")) { throw "$What. The app can't be removed any more." }
    if ([bool](App) -ne $Runs) { throw "$What. The app $(if ($Runs) { "isn't" } else { 'is' }) running." }
}

try {
    foreach ($next in '98.0.0','98.1.0') {
        & dotnet publish "$PSScriptRoot/App/Crosstalk.csproj" -c Release -r win-x64 -p:Platform=x64 "-p:Version=$next" --self-contained true -o "$work/app-$next" | Out-Null
        if ($LASTEXITCODE) { throw "Could not build $next." }
    }
    # The same files, but the app's own part isn't a program any more.
    Copy-Item "$work/app-98.1.0" "$work/app-99.0.0" -Recurse
    Set-Content "$work/app-99.0.0/Crosstalk.dll" 'broken'
    foreach ($next in '98.0.0','98.1.0','99.0.0') {
        & $compiler /Qp "/DAppVersion=$next" /DPlatform=x64 "/DSource=$work/app-$next" "/O$work/$next" "$PSScriptRoot/Setup.iss"
        if ($LASTEXITCODE) { throw "Could not package $next." }
        Remove-Item "$work/app-$next" -Recurse -Force
    }
    $setup = Start-Process $Installer -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART' -PassThru
    if (!$setup.WaitForExit(120000) -or $setup.ExitCode) { throw 'The first version could not be installed.' }
    Start-Process $exe
    Wait-Condition { (App).MainWindowHandle -gt 0 } 'the first window'
    Start-Sleep -Seconds 5

    Put-In '98.0.0' 'front'
    Wait-Condition { (App).MainWindowHandle -gt 0 } 'the new version on the screen'
    Expect '98.0.0' $true 'A newer version'
    if ((Saved).UpdateTried) { throw 'The new version did not note that it is up.' }
    Write-Host 'A newer version took the place of the running one, and is on the screen as before.'

    Put-In '99.0.0' 'behind'
    Wait-Condition { App } 'the version before'
    Start-Sleep -Seconds 8
    Expect '98.0.0' $true 'A version that does not start'
    if ((Saved).UpdateFailed -ne 'v99.0.0') { throw 'The version that is back does not know what happened.' }
    Write-Host 'A version that does not start gave way to the one before, which runs again and knows why.'

    # The person quits: the new version goes in, shows that it starts, and stays closed.
    & $exe --shutdown-for-setup | Out-Null
    Wait-Condition { !(App) } 'the app to quit'
    Put-In '98.1.0' 'none'
    Wait-Condition { !(App) } 'the new version to close again' 30
    Expect '98.1.0' $false 'A version that went in while the app closed'
    if ((Saved).UpdateTried) { throw 'The new version did not note that it starts.' }
    Write-Host 'A version that went in while the app was closed started once, unseen, and stays closed.'

    $remove = Start-Process "$target/unins000.exe" -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART' -PassThru
    if (!$remove.WaitForExit(65000)) { throw 'The updated app could not be removed.' }
    Wait-Condition { !(Test-Path -LiteralPath $exe) } 'the files to go'
    Write-Host 'The updated app was removed as usual.'
}
finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
