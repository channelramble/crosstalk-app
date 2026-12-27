package app.crosstalk.android;

import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/** Track the latest delivery of each machine-scoped tag while Android applies updates asynchronously. */
final class NotificationActions {
    private static final int LIMIT = 512;
    private static final class Entry {
        final String serial;
        boolean claimed;
        boolean publishing;
        String inFlightReply;
        Entry(String serial) { this.serial = serial; }
    }

    private final LinkedHashMap<String, Entry> cards = new LinkedHashMap<>();

    // A fresh socket can only retire requests that already existed when it
    // connected. Keep their OS serials, including after a process restart.
    static final class Replay {
        private final String machine;
        private final Map<String, String> before = new HashMap<>();
        private final Set<String> confirmed = new HashSet<>();
        private Replay(String machine) { this.machine = machine; }
    }

    private final Map<String, Replay> replays = new HashMap<>();

    synchronized Replay beginReplay(String machine, Map<String, String> directRequests) {
        Replay replay = new Replay(machine);
        String prefix = machine + ":";
        directRequests.forEach((key, serial) -> {
            if (key.startsWith(prefix) && current(key, serial, serial)) replay.before.put(key, serial);
        });
        replays.put(machine, replay);
        return replay;
    }

    // Only the stream can refresh an existing request. A push can be a
    // delayed fallback carrying an older version, even after the user acted.
    synchronized boolean acceptRequest(Replay stream, String key, boolean direct, boolean shown) {
        if (stream == null) {
            Entry entry = cards.get(key);
            if (shown || (entry != null && entry.publishing)) return false;
            for (Replay replay : replays.values()) {
                if (replay.before.containsKey(key)) return false;
            }
            return true;
        }
        if (!key.startsWith(stream.machine + ":")) return false;
        Replay active = replays.get(stream.machine);
        if (active != null && active != stream) return false;
        if (direct && active != null && active.before.containsKey(key)) active.confirmed.add(key);
        return true;
    }

    // A connection which never authenticated must retry. Older authenticated
    // hubs without JSON pong may keep sending live notes on this same socket.
    synchronized boolean retryOnTimeout(Replay replay, boolean ready) {
        return replays.remove(replay.machine, replay) && !ready;
    }

    // Callers hold this same monitor until each matched OS notification is
    // cancelled, so an intervening push can never lose its replacement card.
    synchronized Map<String, String> finishReplay(Replay replay, Map<String, String> visible) {
        Map<String, String> expired = new HashMap<>();
        if (!replays.remove(replay.machine, replay)) return expired;
        replay.before.forEach((key, serial) -> {
            if (!replay.confirmed.contains(key) && current(key, serial, visible.get(key))) expired.put(key, serial);
        });
        return expired;
    }

    synchronized void abandonReplay(String machine) {
        replays.remove(machine);
    }

    synchronized boolean actionable(String key, String serial, String visible) {
        if (!current(key, serial, visible)) return false;
        for (Replay replay : replays.values()) {
            if (serial.equals(replay.before.get(key))) return false;
        }
        return true;
    }

    synchronized void posted(String key, String serial) {
        cards.remove(key);
        cards.put(key, new Entry(serial));
        if (cards.size() > LIMIT) cards.remove(cards.keySet().iterator().next());
    }

    synchronized void publishing(String key, String serial) {
        posted(key, serial);
        cards.get(key).publishing = true;
    }

    synchronized void finishedPublishing(String key, String serial) {
        Entry entry = cards.get(key);
        if (entry != null && serial.equals(entry.serial)) entry.publishing = false;
    }

    synchronized void removed(String key) {
        posted(key, null);
    }

    synchronized boolean current(String key, String serial, String visible) {
        Entry entry = cards.get(key);
        return serial != null && !serial.isEmpty() && serial.equals(visible)
                && (entry == null || serial.equals(entry.serial));
    }

    synchronized void release(String key, String serial) {
        Entry entry = cards.get(key);
        if (entry != null && serial.equals(entry.serial)) {
            entry.claimed = false;
            entry.inFlightReply = null;
        }
    }

    enum Reply { SEND, ALREADY_SENDING, KEEP_DRAFT }

    synchronized Reply reply(String key, String serial, String visible, String text) {
        Entry entry = cards.get(key);
        if (entry != null && entry.claimed && serial.equals(entry.serial) && text.equals(entry.inFlightReply))
            return Reply.ALREADY_SENDING;
        if (!claim(key, serial, visible)) return Reply.KEEP_DRAFT;
        cards.get(key).inFlightReply = text;
        return Reply.SEND;
    }

    synchronized boolean claim(String key, String serial, String visible) {
        if (!actionable(key, serial, visible)) return false;
        // A system notification can outlive this process. Its private serial survives in the OS card.
        Entry entry = cards.get(key);
        if (entry != null && entry.claimed) return false;
        posted(key, serial);
        cards.get(key).claimed = true;
        return true;
    }
}
