package app.crosstalk.android

import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.FutureTask
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeRequestsTest {
    private val home = "https://hub.invalid"
    private val remote = "https://work.invalid:8443"
    private val session = requireNotNull(Session.paired(home, "example-home").adding(Session.paired(remote, "example-other")))

    @Test fun folderPackingIsNotAnOutstandingPickerOnRestart() {
        assertFalse(awaitingPicker(restored = false, callback = true, packing = true))
        assertTrue(awaitingPicker(restored = false, callback = true, packing = false))
        assertTrue(awaitingPicker(restored = true, callback = false, packing = false))
        assertFalse(awaitingPicker(restored = false, callback = false, packing = false))
    }

    @Test fun aPickerResultCanOnlyResumeWithBothOriginalSignIns() {
        val owner = checkNotNull(session.byKey("")).id
        val machine = checkNotNull(session.byKey(remote)).id
        val pick = PickTarget(owner, machine, "garden")
        assertEquals("garden", pick.destination(session)?.room)
        assertNull(pick.destination(checkNotNull(session.isolated(remote))))
        assertNull(pick.destination(checkNotNull(session.without(remote))))
        assertNull(pick.destination(session.repaired(Session.paired(home, "changed"))))
        assertNull(PickTarget(owner, machine, "../room").destination(session))
    }

    @Test fun sharedDraftReusesOnePacketAfterReloadIncludingFolderWithoutText() {
        val machine = checkNotNull(session.byKey(remote))
        val folder = JSONObject().put("name", "Seeds.zip").put("folder", true)
            .put("url", "/api/rooms/garden/uploads/first.zip")
        for ((body, files) in listOf("basil" to emptyList<JSONObject>(), "" to listOf(folder), "thyme" to listOf(folder))) {
            val row = ReplyDrafts.share(session, machine, "garden", body, files)
            val serial = row.text("serial")
            assertTrue(serial.isNotBlank())
            val original = checkNotNull(ReplyDrafts.packet(row, session))
            assertEquals(serial, original.text("id"))
            assertEquals(body, original.text("text"))
            assertEquals("garden", original.text("room"))
            assertEquals(remote, original.text("machine"))
            assertEquals(files.map { it.toString() }, original.array("attachments").map { it.toString() })
            val restored = JSONObject(row.toString())
            assertEquals(original.toString(), ReplyDrafts.packet(restored, session)?.toString())
            assertNotEquals(serial, ReplyDrafts.share(session, machine, "garden", body, files).text("serial"))
            assertNull(ReplyDrafts.packet(restored, session.without(remote)))
            assertNull(ReplyDrafts.packet(restored, session.isolated(remote), manual = true))
            assertNull(ReplyDrafts.packet(restored, session.adding(Session.paired(remote, "replacement"))))
            val other = Session.paired(home, "replacement").adding(Session.paired(remote, "example-other"))
            assertNull(ReplyDrafts.packet(restored, other, manual = true))
            restored.put("at", System.currentTimeMillis() - 86_400_001L)
            assertNull(ReplyDrafts.packet(restored, session))
            assertEquals(serial, ReplyDrafts.packet(restored, session, manual = true)?.text("id"))
        }
        assertTrue(runCatching { ReplyDrafts.share(session, machine, "other", "", listOf(folder)) }.isFailure)
    }

    @Test fun retryOnlyUntilConfirmationOrExplicitRemoval() {
        val receipts = DraftReceipts()
        val ack = JSONObject().put("t", "composed").put("id", "garden")
        assertTrue(receipts.offer("garden", "studio"))
        assertTrue(receipts.retry("garden", "studio"))
        assertFalse(receipts.retry("garden", "other"))
        assertEquals(false, receipts.receive(ack.put("ok", false)) { true })
        assertFalse(receipts.offer("garden", "studio"))
        assertTrue(receipts.retry("garden", "studio"))
        assertEquals(true, receipts.receive(ack.put("ok", true)) { true })
        assertFalse(receipts.retry("garden", "studio"))
        assertTrue(receipts.offer("seeds", "studio"))
        receipts.cancel("seeds")
        assertFalse(receipts.retry("seeds", "studio"))
        assertFalse(receipts.offer("seeds", "studio"))
        assertNull(receipts.receive(ack.put("id", "seeds")) { true })
    }

    @Test fun aResourceBelongsToExactlyOnePairedMachine() {
        for (path in listOf(
            "/api/rooms/test/uploads/My%20photo.jpg",
            "/api/rooms/test/files?path=Documents%2FGarden.pdf",
            "/api/rooms/test/folders/id/name?file=readme.md",
            "/api/chats/test/export.md",
        )) {
            val file = checkNotNull(session.fileRequest(remote + path, "Archive", false))
            assertEquals(remote, file.machine.key)
            assertEquals("Bearer example-other", file.machine.request(file.path).build().header("Authorization"))
            assertFalse(file.link)
        }
        val link = checkNotNull(session.fileRequest("$home/#/room/test", "Chat", true))
        assertTrue(link.link)
        assertEquals("", link.machine.key)
        assertNull(session.fileRequest("$home/#/room/test", "Chat", false))
        assertFalse(session.machines.first().toString().contains("example-home"))
        assertNotEquals(session.machines[0].id, session.machines[1].id)
    }

    @Test fun refuseUnpairedOrAmbiguousDownloads() {
        for (raw in listOf(
            "https://hub.invalid.attacker.invalid/api/chats/test/export.md",
            "https://hub.invalid@outside.invalid/api/chats/test/export.md",
            "https://hub.invalid:8443/api/chats/test/export.md",
            "http://hub.invalid/api/chats/test/export.md",
            "$home/api/chats/test/export.md?auth=test",
            "$home/api/chats/test/export.md#fragment",
            "$home/api/rooms/test/uploads/..",
            "$home/api/rooms/test/uploads/%2E%2E",
            "$home/api/rooms/test/uploads/hidden%2Ffile",
            "$home/api/rooms/test/uploads/bad%5cfile",
            "$home/api/rooms/test/files?path=file&another=yes",
            "$home/api/rooms/test/files?other=text",
            "$home/api/rooms/test/folders/id/name",
            "$home/api/rooms/test/messages",
            "$home/api/approvals/x",
            "$home/#/room/name?key=yes",
            "$home/#/settings",
        )) assertNull(raw, session.fileRequest(raw, "download", true))
        assertEquals("download", fileName("..."))
        assertEquals("_NUL.txt", fileName("NUL.txt"))
        assertEquals("Home.LNK.download", fileName("Home.LNK"))
        assertFalse(fileName("../folder/file\\evil\u202E.exe").any { it == '/' || it == '\\' || it == '\u202E' })
    }

    @Test fun pairingAndNavigationAreSeparateAndNeverCarryAnAction() {
        val pair = checkNotNull(appLink("crosstalk://pair?url=https%3A%2F%2Fhub.invalid#pair=ABCD-EFGH"))
        assertTrue(pair.pairing)
        assertEquals("$home/#pair=ABCD-EFGH", pair.target)
        assertEquals(pair.target, appLink(pair.target)?.target)
        val chat = checkNotNull(appLink("crosstalk://room/a-b?machine=https%3A%2F%2Fwork.invalid%3A8443"))
        assertEquals("#/room/a-b", chat.target)
        assertEquals(remote, chat.machine)
        assertEquals("", appLink("crosstalk://room/garden")?.machine)
        assertFalse(chat.pairing)
        assertNull(appLink("crosstalk://pair?url=http%3A%2F%2Foutside.invalid#pair=ABCD-EFGH"))
        assertNull(appLink("crosstalk://room/../approval"))
        assertNull(appLink("crosstalk://room/garden?machine="))
        assertNull(appLink("crosstalk://approve/test"))
        assertNull(appLink("crosstalk://room/garden?machine=foo&action=yes"))
        assertNull(go("", "https://outside.invalid"))
        assertNull(go("", "#/approve/abc"))
        assertEquals(remote, go(chat.machine, chat.target)?.getString("machine"))
    }

    @Test fun decisionsNeedMatchingStructuredIdsAndQuestionsOnlyNavigate() {
        val raw = JSONObject().put("room", "garden").put("tag", "check-42").put("title", "Garden")
            .put("url", "./#/room/garden").put("body", "Approve or deny")
        val simple = checkNotNull(noteFrom(raw))
        assertNull(simple.approval)
        assertFalse(simple.canReply)
        val approval = JSONObject().put("id", "check-42").put("kind", "command")
        raw.put("approval", approval)
        val legacy = checkNotNull(noteFrom(JSONObject().put("t", "note").put("note", raw)))
        assertEquals("check-42", legacy.approval)
        assertTrue(legacy.directRequest)
        assertFalse(legacy.canReply)
        for (kind in listOf("question", "unknown", "approve")) {
            approval.put("kind", kind)
            assertNull(noteFrom(raw)?.approval)
        }
        approval.put("kind", "command").put("id", "other")
        assertNull(noteFrom(raw)?.approval)
        approval.put("id", "check-42")
        raw.put("room", "elsewhere")
        assertNull(noteFrom(raw)?.approval)
        raw.remove("approval")
        raw.put("room", "garden").put("tag", "done-garden")
        assertFalse(noteFrom(raw)?.canReply == true)
        raw.put("reply", true)
        assertTrue(noteFrom(raw)?.canReply == true)
        raw.put("question", true)
        assertFalse(noteFrom(raw)?.canReply == true)
        assertNull(noteFrom(JSONObject("""{"t":"withdraw","tag":"check-42"}""")))
    }

    @Test fun forwardedAndTruncatedNoticesNeverOfferActions() {
        val raw = JSONObject().put("room", "garden").put("tag", "check-42").put("title", "Garden")
            .put("url", "./#/room/garden/home")
            .put("approval", JSONObject().put("id", "check-42").put("kind", "command"))
        for (unsafe in listOf("", "x".repeat(151), "a\nb\nc\nd", "do something…", "command...", "a\u202eb", "a\u2028b", "a\u2029b")) {
            assertNull(noteFrom(raw.put("body", unsafe))?.approval)
        }
        val direct = checkNotNull(noteFrom(raw.put("body", "Codex needs your OK: make\nin /tmp").put("request", true)))
        assertEquals("check-42", direct.approval)
        assertEquals("#/room/garden/home", direct.url)
        assertEquals(remote, go(remote, direct.url)?.text("machine"))
        raw.put("from", JSONObject().put("url", remote))
        assertEquals(remote, noteFrom(raw)?.from)
        assertNull(noteFrom(raw)?.approval)
        raw.remove("approval")
        raw.remove("request")
        raw.put("tag", "done-garden").put("reply", true)
        assertFalse(noteFrom(raw)?.canReply == true)
        assertNull(noteFrom(raw.put("from", JSONObject().put("url", "file:///test"))))
        assertNotNull(go("", "#/room/garden/home"))
    }

    @Test fun openOnlyRequestsNeedReplayButMustNeverOfferReply() {
        val raw = JSONObject().put("room", "garden").put("tag", "done-garden").put("title", "Garden")
            .put("url", "./#/room/garden/home").put("body", "Open the chat").put("reply", true)
        val ordinary = checkNotNull(noteFrom(raw))
        assertTrue(ordinary.canReply)
        assertFalse(ordinary.directRequest)
        val event = JSONObject().put("t", "note").put("note", raw.put("request", true))
        val pending = checkNotNull(noteFrom(event))
        assertTrue(pending.needsDecision)
        assertTrue(pending.directRequest)
        assertFalse(pending.canReply)
        assertNull(pending.approval)
        val relayed = checkNotNull(noteFrom(event.put("from", JSONObject().put("url", remote))))
        assertTrue(relayed.needsDecision)
        assertFalse(relayed.directRequest)
        assertFalse(relayed.canReply)
        assertNull(relayed.approval)
        event.remove("from")
        raw.remove("request")
        raw.put("question", true)
        assertTrue(checkNotNull(noteFrom(event)).directRequest)
    }

    @Test fun notificationChoicesAndForwardingRemainIndependent() {
        assertNotEquals(alertChannel(false), alertChannel(true))
        val ids = listOf("home", "remote")
        assertFalse(allPushFailed(ids) { it == "remote" })
        assertTrue(allPushFailed(ids) { true })
        assertFalse(allPushFailed(emptyList()) { true })
        val relay = AppLink("#/room/garden", machine = remote)
        assertNull(relay.relayTarget(false, session))
        assertEquals(remote, relay.relayTarget(true, session)?.getString("machine"))
        assertEquals("", AppLink("#/room/garden", home).relayTarget(true, session)?.getString("machine"))
        assertNull(relay.relayTarget(true, session.without(remote)))
        assertNull(AppLink("#/room/garden", machine = "file:///").relayTarget(true, session))
        val same = ReplyDrafts.entry("home", "garden", "first")
        val next = ReplyDrafts.entry("home", "garden", "first")
        assertNotEquals(same.getString("serial"), next.getString("serial"))
    }

    @Test fun aForwardedChatSurvivesOnlyItsOwnPairingAndOpensOnceAtReady() {
        val source = Session.paired(remote, "example-other")
        val relay = checkNotNull(session.byKey("")).id
        val link = AppLink("#/room/garden/home", remote)
        fun offer() = checkNotNull(RelayPairing.create(link, relay))
        val pending = offer()
        assertTrue(pending.current(checkNotNull(session.without(remote))))
        assertFalse(pending.current(session))
        assertNull(pending.take(true, session))
        assertTrue(pending.paired(source))
        assertTrue(pending.current(session))
        assertNull(pending.take(false, session))
        val go = checkNotNull(pending.take(true, session))
        assertEquals("go", go.text("t"))
        assertEquals(remote, go.text("machine"))
        assertEquals("#/room/garden/home", go.text("url"))
        assertNull(pending.take(true, session))
        assertFalse(pending.paired(source))

        val dismissed = offer()
        dismissed.cancel()
        assertFalse(dismissed.paired(source))
        val replaced = offer()
        assertTrue(replaced.paired(source))
        replaced.cancel()
        assertNull(replaced.take(true, session))
        val mismatch = offer()
        assertFalse(mismatch.paired(Session.paired(home, "example-home")))
        assertNull(mismatch.take(true, session))
        for (updated in listOf(null, session.without(remote), session.adding(Session.paired(remote, "different")),
            Session.paired(home, "different").adding(source))) {
            val stale = offer()
            assertTrue(stale.paired(source))
            assertNull(stale.take(true, updated))
            assertNull(stale.take(true, session))
        }
        assertNull(RelayPairing.create(AppLink("#/approve/test", remote), relay))
        assertNull(RelayPairing.create(AppLink("#/room/garden", "file:///"), relay))
    }

    @Test fun optOutAndTransientListsPreserveConversationChoicesAndPendingTags() {
        for (sdk in listOf(30, 32, 33, 37)) {
            assertFalse(canPublishConversation(sdk, false))
            assertTrue(canPublishConversation(sdk, true))
        }
        val row = Destination("home", "garden", "Garden", "waiting", 1, "home:request")
        assertEquals(listOf(row), mergeDestinations(listOf(row), emptyList(), false))
        assertTrue(mergeDestinations(listOf(row), emptyList(), true).isEmpty())
        fun update(next: Destination) = mergeDestinations(listOf(row), listOf(next), false).single().tag
        assertEquals(row.tag, update(row.copy(title = "New title", tag = "")))
        assertEquals("", update(row.copy(machine = "elsewhere", tag = "")))
        assertEquals("", update(row.copy(state = "idle", tag = "")))
    }

    @Test fun anotherOriginCannotMasqueradeAsHome() {
        val message = JSONObject(session.json.toString())
        message.array("machines").last().put("key", "")
        assertNull(Session.restore(message))
        assertNull(session.adding(Session.paired(home, "test")))
        val poisoned = JSONObject(session.json.toString())
        poisoned.array("machines").last().put("url", home).put("key", home)
        assertNull(Session.restore(poisoned))
        assertNull(Session.restore(session.json, remote))
    }

    @Test fun doNotFollowEvenSameHostRedirects() {
        ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).use { server ->
            val origin = "http://127.0.0.1:${server.localPort}"
            val once = FutureTask {
                server.soTimeout = 5000
                server.accept().use { socket ->
                    socket.soTimeout = 3000
                    val lines = socket.getInputStream().bufferedReader()
                    val headers = generateSequence { lines.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                    val redirect = "HTTP/1.1 302 Found\r\nLocation: $origin/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    socket.getOutputStream().write(redirect.toByteArray())
                    headers
                }
            }
            Thread(once).start()
            val machine = Session.paired(origin, "test-only").machines.single()
            val request = machine.request("/api/chats/garden/export.md").build()
            network.newCall(request).execute().use { assertEquals(302, it.code) }
            assertTrue(once.get().any { it.equals("Authorization: Bearer test-only", true) })
        }
    }
}
