namespace Crosstalk;

// Axe sees two non-client objects supplied by the WebView2 runtime even
// on an empty document. Count only these exact UIA paths and this one rule.
// Keep the scanner's full error count and all of its diagnostics.
internal sealed record AxeReport(int Errors, int Referrals, int TabRoots, int Downloads)
{
    public const string TabRoot = "Chrome/EmbeddedBrowserTabRootView in Chrome/NonClientView in Chrome/RootView in Win32/Chrome_WidgetWin_1";
    public const string Download = "Chrome/EmbeddedBrowserDownloadView in Chrome/ClientView in Chrome/NativeFrameView in Chrome/NonClientView";

    public AxeReport Classify(string rule, string path) => (rule, path) switch
    {
        ("BoundingRectangleNotNull", TabRoot) => this with { TabRoots = TabRoots + 1 },
        ("BoundingRectangleNotNull", Download) => this with { Downloads = Downloads + 1 },
        _ => this
    };

    // Never subtract native findings, document controls or unrelated failures
    // present in both runs. Fail on extra occurrences, even of a known class.
    public bool Matches(AxeReport blank) =>
        Errors == TabRoots + Downloads && blank.Errors == blank.TabRoots + blank.Downloads &&
        Referrals == blank.Referrals && Referrals is 1 or 2 &&
        TabRoots <= blank.TabRoots && blank.TabRoots <= Referrals &&
        Downloads <= blank.Downloads && blank.Downloads <= Referrals;
}
