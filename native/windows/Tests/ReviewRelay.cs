using Crosstalk;

static class ReviewRelay
{
    public static void Run(Action<bool, string> check)
    {
        var relay = new Machine("", "Relay", "https://relay.invalid", "demo", true);
        var source = new Machine("https://studio.invalid", "Studio", "https://studio.invalid", "demo", false);
        var saved = new Session([relay, source]);
        var forwarded = NoticeEvent.Parse("""
            {"t":"note","note":{"title":"Garden","body":"Review the changes","tag":"rl1-ap2","room":"garden",
             "request":true,"from":{"url":"https://studio.invalid","name":"Studio"}}}
            """u8)?.Note ?? throw new InvalidDataException("The relayed request did not parse");
        var withdraw = NoticeEvent.Parse("""{"t":"withdraw","tag":"rl1-ap2"}"""u8)?.Tag
            ?? throw new InvalidDataException("The withdrawal did not parse");
        var cards = new PresentedNotices();
        var via = cards.Add(relay, forwarded);
        var local = cards.Add(relay, forwarded with { Tag = "ap2", From = null });
        check(forwarded.IsRequest && !forwarded.IsDirectRequest && via.HistoryGroup == null &&
            local.HistoryGroup == Presented.ApprovalGroup(relay), "Only direct requests join this computer's pending group");
        check(via.Tag == Presented.TagOf(relay.Url, withdraw) && Presented.Source(saved, via.RouteKey) == source &&
            Presented.Source(new Session([relay]), via.RouteKey) == null, "Withdraw on the relay and open only on the source");
        check(!via.Permits(via.Key, "approve", true) && !via.Permits(via.Key, "deny", true) &&
            !via.Permits(via.Key, "reply", true) && via.Permits(via.Key, "open", true), "Forwarded requests always open their chat");
        check(cards.Reconcile(relay, []).SequenceEqual([local.Tag]) && cards.Showing(relay, forwarded),
            "An empty replay removes a direct request but preserves the relayed card");
        check(cards.KnownRequest(relay, forwarded with { Body = "Review the new changes" }) &&
            !cards.KnownRequest(source, forwarded), "Revisions of a relay request replace the card silently only on the relay");

        var restarted = new PresentedNotices();
        restarted.RememberHistory(via.HistoryGroup ?? "", via.Tag);
        restarted.RememberHistory(local.HistoryGroup, local.Tag);
        check(restarted.Reconcile(relay, []).SequenceEqual([local.Tag]) && restarted.KnownRequest(relay, forwarded) &&
            !restarted.Showing(relay, forwarded), "Restored relay history survives reconciliation and silences a new presentation");
        restarted.Withdraw(relay.Url, withdraw);
        check(!restarted.KnownRequest(relay, forwarded), "A withdrawal without source information removes a restored relay tag");
        cards.Withdraw(source.Url, withdraw);
        check(cards.Showing(relay, forwarded), "Withdrawing the same tag on another socket does not affect the relay");
        cards.Withdraw(relay.Url, withdraw);
        check(!cards.KnownRequest(relay, forwarded) && cards.Take(via.Key, "open", true) == null,
            "An explicit prefixed withdrawal removes the live relay card");
    }
}
