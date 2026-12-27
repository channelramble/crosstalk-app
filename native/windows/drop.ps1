# Called from smoke.ps1 after pairing to the disposable hub and opening Garden planner.
# An independent STA window starts an actual Windows OLE file drag. The
# controller checks the native destination dialog and the unsent WebView2 draft.
param([Parameter(Mandatory)][int]$AppId, [switch]$Source)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:CT_WINDOWS_ROOM -notmatch '^[a-zA-Z0-9_-]+$' -or
    (Get-Process -Id $AppId).Path -ne (Join-Path $env:LOCALAPPDATA 'Programs\Crosstalk\Crosstalk.exe')) {
    throw 'Only the installed, paired app on the disposable Windows runner is supported.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.IO;
public static class DragDesktop {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int mode);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    public static void Expand(IntPtr window) {
        // The initial window on small hosted displays can be narrower than
        // the 860 DIP breakpoint. Keep its sidebar in the visible top left.
        ShowWindow(window, 9); // SW_RESTORE
        double scale = GetDpiForWindow(window) / 96.0;
        if (scale <= 0 || !SetWindowPos(window, IntPtr.Zero, 0, 0, (int)(1080 * scale), (int)(720 * scale), 0x40))
            throw new InvalidOperationException("Could not open the installed app at desktop width.");
    }
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
    public static bool Interactive() {
        if (!Environment.UserInteractive || System.Diagnostics.Process.GetCurrentProcess().SessionId == 0) return false;
        IntPtr desktop = OpenInputDesktop(0, false, 1);
        return desktop != IntPtr.Zero && CloseDesktop(desktop);
    }
    public static void Move(IntPtr window, int x, int y) {
        if (!Interactive() || GetAncestor(WindowFromPhysicalPoint(new Point {X=x, Y=y}), 2) != window)
            throw new InvalidOperationException("Expected drag window is not visible at the destination.");
        // Move through the input queue like a real mouse. UIA coordinates are physical.
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); // per monitor v2
        try {
            int dx = (int)((x - GetSystemMetrics(76) + .5) * 65536 / GetSystemMetrics(78));
            int dy = (int)((y - GetSystemMetrics(77) + .5) * 65536 / GetSystemMetrics(79));
            mouse_event(0xC001, dx, dy, 0, UIntPtr.Zero); // absolute, virtual desktop, move
        } finally { SetThreadDpiAwarenessContext(previous); }
    }
    public static void Check(IntPtr window, int x, int y, bool dragging) {
        if (!GetPhysicalCursorPos(out var point)) throw new InvalidOperationException("No cursor on the input desktop.");
        bool expectedWindow = GetAncestor(WindowFromPhysicalPoint(point), 2) == window;
        bool held = GetAsyncKeyState(1) < 0;
        if (Math.Abs(point.X - x) > 1 || Math.Abs(point.Y - y) > 1 || !expectedWindow || held != dragging)
            throw new InvalidOperationException($"Cursor at ({point.X}, {point.Y}), window matched={expectedWindow}, held={held}.");
    }

    // Offer the same shell data object as Explorer. A WinForms StringCollection
    // offers CF_HDROP alone, which need not project to WinRT StorageItems.
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(IntPtr context, in Guid handler, in Guid iid, out IDataObject data);
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, in Guid iid, out IShellItem item);
    [DllImport("ole32.dll")] static extern int DoDragDrop(IDataObject data, IDropSource source, uint allowed, out uint effect);
    [ComVisible(true), Guid("00000121-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IDropSource {
        [PreserveSig] int QueryContinueDrag(bool escape, uint buttons);
        [PreserveSig] int GiveFeedback(uint effect);
    }
    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class Source : IDropSource {
        readonly string trace;
        uint last = uint.MaxValue;
        public Source(string trace) { this.trace = trace; }
        public int QueryContinueDrag(bool escape, uint buttons) =>
            escape ? 0x40101 : (buttons & 1) == 0 ? 0x40100 : 0; // cancel, drop, continue
        public int GiveFeedback(uint effect) {
            if (last != effect) {
                last = effect;
                File.AppendAllText(trace, "feedback=" + (effect == 1 ? "Copy" : effect.ToString()) + Environment.NewLine);
            }
            return 0x40102; // DRAGDROP_S_USEDEFAULTCURSORS
        }
    }
    public static uint Drag(string path, string trace) {
        SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItem).GUID, out var item);
        var handler = new Guid("B8C0BD9F-ED24-455C-83E6-D5390C4FE8C4"); // BHID_DataObject
        item.BindToHandler(IntPtr.Zero, handler, typeof(IDataObject).GUID, out var data);
        foreach (int id in new[] { 15, (int)RegisterClipboardFormat("Shell IDList Array") }) {
            var f = new FORMATETC { cfFormat = unchecked((short)id), lindex = -1,
                dwAspect = DVASPECT.DVASPECT_CONTENT, tymed = TYMED.TYMED_HGLOBAL };
            if (data.QueryGetData(ref f) != 0) throw new InvalidOperationException("Missing Shell file format.");
        }
        File.AppendAllText(trace, "started=CF_HDROP+ShellIDList" + Environment.NewLine);
        int hr = DoDragDrop(data, new Source(trace), 1, out uint result);
        Marshal.ThrowExceptionForHR(hr);
        return result;
    }
}
'@
if (![DragDesktop]::Interactive()) {
    throw 'Cannot verify file drag without an interactive input desktop.'
}
$fileName = 'Planting plan.txt'
if ($Source) {
    if ($env:CT_DROP_FIXTURE -notmatch '^ct-ole-[A-Za-z0-9._-]+$') { throw 'Missing temporary file fixture.' }
    $path = Join-Path ([IO.Path]::GetTempPath()) $env:CT_DROP_FIXTURE $fileName
    $trace = Join-Path ([IO.Path]::GetDirectoryName($path)) 'drag.log'
    function Write-DragTrace([string]$Stage) {
        [IO.File]::AppendAllText($trace, $Stage + [Environment]::NewLine)
    }
    $form = [Windows.Forms.Form]::new()
    try {
        $form.Text = 'Crosstalk drop source'
        $form.StartPosition = 'Manual'
        $form.FormBorderStyle = 'None'
        $form.SetBounds(0, 0, 180, 96)
        $form.TopMost = $true
        $form.Add_MouseDown({
            param($sender, $eventArgs)
            if ($eventArgs.Button -ne 'Left') { return }
            try {
                $sender.Capture = $false
                [void][Windows.Forms.Application]::OleRequired()
                try { $script:effect = [Windows.Forms.DragDropEffects][DragDesktop]::Drag($path, $trace) }
                catch {
                    # If the Shell namespace provider is unavailable, a plain
                    # CF_HDROP from the same STA still exercises physical OLE.
                    # Never repeat a drag that already reached DoDragDrop.
                    if ([IO.File]::Exists($trace)) { throw }
                    $offer = [Windows.Forms.DataObject]::new()
                    $paths = [Collections.Specialized.StringCollection]::new()
                    [void]$paths.Add($path)
                    $offer.SetFileDropList($paths)
                    Write-DragTrace 'started=CF_HDROP'
                    $script:effect = $sender.DoDragDrop($offer, [Windows.Forms.DragDropEffects]::Copy)
                }
                Write-DragTrace "finished=$script:effect"
            } catch {
                Write-DragTrace "error=$($_.Exception.GetBaseException().GetType().Name) hr=$($_.Exception.GetBaseException().HResult)"
            } finally {
                $sender.Close()
            }
        })
        [Windows.Forms.Application]::Run($form)
        if ($script:effect -ne [Windows.Forms.DragDropEffects]::Copy) { throw 'The target did not accept a copy.' }
    } finally {
        $form.Dispose()
    }
    return
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
function Wait-DropControl([string]$Description, [scriptblock]$Read) {
    $until = [DateTime]::UtcNow.AddSeconds(16)
    do {
        try {
            $value = & $Read
            if ($value) { return $value }
        } catch [System.Windows.Automation.ElementNotAvailableException] { }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $until)
    throw "Timed out waiting for $Description."
}
function Find-DropNodes($Root, $Property, $Value) {
    $condition = [System.Windows.Automation.PropertyCondition]::new($Property, $Value)
    $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
function Invoke-DropButton($Button) {
    $Button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
$type = [System.Windows.Automation.AutomationElement]::ControlTypeProperty
$automationId = [System.Windows.Automation.AutomationElement]::AutomationIdProperty
$button = [System.Windows.Automation.ControlType]::Button
function Get-AppRoots {
    $owner = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppId)
    [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children, $owner)
}
function Get-DropDialog {
    # A WinUI ContentDialog can live in a separate popup HWND. Search only
    # the installed app's roots, and require both controls in the same tree.
    $roots = @(Get-AppRoots)
    $script:rootCount = $roots.Count
    foreach ($root in $roots) {
        $chooser = Find-DropNodes $root $automationId 'DraftDestination' | Select-Object -First 1
        if (!$chooser) { continue }
        $script:foundChooser = $true
        $primary = Find-DropNodes $root $automationId 'DraftUpload' | Select-Object -First 1
        if (!$primary) {
            # Some templates replace the style's AutomationId with their own.
            $primary = Find-DropNodes $root $type $button | Where-Object {
                $_.Current.AutomationId -eq 'PrimaryButton' -or $_.Current.Name -eq 'Upload files'
            } | Select-Object -First 1
        }
        if ($primary -and $primary.Current.IsEnabled -and $primary.Current.ControlType -eq $button) {
            return @{ Chooser = $chooser; Primary = $primary }
        }
    }
}
function Get-DraftAttachments {
    Find-DropNodes $window ([System.Windows.Automation.AutomationElement]::NameProperty) "Remove $fileName"
}
function Read-DraftSample {
    # The read-only observer is installed only in this ephemeral preview
    # website. Neither the app nor a page outside this fixture uses it.
    $file = $env:CT_WINDOWS_DROP_STATE
    if (![IO.File]::Exists($file) -or [IO.File]::GetLastWriteTimeUtc($file) -lt [DateTime]::UtcNow.AddSeconds(-3)) { return }
    # The next sample may be taking this one's place at this very moment. It's read on the next try.
    try { $text = [IO.File]::ReadAllText($file) }
    catch [IO.IOException], [UnauthorizedAccessException] { return }
    $sample = $text | ConvertFrom-Json
    $script:lastSample = $sample
    if ($sample.peak -gt 1 -or $sample.clicks -gt 1) { throw 'The file was attached or removed more than once.' }
    if ($sample.errors) { throw 'The composer reported a failed upload.' }
    if ($sample.original -eq 1) { return $sample }
}
function Click-DraftRemoval($Initial) {
    # Some versions of WinUI expose no WebView2 descendants. Calibrate the
    # physical cursor against a trusted pointermove inside this WebView,
    # then follow the measured offset. Never guess the native header size.
    $bounds = $window.Current.BoundingRectangle
    $px = [int]($bounds.Left + $bounds.Width * .70)
    $py = [int]($bounds.Top + $bounds.Height * .50)
    $seen = $Initial
    for ($i = 0; $i -lt 3; $i++) {
        [DragDesktop]::Move($handle, $px, $py)
        $next = Wait-DropControl 'a real cursor move over the visible WebView2 draft' {
            $sample = Read-DraftSample
            if ($sample -and $sample.moves -gt $seen.moves -and $sample.visible -eq 1 -and
                $sample.total -eq 1 -and $sample.expected -eq 1 -and $sample.done -eq 1) { $sample }
        }
        [DragDesktop]::Check($handle, $px, $py, $false)
        if ($next.hover -eq 1) {
            # Both WindowFromPhysicalPoint and document.elementFromPoint
            # identify the intended target before accepting the mouse down.
            [DragDesktop]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
            try { Start-Sleep -Milliseconds 90 }
            finally { [DragDesktop]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
            return
        }
        $px += $next.dx
        $py += $next.dy
        $seen = $next
    }
    throw 'The pointer did not reach the real Remove button. No click was sent.'
}
# The visible title identifies the exact paired window, even when the
# process also owns tray, WebView2 or transient popup windows.
$window = Wait-DropControl 'the paired window showing the protocol destination' {
    foreach ($candidate in Get-AppRoots) {
        if (!$candidate.Current.NativeWindowHandle) { continue }
        $title = Find-DropNodes $candidate $automationId 'CurrentChatTitle' | Select-Object -First 1
        if ($title -and $title.Current.Name -eq 'Garden planner') { return $candidate }
    }
}
$handle = [IntPtr]$window.Current.NativeWindowHandle
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
Write-Host "OLE driver launched as administrator: $($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))."
[DragDesktop]::Expand($handle)
Start-Sleep -Milliseconds 750
$scale = [DragDesktop]::GetDpiForWindow($handle) / 96.0
Write-Host "Installed drop window bounds $($window.Current.BoundingRectangle), scale $scale."
# Drop on the actual chat pane. A NavigationView can virtualize its row
# peers, or continue reporting IsOffscreen after a hide and restore. Use
# realized geometry and the physical window under the cursor as evidence.
$target = Wait-DropControl 'the expanded chat pane beside Garden planner' {
    $bounds = $window.Current.BoundingRectangle
    $title = Find-DropNodes $window $automationId 'CurrentChatTitle' | Select-Object -First 1
    if (!$title -or $title.Current.Name -ne 'Garden planner') { return }
    $titleRect = $title.Current.BoundingRectangle
    foreach ($id in 'SelectedChatRow','ChatRow','ChatList') {
        foreach ($node in (Find-DropNodes $window $automationId $id)) {
            $box = $node.Current.BoundingRectangle
            if ($box.Width -lt 100 * $scale -or $box.Height -lt 20 * $scale) { continue }
            $cx = [int]($box.Left + $box.Width / 2)
            $cy = [int]($box.Top + [Math]::Min($box.Height / 2, 220 * $scale))
            if ($cx -gt $bounds.Left + 48 * $scale -and $cx -lt $bounds.Left + 330 * $scale -and
                $cy -gt 105 * $scale -and $cy -lt $bounds.Bottom - 16 * $scale) {
                return @{ X = $cx; Y = $cy; Id = $id }
            }
        }
    }
    # Some WinUI builds omit the entire NavigationView peer. In this
    # English fixture the room title is in the adjacent column only when
    # the 340 DIP list pane is open. Stay in the middle of that column.
    if ($bounds.Width -gt 860 * $scale -and $titleRect.Left -gt $bounds.Left + 340 * $scale -and
        $titleRect.Height -gt 0 -and $titleRect.Bottom + 170 * $scale -lt $bounds.Bottom) {
        return @{ X = [int]($bounds.Left + 170 * $scale); Y = [int]($titleRect.Bottom + 170 * $scale); Id = 'beside CurrentChatTitle' }
    }
}
$lastSample = $null
$initial = Wait-DropControl 'the Garden planner composer with its original message' { Read-DraftSample }
if ($initial.total -ne 0 -or $initial.peak -ne 0 -or $initial.clicks -ne 0 -or (Get-DraftAttachments)) {
    throw 'Draft already contains an attachment.'
}
Write-Host 'Verified the original Garden planner message and empty draft attachment list.'
$x = $target.X
$y = $target.Y
Write-Host "OLE destination $($target.Id) at ($x, $y)."
$pane = Find-DropNodes $window $automationId 'ChatList' | Select-Object -First 1
if ($pane) {
    Write-Host "Installed pane reports administrator drop restrictions: $($pane.Current.HelpText -like 'Windows limits drops*')."
}
$launch = [Diagnostics.ProcessStartInfo]::new((Join-Path $PSHOME 'pwsh.exe'))
$launch.UseShellExecute = $false
$launch.CreateNoWindow = $true
foreach ($part in '-NoProfile','-STA','-File',$PSCommandPath,'-AppId',"$AppId",'-Source') { $launch.ArgumentList.Add($part) }
# WinUI may finish the native OLE transfer before opening the StorageFile.
# Keep the file alive on the driver side until WebView2 shows the attachment.
$folder = [IO.Directory]::CreateTempSubdirectory('ct-ole-')
$path = Join-Path $folder.FullName $fileName
$sourceProcess = $null
$trace = Join-Path $folder.FullName 'drag.log'
$rootCount = 0
$foundChooser = $false
$confirmed = $false
try {
    [IO.File]::WriteAllText($path, 'Plant the thyme in spring.')
    $launch.Environment['CT_DROP_FIXTURE'] = $folder.Name
    $sourceProcess = [Diagnostics.Process]::Start($launch)
    $sourceHandle = Wait-DropControl 'the independent file source' {
        $sourceProcess.Refresh()
        if ($sourceProcess.HasExited) { throw 'The drag source exited before the test.' }
        if ($sourceProcess.MainWindowHandle -ne [IntPtr]::Zero) { $sourceProcess.MainWindowHandle }
    }
    [DragDesktop]::Move($sourceHandle, 35, 40)
    Start-Sleep -Milliseconds 250
    [DragDesktop]::Check($sourceHandle, 35, 40, $false)
    [DragDesktop]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    try {
        # Wait for the source's STA to materialize the data object before
        # moving. PowerShell cold-start cost varies on hosted workers.
        for ($i = 0; $i -lt 50 -and ![IO.File]::Exists($trace) -and !$sourceProcess.HasExited; $i++) {
            Start-Sleep -Milliseconds 100
        }
        if (![IO.File]::Exists($trace)) { throw 'The source did not start a file drag.' }
        Start-Sleep -Milliseconds 150
        if ([DragDesktop]::GetForegroundWindow() -ne $sourceHandle) { throw 'The source did not take focus.' }
        [DragDesktop]::Move($sourceHandle, 90, 40)
        Start-Sleep -Milliseconds 200
        # Send several DragOver updates after entering the target HWND.
        foreach ($offset in 32, 24, 16, 8, 0) {
            [DragDesktop]::Move($handle, ($x - $offset), $y)
            Start-Sleep -Milliseconds 180
        }
        # Give the WinUI data adapter time to project the Shell formats.
        Start-Sleep -Milliseconds 1000
        if ($sourceProcess.HasExited) { throw 'The Shell source stopped before button release.' }
        [DragDesktop]::Check($handle, $x, $y, $true)
        Write-Host "Left button held at ($x, $y) over the installed app before release."
    } finally {
        [DragDesktop]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    }
    $dialog = Wait-DropControl 'the installed app draft destination and file confirmation' {
        if ($sourceProcess.HasExited -and $sourceProcess.ExitCode -ne 0) {
            throw 'The OLE source ended without a Copy result.'
        }
        Get-DropDialog
    }
    $chooser = $dialog.Chooser
    $upload = $dialog.Primary
    Write-Host "Found DraftDestination and $($upload.Current.AutomationId) in one installed app root."
    # A collapsed combo may expose the displayed status or value before
    # realizing the selected item. Require the exact chat title.
    $pattern = $null
    $selected = $null
    if ($chooser.Current.ItemStatus) { $selected = $chooser.Current.ItemStatus }
    if (!$selected -and $chooser.TryGetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern, [ref]$pattern)) {
        $selection = $pattern.Current.GetSelection()
        if ($selection.Length -eq 1) { $selected = $selection[0].Current.Name }
    }
    if (!$selected -and $chooser.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
        $selected = $pattern.Current.Value
    }
    if (!$selected -or !$selected.StartsWith('Garden planner · ', [StringComparison]::Ordinal)) {
        throw 'The drop did not select the requested chat.'
    }
    $before = Wait-DropControl 'the unchanged chat before confirming the upload' {
        $sample = Read-DraftSample
        if ($sample -and $sample.tick -gt $initial.tick) { $sample }
    }
    if ($before.peak -ne 0 -or (Get-DraftAttachments)) { throw 'The attachment appeared before upload confirmation.' }
    Invoke-DropButton $upload
    $confirmed = $true
    $attached = Wait-DropControl 'one completed removable attachment in the unsent WebView2 draft' {
        $sample = Read-DraftSample
        if ($sample -and $sample.tick -gt $before.tick -and $sample.total -eq 1 -and $sample.expected -eq 1 -and
            $sample.done -eq 1 -and $sample.visible -eq 1 -and $sample.clicks -eq 0) { $sample }
    }
    if (!$sourceProcess.WaitForExit(6000) -or $sourceProcess.ExitCode -ne 0) { throw 'The OLE source did not finish copying.' }
    $items = @(Get-DraftAttachments)
    $invoke = $null
    if ($items.Count -eq 1 -and $items[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
        Write-Host 'Confirmed one completed, visible attachment. Invoking Remove through WebView2 UI Automation.'
        $invoke.Invoke()
    } else {
        Write-Host "Confirmed one completed, visible attachment. Remove UIA peers: $($items.Count). Using a hit-tested mouse click."
        Click-DraftRemoval $attached
    }
    [void](Wait-DropControl 'the attachment to leave the unsent draft' {
        $sample = Read-DraftSample
        $title = Find-DropNodes $window $automationId 'CurrentChatTitle' | Select-Object -First 1
        $sample -and $sample.tick -gt $attached.tick -and $sample.total -eq 0 -and $sample.peak -eq 1 -and
            $sample.clicks -eq 1 -and $title -and $title.Current.Name -eq 'Garden planner' -and !(Get-DraftAttachments)
    })
    Write-Host 'OLE file drag passed. The inactive installed window received a file, selected Garden planner and showed one removable draft attachment.'
} catch {
    if ($confirmed) {
        try {
            $documents = @(Find-DropNodes $window $type ([System.Windows.Automation.ControlType]::Document)).Count
            $stillOpen = [bool](Get-DropDialog)
            $failuresSeen = 0
            foreach ($root in Get-AppRoots) {
                foreach ($text in "Couldn't add the draft", 'Upload stopped', "The app couldn't finish that action") {
                    if (Find-DropNodes $root ([System.Windows.Automation.AutomationElement]::NameProperty) $text) {
                        $failuresSeen++
                    }
                }
            }
            Write-Host "After Upload: UIA documents=$documents, chooser still open=$stillOpen, error prompts=$failuresSeen."
        } catch { Write-Host 'The dialog closed before diagnostics were available.' }
    }
    throw
} finally {
    if ($lastSample) { Write-Host "Last composer counts and hit test: $($lastSample | ConvertTo-Json -Compress)" }
    if ($sourceProcess) {
        if (!$sourceProcess.HasExited) {
            [void]$sourceProcess.CloseMainWindow()
            if (!$sourceProcess.WaitForExit(3000)) { $sourceProcess.Kill(); $sourceProcess.WaitForExit() }
        }
        $sourceProcess.Dispose()
    }
    if ([IO.File]::Exists($trace)) {
        Write-Host "OLE source events: $([IO.File]::ReadAllLines($trace) -join ', ')"
        [IO.File]::Delete($trace)
    }
    Write-Host "OLE dialog search saw $rootCount installed app roots. Found DraftDestination: $foundChooser."
    [IO.File]::Delete($path)
    $folder.Delete()
}
