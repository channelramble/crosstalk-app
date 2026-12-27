using Crosstalk;

static class ReviewHandshake
{
    public static void Run(Action<bool, string> check)
    {
        var ready = new NoticeEvent("ready", null, null);
        var pong = new NoticeEvent("pong", null, null);
        var item = new NoticeEvent("note", new Notice("ap2", "Garden", "Review", "garden", null), "ap2");
        var withdrawal = new NoticeEvent("withdraw", null, "ap2");
        using var listener = new CancellationTokenSource();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(listener.Token);
        var stalled = new NoteHandshake(deadline.Token, listener.Token);
        check(!stalled.Accept(item) && !stalled.Accept(withdrawal) && !stalled.Accept(pong) &&
            stalled.ReceiveToken == deadline.Token, "Early notes, withdrawals and pongs cannot bypass or reset the deadline");
        deadline.Cancel();
        check(stalled.ReceiveToken.IsCancellationRequested, "A missing ready cancels a blocked read");
        bool expired = false;
        try { stalled.Accept(ready); }
        catch (OperationCanceledException) { expired = true; }
        check(expired, "A buffered late ready cannot resurrect the expired connection");

        using var fresh = CancellationTokenSource.CreateLinkedTokenSource(listener.Token);
        var stream = new NoteHandshake(fresh.Token, listener.Token);
        check(stream.Accept(ready) && !stream.Accept(ready), "Start only one replay after ready");
        fresh.Cancel();
        check(stream.ReceiveToken == listener.Token && stream.Accept(item) && stream.Accept(withdrawal),
            "A ready computer without JSON pong keeps delivering after the initial deadline");
        check(stream.Accept(pong) && !stream.Accept(pong) && stream.Accept(item),
            "Only the first JSON pong after ready can finish replay");
        listener.Cancel();
        check(stream.ReceiveToken.IsCancellationRequested, "Stopping the listener still cancels a live read");
    }
}
