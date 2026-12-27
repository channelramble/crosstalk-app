package app.crosstalk.android;

import java.util.HashMap;
import java.util.Map;

public final class ReviewNotesTest {
    private static void check(boolean expected) {
        if (!expected) throw new AssertionError("A stale or duplicate action changed an active notification");
    }

    @org.junit.Test public void lateRepliesAreDraftsButDuplicateTapsAreNot() {
        NotificationActions state = new NotificationActions();
        state.posted("chat", "card");
        check(state.reply("chat", "card", "card", "first") == NotificationActions.Reply.SEND);
        check(state.reply("chat", "card", "card", "first") == NotificationActions.Reply.ALREADY_SENDING);
        check(state.reply("chat", "card", "card", "next") == NotificationActions.Reply.KEEP_DRAFT);
        state.removed("chat");
        check(state.reply("chat", "card", null, "first") == NotificationActions.Reply.KEEP_DRAFT);
        state.posted("chat", "replacement");
        check(state.reply("chat", "card", "replacement", "late") == NotificationActions.Reply.KEEP_DRAFT);
        check(state.claim("chat", "replacement", "replacement"));
    }

    @org.junit.Test public void onlyTheUnconfirmedOriginalRequestExpiresAtPong() {
        // Android kept these cards while the app process was stopped.
        var actions = new NotificationActions();
        var visible = Map.of("home:answered", "one", "home:pending", "two",
                "other:answered", "three", "home-new-session:answered", "four");
        var replay = actions.beginReplay("home", visible);
        check(!actions.claim("home:answered", "one", "one"));
        check(actions.actionable("other:answered", "three", "three"));
        check(actions.actionable("home-new-session:answered", "four", "four"));
        check(!actions.acceptRequest(actions.beginReplay("other", Map.of()), "home:answered", true, true));
        check(actions.acceptRequest(replay, "home:pending", true, true));
        check(!actions.actionable("home:pending", "two", "two"));
        var expired = actions.finishReplay(replay, visible);
        check(expired.equals(Map.of("home:answered", "one")));
        expired.keySet().forEach(actions::removed);
        check(!actions.claim("home:answered", "one", "one"));
        check(actions.claim("home:pending", "two", "two"));
        check(actions.finishReplay(replay, visible).isEmpty());
    }

    @org.junit.Test public void simultaneousPushReplacementAndWithdrawalSurviveReconciliation() {
        var actions = new NotificationActions();
        var visible = new HashMap<>(Map.of("home:old", "one", "home:live", "two",
                "home:replacement", "three", "home:withdrawn", "four", "home:dismissed", "five"));
        var replay = actions.beginReplay("home", visible);
        // The old serial may remain visible briefly after notify() or cancel().
        actions.posted("home:old", "six");
        check(actions.acceptRequest(replay, "home:live", true, true));
        visible.put("home:replacement", "seven");
        actions.removed("home:withdrawn");
        visible.remove("home:dismissed");
        actions.posted("home:new", "eight");
        visible.put("home:new", "eight");
        check(actions.finishReplay(replay, visible).isEmpty());
        check(actions.claim("home:old", "six", "six"));
        check(actions.claim("home:new", "eight", "eight"));
        check(!actions.claim("home:withdrawn", "four", "four"));
    }

    @org.junit.Test public void lateDuplicatePushCannotConfirmAnEmptyReplay() {
        var actions = new NotificationActions();
        var visible = Map.of("home:answered", "visible");
        var old = actions.beginReplay("home", visible);
        var stream = actions.beginReplay("home", visible);
        check(!actions.acceptRequest(old, "home:answered", true, true));
        check(!actions.acceptRequest(null, "home:answered", true, true));
        check(!actions.acceptRequest(null, "home:answered", true, false));
        check(actions.acceptRequest(null, "home:new", true, false));
        actions.publishing("home:new", "fresh");
        check(actions.finishReplay(stream, visible).equals(visible));
        check(actions.current("home:new", "fresh", "fresh"));
    }

