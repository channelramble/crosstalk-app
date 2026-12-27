using Axe.Windows.Automation;
using Crosstalk;
using System.Text.Json;

// Run outside the WinUI process so UI Automation never waits on its own UI thread.
// Only the disposable fixture starts this program. Do not save screenshots, tree
// dumps, accessible text, URLs or properties that might describe other windows.
if (args.Length != 1 || !int.TryParse(args[0], out var pid) || pid < 1) return 2;
var config = Config.Builder.ForProcessId(pid).Build();
var scanner = ScannerFactory.CreateScanner(config);
using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(45));
var scan = await scanner.ScanAsync(null, timeout.Token);
if (scan.WindowScanOutputs.Count == 0) return 3;
// The SDK always flags each Chromium document with a referral to a web
// scanner. Fixture.cs audits those documents through WebView2's AX tree.
// Preserve every actual finding, including native bounds and labeling errors.
int errors = 0, referrals = 0;
var report = new AxeReport(0, 0, 0, 0);
foreach (var window in scan.WindowScanOutputs)
{
    errors += window.ErrorCount;
    foreach (var group in window.Errors.GroupBy(e => e.Rule.ID))
    {
        Console.Error.WriteLine($"Axe.Windows {group.Key} ({group.Count()}) {group.First().Rule.Description}");
        if (group.Key.ToString() == "ChromiumComponentsShouldUseWebScanner")
        {
            referrals += group.Count();
            continue;
        }
        foreach (var failure in group)
        {
            var nodes = new List<string>();
            for (var node = failure.Element; node != null && nodes.Count < 4; node = node.Parent)
            {
                string Kind(string key) => node.Properties != null && node.Properties.TryGetValue(key, out var value)
                    && value is { Length: > 0 and <= 90 } && value.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-')
                    ? value : "?";
                nodes.Add($"{Kind("FrameworkId")}/{Kind("ClassName")}");
            }
            var path = string.Join(" in ", nodes);
            Console.Error.WriteLine("  Element types: " + path);
            report = report.Classify(group.Key.ToString(), path);
        }
    }
}
Console.Error.WriteLine($"Axe.Windows inspected {scan.WindowScanOutputs.Count} window(s), {errors - referrals} finding(s), {referrals} WebView2 referral(s).");
Console.WriteLine(JsonSerializer.Serialize(report with { Errors = errors - referrals, Referrals = referrals }));
return errors == referrals ? 0 : 1;
