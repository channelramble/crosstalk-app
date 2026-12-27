using Crosstalk;

internal static class ReviewAxe
{
    public static void Run(Action<bool, string> check)
    {
        const string rule = "BoundingRectangleNotNull";
        var blank = new AxeReport(4, 2, 2, 2);
        var live = new AxeReport(4, 2, 0, 0);
        for (int i = 0; i < 2; i++)
        {
            live = live.Classify(rule, "Chrome/EmbeddedBrowserTabRootView in Chrome/NonClientView in Chrome/RootView in Win32/Chrome_WidgetWin_1");
            live = live.Classify(rule, "Chrome/EmbeddedBrowserDownloadView in Chrome/ClientView in Chrome/NativeFrameView in Chrome/NonClientView");
        }
        check(live == blank && live.Matches(blank), "Recognize matching runtime-only WebView2 objects");
        check(!live.Matches(new(0, 2, 0, 0)), "The empty page must reproduce the findings");
        check(!(live with { Errors = 5 }).Matches(blank), "Do not subtract new app failures");
        check(!(live with { Errors = 5, TabRoots = 3 }).Matches(blank), "Reject extra provider failures");
        check(!live.Matches(blank with { Errors = 5 }), "Reject unrelated errors in the reference");
        check(!new AxeReport(0, 0, 0, 0).Matches(new(0, 0, 0, 0)), "Require the embedded browser to be scanned");
        check(live.Classify(rule, "XAML/Button") == live, "Keep native bounds failures separate from provider issues");
        check(live.Classify(rule, "Chrome/EmbeddedBrowserDownloadView in Chrome/Document") == live,
            "Only exact provider ancestry can match");
        check(live.Classify("NameIsNotEmpty", AxeReport.TabRoot) == live, "A different rule always fails");
    }
}