    @org.junit.Test public void stalePushCannotRestoreButtonsAfterAnOpenOnlyStreamReplacement() {
        var actions = new NotificationActions();
        String key = "home:check";
        actions.posted(key, "buttons");
        var stream = actions.beginReplay("home", Map.of(key, "buttons"));
        check(actions.acceptRequest(stream, key, true, true));
        actions.publishing(key, "open-only");
        check(!actions.acceptRequest(null, key, true, false)); // notify() is still pending
        actions.finishedPublishing(key, "open-only");
        check(!actions.acceptRequest(null, key, true, true)); // the OS accepted it
        check(actions.finishReplay(stream, Map.of(key, "open-only")).isEmpty());
        check(!actions.claim(key, "buttons", "buttons"));
        check(actions.current(key, "open-only", "open-only"));
        check(!actions.acceptRequest(null, key, true, true)); // even after pong
        check(actions.acceptRequest(stream, key, true, true)); // stream updates remain live
        actions.publishing("home:other", "attempt");
        actions.finishedPublishing("home:other", "attempt");
        check(actions.acceptRequest(null, "home:other", true, false)); // failed delivery may retry
    }

    @org.junit.Test public void timeoutRetriesOnlyANeverReadyCurrentStream() {
        var actions = new NotificationActions();
        var visible = Map.of("home:request", "one");
        var stopped = actions.beginReplay("home", visible);
        var failed = actions.beginReplay("home", visible);
        check(!actions.retryOnTimeout(stopped, false));
        check(actions.retryOnTimeout(failed, false));
        check(!actions.retryOnTimeout(failed, false));
        var olderHub = actions.beginReplay("home", visible);
        check(!actions.retryOnTimeout(olderHub, true));
        check(actions.finishReplay(olderHub, visible).isEmpty());
        check(actions.actionable("home:request", "one", "one"));
        check(actions.acceptRequest(olderHub, "home:new", true, false));
    }

    @org.junit.Test public void supersededPongCannotEndTheNewSocketsReplay() {
        var actions = new NotificationActions();
        var visible = Map.of("home:check", "one", "other:check", "two");
        var stopped = actions.beginReplay("home", visible);
        var peer = actions.beginReplay("other", visible);
        var current = actions.beginReplay("home", visible);
        check(actions.finishReplay(stopped, visible).isEmpty());
        check(!actions.actionable("home:check", "one", "one"));
        actions.abandonReplay("other");
        check(actions.finishReplay(peer, visible).isEmpty());
        check(actions.actionable("other:check", "two", "two"));
        check(actions.finishReplay(current, visible).equals(Map.of("home:check", "one")));
    }

    @org.junit.Test public void notificationLifetime() {
        NotificationActions actions = new NotificationActions();
        String key = "home:check";
        String other = "other:check";
        actions.posted(key, "first");
        actions.posted(other, "remote");
        check(actions.claim(key, "first", "first"));
        check(!actions.claim(key, "first", "first")); // Deny tapped while Approve is running.
        check(!actions.claim(other, "first", "remote"));
        actions.release(key, "first"); // Retry after a failed send.
        check(actions.claim(key, "first", "first"));
        actions.posted(key, "second");
        check(!actions.current(key, "first", "first")); // A late success cannot dismiss a replacement.
        check(!actions.claim(key, "first", "second"));
        check(!actions.claim(key, "second", "first")); // The OS has not replaced the old entry yet.
        check(actions.claim(key, "second", "second"));
        actions.release(key, "first"); // An older failure must not unlock its replacement.
        check(!actions.claim(key, "second", "second"));
        actions.removed(key);
        check(!actions.current(key, "second", "second")); // Cancellation is asynchronous.
        check(!actions.claim(key, "second", "second"));
        check(actions.claim(other, "remote", "remote"));
        // After a process restart an OS card with the exact same serial is still usable once.
        NotificationActions restarted = new NotificationActions();
        check(!restarted.claim(key, "second", null));
        check(!restarted.claim(key, "second", "replacement"));
        check(restarted.claim(key, "replacement", "replacement"));
        check(!restarted.claim(key, "replacement", "replacement"));
    }
}
