# The installed Release binary, no special command-line flags or automation bridge.
# Refuse to touch an existing installation, pairing, or an interactive user's profile.
param([Parameter(Mandatory)][string]$Installer, [switch]$Pair)
$ErrorActionPreference = 'Stop'
$failures = [System.Collections.Generic.List[string]]::new()
function Record-Failure([string]$Name, $Failure) {
    $failures.Add($Name)
    Write-Warning "$Name failed at line $($Failure.InvocationInfo.ScriptLineNumber). $($Failure.Exception.Message)"
}
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Use a disposable GitHub-hosted Windows runner.'
}
$target = Join-Path $env:LOCALAPPDATA 'Programs\Crosstalk'
$profile = Join-Path $env:LOCALAPPDATA 'Crosstalk'
$exe = "$target/Crosstalk.exe"
if ((Test-Path $target) -or (Test-Path "$profile/pairing.dpapi") -or (Test-Path "$profile/desktop.json") -or
    (Get-Process -Name Crosstalk -ErrorAction SilentlyContinue)) { throw 'Expected a clean test runner.' }
$options = '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART'
function Invoke-Setup([string]$Path) {
    $command = Start-Process -FilePath $Path -ArgumentList $options -PassThru
    if (!$command.WaitForExit(65000) -or $command.ExitCode -ne 0) { throw 'Per-user installation or removal failed.' }
}
function Assert-Running($Process) {
    $Process.Refresh()
    if ($Process.HasExited) { throw "The installed app closed with exit code $($Process.ExitCode)." }
    if ((Test-Path "$profile/windows-crash.log") -and (Get-Item "$profile/windows-crash.log").LastWriteTimeUtc -ge $started) {
        throw 'The installed app recorded an exception.'
    }
}
function Wait-Condition([scriptblock]$Predicate,[string]$Description,[int]$Seconds = 20) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        if (& $Predicate) { return }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for $Description."
}
function Find-Control([string]$Id) {
    $app.Refresh()
    if ($app.MainWindowHandle -eq [IntPtr]::Zero) { return }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    if (!$root) { return }
    $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$Id)
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
function Set-Field([string]$Id,[string]$Text) {
    $field = Find-Control $Id
    $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Text)
}
function Get-ChatWindows {
    $seen = [System.Collections.Generic.HashSet[int]]::new()
    $search = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'ChatSearch')
    $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$app.Id))
    foreach ($window in $windows) {
        try {
            $handle = $window.Current.NativeWindowHandle
            if ($handle -and [AppVisibility]::IsWindowVisible([IntPtr]$handle) -and
                $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$search) -and $seen.Add($handle)) {
                $handle
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            # A transient popup closed while UI Automation was enumerating windows.
        }
    }
}
Invoke-Setup $Installer
foreach ($name in 'Crosstalk.exe','Crosstalk.pri','Microsoft.WindowsAppRuntime.pri','icon.ico','unins000.exe') {
    if (!(Test-Path -LiteralPath "$target/$name")) { throw "Missing $name" }
}
if (Test-Path "$target/Demo") { throw 'Example data leaked into the installed app.' }
$started = [DateTime]::UtcNow
$app = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 20
Assert-Running $app
if ($app.MainWindowHandle -eq [IntPtr]::Zero) { throw 'The installed app never showed its first window.' }
Write-Host 'Normal installed per-user launch survived 20 seconds.'
if ($Pair) {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AppVisibility {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);
}
'@
    if ($env:CT_WINDOWS_ROOM -notmatch '^[a-zA-Z0-9_-]+$') { throw 'Expected a fictional test chat.' }
    $code = [Console]::ReadLine()
    if ($code -notmatch '^[a-zA-Z0-9]{4}-?[a-zA-Z0-9]{4}$') { throw 'Expected the loopback pairing code on stdin.' }
    Wait-Condition { Find-Control 'PairAddress' } 'the pairing form'
    Set-Field 'PairAddress' 'http://127.0.0.1:8451'
    Set-Field 'PairCode' $code
    (Find-Control 'PairSubmit').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Wait-Condition { Find-Control 'ChatSearch' } 'the paired chat list' 45
    Write-Host 'Paired the Release app using the Windows accessibility controls.'
    if (!(Test-Path "$profile/pairing.dpapi")) { throw 'No saved pairing.' }
    Assert-Running $app
    # Closing an installed, paired window hides it when Explorer has a tray.
    # The process can own other top-level HWNDs, including WebView2 windows.
    # Inspect the exact visible handle we paired, not Process.MainWindowHandle after hiding.
    $pairedWindow = $app.MainWindowHandle
    try {
        $initial = Find-Control 'CurrentChatTitle'
        if ($initial -and $initial.Current.Name -eq 'Garden planner') { throw 'Expected a different initial screen before protocol activation.' }
        if (![AppVisibility]::IsWindowVisible($pairedWindow) -or
            ![AppVisibility]::PostMessageW($pairedWindow, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
            throw 'Could not send Close to the installed app window.'
        }
        Wait-Condition { $app.HasExited -or ![AppVisibility]::IsWindowVisible($pairedWindow) } 'the paired window to become hidden or close'
        Start-Sleep -Milliseconds 900
    } catch { Record-Failure 'Closing to tray' $_ }
    try {
        $app.Refresh()
        if ($app.HasExited) {
            Write-Warning 'No usable tray on the runner. Checking a cold protocol launch.'
            Start-Process "crosstalk://room/$env:CT_WINDOWS_ROOM"
            Wait-Condition { Get-Process -Name Crosstalk -ErrorAction SilentlyContinue } 'protocol activation'
            $app = Get-Process -Name Crosstalk | Select-Object -First 1
        } else {
            if ([AppVisibility]::IsWindowVisible($pairedWindow)) { $failures.Add('Window stayed visible') }
            else { Write-Host 'Close hid the paired window and kept the process running.' }
            Start-Process "crosstalk://room/$env:CT_WINDOWS_ROOM"
        }
        Wait-Condition { Find-Control 'ChatSearch' } 'protocol activation restoring the paired app' 35
        Wait-Condition {
            $title = Find-Control 'CurrentChatTitle'
            $title -and $title.Current.Name -eq 'Garden planner'
        } 'the exact chat from the protocol link' 35
        Write-Host 'Protocol link selected the expected fictional chat.'
        try { & "$PSScriptRoot/drop.ps1" -AppId $app.Id }
        catch { Record-Failure 'Installed OLE file drag' $_ }
    } catch { Record-Failure 'Protocol activation' $_ }
    try {
        $before = @(Get-ChatWindows)
        if ($before.Count -ne 1) { throw 'Expected one visible paired window before launching the second.' }
        $other = Start-Process -FilePath $exe -ArgumentList '--new-window' -PassThru
        if (!$other.WaitForExit(20000) -or $other.ExitCode -ne 0) { throw 'Second start did not redirect.' }
        Wait-Condition {
            $after = @(Get-ChatWindows)
            $after.Count -ge 2 -and $after -contains $before[0] -and @($after | Where-Object { $before -notcontains $_ }).Count -ge 1
        } 'two distinct visible paired windows in the same process' 45
        Assert-Running $app
        Write-Host 'A redirected second window succeeded.'
    } catch { Record-Failure 'Second window' $_ }
}
# Replace the installed package while running. Exercise exactly the same path
# when closing the updated app for uninstall. No forced process termination.
Invoke-Setup $Installer
if (!$app.WaitForExit(15000)) { throw 'The running app blocked the upgrade.' }
$app = Start-Process -FilePath $exe -PassThru
try {
    if ($Pair) { Wait-Condition { Find-Control 'ChatSearch' } 'restored pairing after update' 45 }
    else { Start-Sleep -Seconds 6 }
    Assert-Running $app
} catch { Record-Failure 'Restart after upgrade' $_ }
Invoke-Setup "$target/unins000.exe"
if (!$app.WaitForExit(15000) -or (Test-Path -LiteralPath $exe)) { throw 'Removal left the app running or installed.' }
Write-Host 'Removal of the running application passed.'
if ($failures.Count) { throw "Installed checks failed. $($failures -join ', ')" }
Write-Host 'Upgrade while running, restart and uninstall while running passed.'
