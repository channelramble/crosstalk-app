package app.crosstalk.android

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ProtocolTest {
    @Test fun lockedStoreRequiresRetryBeforePairingAndKeepsEveryComputer() {
        val saved = checkNotNull(Session.paired("https://home.invalid", "a")
            .adding(Session.paired("https://shed.invalid", "b")))
        assertSame(StartupPairing.Retry, readPairing { throw java.io.IOException("locked") })
        assertSame(saved, (readPairing { saved } as StartupPairing.Loaded).session)
        assertNull((readPairing { null } as StartupPairing.Loaded).session)
        assertSame(StartupPairing.Reset, readPairing { throw UnreadablePairing() })
    }

    @Test fun homeRepairReplacesOnlyTheHomeEvenWhenTheAddressChanges() {
        val home = Session.paired("https://home.invalid", "a")
        val other = Session.paired("https://shed.invalid", "b")
        val original = checkNotNull(home.adding(other))
        for (origin in listOf(home.home, "https://moved.invalid")) {
            val fresh = Session.paired(origin, "c")
            val restored = original.repaired(fresh)
            assertEquals(origin, restored.home)
            assertEquals(2, restored.machines.size)
            assertEquals(fresh.byKey("")?.id, restored.byKey("")?.id)
            assertEquals(other.byKey("")?.id, restored.byKey(other.home)?.id)
            assertNull(restored.byId(home.byKey("")?.id))
            assertNull(restored.isolated(other.home)?.byId(fresh.byKey("")?.id))
        }
    }

    @Test fun browserRoutesUseTheCodeFieldAndOnlyExplicitRejectionsConsumeTheCode() {
        val home = "https://box.ts.net"
        assertEquals(home to "ABCD-EFGH", HubAddress.parse("$home/#/settings/devices", "ABCDEFGH"))
        assertNull(HubAddress.parse("$home/#/settings/devices", ""))
        assertNull(HubAddress.parse("$home/#other", "ABCDEFGH"))
        assertTrue(pairingError(401, null).rejected)
        for (status in listOf(421, 429, 503)) {
            val failure = pairingError(status, """{"error":"The computer’s own reason."}""")
            assertFalse(failure.rejected)
            assertEquals("The computer’s own reason.", failure.reason)
        }
        assertEquals("Unknown host.", pairingError(421, "Unknown host.\n").reason)
        assertNull(hubError(421, "<html>error</html>"))
        assertEquals("Crosstalk isn’t running on this computer.", pairingError(502, "<html>").reason)
    }

    @Test fun saveRetryReusesTheAcceptedResponseAndOnlyForThatAddressAndCode() {
        kotlinx.coroutines.runBlocking {
            val attempt = PairingAttempt()
            val home = "https://box.ts.net"
            val code = "ABCDEFGH"
            val fresh = Session.paired(home, "a")
            val failure = runCatching { attempt.submit(home, code, { fresh }, { error("No storage") }) }
            assertTrue(failure.isFailure)
            assertTrue(attempt.canRetry(HubAddress.parse(home, code)))
            assertFalse(attempt.canRetry(HubAddress.parse(home, "ABCDEFGI")))
            assertFalse(attempt.canRetry(HubAddress.parse("https://other.ts.net", code)))
            attempt.submit(home, code, { error("Must not spend the code twice") }, { assertSame(fresh, it) })
            assertFalse(attempt.canRetry(HubAddress.parse(home, code)))
        }
    }

    @Test fun coldStartRecoveryNeverDelegatesHomeTokensToAnotherComputer() {
        assertEquals(8_000L, Recovery.initialWait)
        assertEquals(2_000L, Recovery.noticeWait)
        assertEquals(listOf(4_000L,8_000L,16_000L,32_000L,60_000L,60_000L),
            generateSequence(4_000L, Recovery::nextDelay).take(6).toList())
        val primary = Session.paired("https://home.invalid", "home-only")
        val other = Session.paired("https://studio.invalid", "studio-only")
        val both = checkNotNull(primary.adding(other))
        val fallback = checkNotNull(both.isolated(other.home))
        assertEquals(other.home, fallback.home)
        assertEquals(other.machines.single().id, fallback.machines.single().id)
        assertFalse(fallback.json.toString().contains("home-only"))
        assertNull(both.isolated("https://unknown.invalid"))
        assertEquals(primary.home, both.without(other.home)?.home)
    }

    @Test fun plainLanPairingDoesNotAskNearbyDevicesForVpn() {
        assertEquals("http://studio.local:8451", HubAddress.parse("studio.local:8451", "ABCD-EFGH")?.first)
        assertEquals("https://studio.invalid", HubAddress.parse("studio.invalid", "ABCD-EFGH")?.first)
        assertNull(HubAddress.parse("studio.local/#pair=AB", "ABCD-EFGH"))
        for (remote in listOf("100.64.0.1", "studio.ts.net", "[fd7a:115c:a1e0::2]", "127.0.0.1", "localhost")) {
            assertFalse(remote, HubAddress.needsLan("https://$remote") { error("No DNS needed") })
        }
        for (local in listOf("192.168.1.1", "10.0.0.1", "[fd00::1]", "studio.local")) {
            assertTrue(local, HubAddress.needsLan("https://$local") { error("No DNS needed") })
        }
        assertTrue(HubAddress.needsLan("https://studio.invalid") { listOf("192.168.1.2") })
        assertFalse(HubAddress.needsLan("https://studio") { listOf("100.90.10.2") })
    }

    @Test fun noRemoteEchoDuringTypingOrActionOnConflictingShortcut() {
        val stale = Search("search", "Search chats", "g")
        assertEquals("garden planner", stale.display("garden planner", true))
        assertEquals("g", stale.display("garden planner", false))
        val approve = Item("approve.example", "Approve", key = "mod+shift+y")
        val chat = JSONObject(File("../protocol/fixtures/chrome.json").readText()).chrome()
            .copy(commands = listOf(approve))
        assertEquals(approve, chat.commandFor("mod+shift+y"))
        assertNull(chat.commandFor("mod+1"))
        assertNull(chat.copy(id = "terminal").commandFor(approve.key))
        assertNull(chat.copy(modal = true).commandFor(approve.key))
        assertNull(chat.copy(commands = listOf(approve, approve.copy(act = "other"))).commandFor(approve.key))
    }

    @Test fun compactMarksAreLocalToOneList() {
        val page = JSONObject(File("../protocol/fixtures/list.json").readText())
        val first = page.array("sections").first().array("rows").first()
        first.remove("marks")
        first.put("mark", JSONObject().put("name", "test"))
        page.put("outlines", JSONObject().put("test", JSONObject().put("path", "M1 2Z").put("box", "0 0 5 5")))
        fun mark() = page.chats().sections.first().rows.first().marks.single()
        assertEquals("M1 2Z", mark().path)
        assertEquals("0 0 5 5", mark().box)
        page.remove("outlines")
        assertEquals("", mark().path)
    }

    @Test fun onlyRootsHaveTabsAndRoomBackAlwaysGoesToThePage() {
        val rootTab = Item("view.rooms", "Chats")
        val chrome = JSONObject(File("../protocol/fixtures/chrome.json").readText()).chrome()
        assertFalse(chrome.root)
        assertFalse(chrome.inbox)
        assertEquals("back", chrome.backAction(null)?.act)
        val noBack = chrome.copy(back = null, tabs = listOf(rootTab))
        assertEquals(rootTab, noBack.backAction(null))
        assertNull(noBack.copy(modal = true).backAction(null))
        assertFalse(noBack.copy(id = "settings", modal = true).root)
        assertFalse(chrome.copy(id = "settings").root)
        for (id in listOf("home", "screen", "bookmarks", "terminal", "settings")) {
            val root = noBack.copy(id = id)
            assertTrue(root.root)
            assertEquals(id == "home", root.inbox)
        }
    }

    @Test fun aSheetKeepsTheUnderlyingBarAndClosesThroughItsOwnBackAction() {
        val room = JSONObject(File("../protocol/fixtures/chrome.json").readText()).chrome()
        val close = Item("sheet.close", "Close", "close")
        val sheet = room.copy(modal = true, back = close)
        assertTrue(sheet.sheet)
        assertEquals(close, sheet.backAction(null))
        val bar = sheet.behindSheet(room)
        assertEquals(room.title, bar.title)
        assertEquals(room.mark, bar.mark)
        assertEquals(room.back?.icon, bar.back?.icon)
        assertTrue(bar.back?.disabled == true)
        assertNull(bar.titleAct)
        assertTrue(bar.tabs.isEmpty() && bar.commands.isEmpty())
        assertFalse(sheet.root)
        val legacy = sheet.copy(id = "dialog")
        assertFalse(legacy.sheet)
        assertEquals(legacy, legacy.behindSheet(room))
    }

    @Test fun measuredInsetsAndAgentViewBoxesUseProtocolUnits() {
        val message = Viewport(390, 96, 24, 0, 8).state(true)
        assertEquals(390, message.getInt("width"))
        val insets = message.getJSONObject("insets")
        assertEquals(96, insets.getInt("top"))
        assertEquals(24, insets.getInt("bottom"))
        assertEquals(8, insets.getInt("right"))
        assertEquals(0, insets.getInt("left"))
        val json = JSONObject(File("../protocol/fixtures/chrome.json").readText())
        val outline = "M0 1H24V20Z"
        json.getJSONObject("screen").getJSONObject("mark").put("box", "8 8 48 48").put("path", outline)
        val mark = checkNotNull(json.chrome().mark)
        assertEquals(outline, mark.path)
        assertEquals(IconBox(8f, 8f, 48f, 48f), IconBox.read(mark.box))
        assertEquals(IconBox(0f, 0f, 24f, 24f), IconBox.read(""))
        for (bad in listOf("0 0 -1 0", "0 0 NaN 10", "invalid", "0 0 1e8 42")) assertNull(IconBox.read(bad))
    }

    @Test fun androidSettingsReflectPermissionsWithoutConfusingASwitchWithAButton() {
        val off = androidSettings(false, true, true, false)
        val on = androidSettings(true, true, true, true)
        assertEquals("settings", off.text("t"))
        val button = off.array("items").single()
        assertEquals("android.preferences", button.text("act"))
        assertEquals("notifications", button.text("about"))
        assertFalse(button.has("on"))
        assertNotEquals(button.text("hint"), on.array("items").single().text("hint"))
        assertTrue("webp" in previewExtensions && "png" in previewExtensions)
        assertFalse("pdf" in previewExtensions || "svg" in previewExtensions || "apk" in previewExtensions)
        val status = JSONObject("""{"t":"connection","machine":"","name":"Studio","state":"open","active":true}""")
        assertNull(checkNotNull(status.connection()).room)
        assertNull(status.put("room","../other").connection())
        assertNull(checkNotNull(status.put("room","garden").put("active",false).connection()).room)
        assertNull(status.put("active", "true").connection())
    }

    @Test fun draftReceiptsNeedAMatchingCurrentOfferAndAnActualBoolean() {
        val receipts = DraftReceipts()
        assertTrue(receipts.offer("first", "studio"))
        assertFalse(receipts.offer("first", "studio"))
        val response = JSONObject().put("t", "composed").put("id", "other").put("ok", true)
        assertNull(receipts.receive(response) { true })
        response.put("id", "first")
        assertNull(receipts.receive(response) { it == "work" })
        assertNull(receipts.receive(response.put("ok", "true")) { true })
        assertTrue(receipts.waiting("first"))
        assertEquals(false, receipts.receive(response.put("ok", false)) { true })
        assertFalse(receipts.stored("first", 0, 1))
        assertNull(receipts.receive(response.put("ok", true)) { true })
        assertTrue(receipts.offer("second", "studio"))
        assertFalse(receipts.stored("second", 0, 1))
        assertTrue(receipts.waiting("second"))
        assertEquals(true, receipts.receive(response.put("id", "second")) { true })
        assertFalse(receipts.offer("second", "studio"))
        assertNull(DraftReceipts().receive(response) { true })
    }

    @Test fun oldPagesMustPersistAnAdditionalOccurrenceOfTheReply() {
        val legacy = DraftReceipts()
        assertTrue(legacy.offer("one", "studio"))
        assertFalse(legacy.stored("unknown", 0, 1))
        assertFalse(legacy.stored("one", null, 1))
        assertFalse(legacy.stored("one", 1, null))
        assertFalse(legacy.stored("one", 1, 1))
        assertTrue(legacy.stored("one", 1, 2))
        assertFalse(legacy.stored("one", 1, 2))
    }

    @Test fun decodeEveryProtocolExample() {
        // seal.json is for the watch: it isn't a message.
        val examples = File("../protocol/fixtures").listFiles()!!.filter { it.extension == "json" && it.name != "seal.json" }
        assertTrue(examples.size >= 25)
        for (file in examples) {
            val message = requireNotNull(readMessage(file.readText())) { file.name }
            when (message.text("t")) {
                "chrome" -> {
                    val top = message.chrome()
                    assertTrue(top.title.isNotEmpty())
                    if (file.name == "future-chrome.json") assertEquals("New feature", top.trailing.single().label)
                }
                "list" -> {
                    val inbox = message.chats()
                    val first = inbox.sections.first().rows.first()
                    assertEquals("Garden planner", first.title)
                    assertEquals("pin.garden", first.start.single().act)
                    assertTrue(first.selected)
                    assertEquals(first.act, action(first.act).getString("act"))
                }
                "session" -> assertEquals(message.array("machines").isNotEmpty(), Session.restore(message) != null)
                "alert", "menu" -> assertTrue(message.prompt().actions.isNotEmpty())
                "open" -> assertTrue(HubAddress.external(message.getString("url")))
                "reply" -> assertTrue(message.has("value") xor message.has("error"))
                "act" -> assertTrue(message.text("act").isNotEmpty())
                "look" -> assertTrue(message.text("scheme") in setOf("light", "dark"))
                "ready" -> assertTrue(message.text("web").isNotEmpty())
                "composed" -> {
                    val receipts = DraftReceipts()
                    assertTrue(receipts.offer("draft-1", "studio"))
                    assertEquals(true, receipts.receive(message) { it == "studio" })
                    assertFalse(receipts.waiting("draft-1"))
                    assertNull(receipts.receive(message) { true })
                }
                "connection" -> assertEquals(Connection("", "Studio", true, "closed", "garden"), message.connection())
                "settings" -> {
                    val rows = message.array("items")
                    assertEquals(2, rows.size)
                    assertEquals(false, rows.first().opt("on"))
                    assertEquals("notifications", rows.last().text("about"))
                    assertFalse(rows.last().has("on"))
                }
                "future" -> assertFalse(message.has("act"))
                else -> Unit // Non-rendering messages are intentionally ignored in this shell.
            }
        }
        assertNull(readMessage("not json"))
        assertNull(readMessage("""{"unrelated":true}"""))
    }

    @Test fun originIncludesPortAndTopFrame() {
        val home = "https://hub.invalid"
        assertEquals(home, HubAddress.origin("https://HUB.INVALID:443/path?a=b#c"))
        assertTrue(HubAddress.linksToPaired(home, "$home/#/room/example", true, home))
        assertFalse(HubAddress.linksToPaired(home, "$home/", false, home))
        assertFalse(HubAddress.linksToPaired("https://other.invalid", home, true, home))
        assertFalse(HubAddress.linksToPaired(home, "$home:8443/", true, home))
        assertFalse(HubAddress.linksToPaired(home, "$home.attacker.invalid", true, home))
        assertFalse(HubAddress.linksToPaired(home, "about:blank", true, home))
        assertFalse(HubAddress.linksToPaired(home, "$home/api/rooms/one/uploads/item.html", true, home))
        assertFalse(HubAddress.linksToPaired(home, "$home/?preview=1", true, home))
        assertFalse(HubAddress.linksToPaired(home, "$home/%2e/", true, home))
    }

    @Test fun rejectsUnsafePairingAndLinks() {
        for (good in listOf("https://hub.invalid", "http://localhost", "http://127.0.0.1:8451", "http://[::1]", "http://hub.local", "http://100.64.0.1")) {
            assertEquals(good to "ABCD-EFGH", HubAddress.parse("$good/#pair=ABCD-EFGH", ""))
        }
        for (bad in listOf("http://outside.invalid", "http://100.128.1.2", "http://172.32.1.1", "http://9999", "http://010.3.3.3", "http://[2001:db8::1]", "file:///etc", "https://name@hub.invalid", "javascript://alert(1)", "https://hub.invalid/path")) {
            assertNull(bad, HubAddress.parse(bad, "ABCD-EFGH"))
        }
        assertFalse(HubAddress.external("intent://danger"))
        assertFalse(HubAddress.external("content://example/"))
        assertTrue(HubAddress.external("mailto:example@example.invalid"))
        assertTrue(HubAddress.external("tel:123"))
        assertTrue(reply("q", null).isNull("value"))
    }

    @Test fun aSessionCannotChangeTheTrustedOrigin() {
        val valid = Session.paired("https://hub.invalid", "test-only")
        assertFalse(valid.toString().contains("test-only"))
        assertNotNull(Session.restore(valid.json, valid.home))
        assertNull(Session.restore(valid.json, "https://other.invalid"))
        assertNull(Session.restore(JSONObject("""{"t":"session","machines":[]}""")))
    }
}
