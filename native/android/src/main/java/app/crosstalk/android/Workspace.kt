@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.crosstalk.android

import android.view.View
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.IntSize
import kotlin.math.roundToInt
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.focus.focusProperties
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val pasteItem = Item("", "Paste text or a picture", "paste")

@Composable
internal fun Workspace(browser: Browser, switch: (String) -> Unit, exit: () -> Unit) {
    val scope = LocalLifecycleOwner.current
    val density = LocalDensity.current
    val direction = LocalLayoutDirection.current
    val safe = WindowInsets.systemBars.union(WindowInsets.displayCutout)
    val status = safe.getTop(density)
    val bottom = (safe.getBottom(density) - WindowInsets.ime.getBottom(density)).coerceAtLeast(0)
    val inboxPosition = rememberLazyListState()
    var webSize by remember { mutableStateOf(IntSize.Zero) }
    var toolbarHeight by remember { mutableIntStateOf(0) }
    var tabHeight by remember { mutableIntStateOf(0) }
    var active by remember { mutableStateOf(true) }
    var gesture by remember { mutableFloatStateOf(0f) }
    DisposableEffect(scope, browser) {
        val listener = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                active = true
                browser.refreshSettings()
            }
            if (event == Lifecycle.Event.ON_PAUSE) active = false
        }
        scope.lifecycle.addObserver(listener)
        onDispose { scope.lifecycle.removeObserver(listener) }
    }
    val webOnly = browser.style?.text("mode") == "web"
    val bars = browser.chrome.takeUnless { webOnly }
    val list = browser.chats.takeUnless { webOnly }
    val layout by remember(browser) { WindowInfoTracker.getOrCreate(browser.context).windowLayoutInfo(browser.context) }
        .collectAsState(initial = null)
    val fold = layout?.displayFeatures?.filterIsInstance<FoldingFeature>()?.firstOrNull { it.isSeparating }
    val connect = rememberLanAccess { allowed ->
        browser.missingLan = !allowed
        browser.permitLoad = true
    }
    LaunchedEffect(browser) { if (!browser.demo) connect(browser.session?.home) }
    val worker = rememberCoroutineScope()
    DisposableEffect(browser) {
        val monitor = browser.context.getSystemService(ConnectivityManager::class.java)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                worker.launch {
                    if (browser.offline != null || browser.disconnected != null) browser.retry()
                }
            }
        }
        runCatching { monitor?.registerDefaultNetworkCallback(callback) }
        onDispose { runCatching { monitor?.unregisterNetworkCallback(callback) } }
    }
    var reconnecting by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(browser.disconnected) {
        val target = browser.disconnected
        reconnecting = null
        if (target != null) delay(Recovery.noticeWait)
        reconnecting = target
    }
    val issue = browser.offline
    LaunchedEffect(browser.loaded, browser.permitLoad) {
        if (!browser.loaded) { delay(Recovery.initialWait); browser.showTrouble() }
    }
    LaunchedEffect(active) {
        if (active && (browser.offline != null || browser.disconnected != null)) browser.retry()
    }
    LaunchedEffect(issue != null, reconnecting != null, active) {
        if ((issue == null && reconnecting == null) || !active) return@LaunchedEffect
        var interval = 4_000L
        while (true) {
            delay(interval)
            browser.retry(force = false)
            interval = Recovery.nextDelay(interval)
        }
    }
    val needsSettingsLayer = remember {
        android.webkit.WebView.getCurrentWebViewPackage()?.versionName?.substringBefore(".") == "133"
    }
    val colors = MaterialTheme.colorScheme
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val horizontal = fold?.orientation == FoldingFeature.Orientation.HORIZONTAL
        val tabletop = horizontal && maxHeight > with(density) { fold.bounds.bottom.toDp() } + 200.dp
        val vertical = fold?.orientation == FoldingFeature.Orientation.VERTICAL
        val split = (maxWidth >= 840.dp || vertical || tabletop) && list != null && issue == null
        val show = !split && bars?.modal != true && browser.showList && list != null && issue == null
        val backItem = bars?.backAction(list)
        val back: () -> Unit = {
            when {
                browser.demo && show -> exit()
                browser.demo -> browser.demoList = true
                (webOnly || !browser.ready) && browser.history -> browser.historyBack()
                backItem != null -> browser.select(backItem)
            }
        }
        PredictiveBackHandler(
            enabled = issue == null && (browser.demo || if (webOnly || !browser.ready) browser.history else !show && backItem != null),
        ) { progress ->
            // Commit only when the system completes the gesture. On cancellation the
            // flow throws and the original chat, draft and scroll position stay intact.
            try {
                progress.collect { gesture = it.progress }
                back()
            } finally { gesture = 0f }
        }
        val rootTabs = bars?.tabs.orEmpty().ifEmpty { list?.foot.orEmpty() }
        val blocked = bars?.modal == true
        val sheet = bars?.sheet == true
        val phoneTabs = !blocked && !split && (show || bars?.root == true) && rootTabs.isNotEmpty()
        val drawBar = bars != null && !show && issue == null
        fun dp(pixels: Int) = (pixels / density.density).roundToInt()
        val viewport = Viewport(
            dp(webSize.width), dp(if (drawBar) maxOf(if (tabletop) 0 else status, toolbarHeight) else if (tabletop) 0 else status),
            dp(if (phoneTabs) maxOf(bottom, tabHeight) else bottom),
            if (split && !tabletop && direction == LayoutDirection.Ltr) 0 else dp(safe.getLeft(density, direction)),
            if (split && !tabletop && direction == LayoutDirection.Rtl) 0 else dp(safe.getRight(density, direction)),
            height = dp(webSize.height),
        )
        LaunchedEffect(active, viewport) { browser.state(active, viewport) }
        val preview = gesture > 0 && !blocked && !split && !show && bars?.id == "room" && list != null

        @Composable fun listPanel(rail: Boolean) {
            Surface(Modifier.fillMaxSize()) {
                Column(Modifier.safeDrawingPadding()) {
                    Box(Modifier.weight(1f)) { Inbox(browser, requireNotNull(list), inboxPosition, rail, exit) }
                    if (!blocked && rootTabs.isNotEmpty()) Tabs(browser, rootTabs, WindowInsets(0))
                }
            }
        }

        val shade = Color.Black.copy(alpha = .30f)
        @Composable fun Scrim(modifier: Modifier, fade: Dp) {
            val label = backItem?.label ?: "Close"
            // The fade remains part of the accessible Close target. Only the
            // status area and bar above it need a layer of black.
            Box(modifier
                .semantics { contentDescription = label }
                .clickable(role = Role.Button, onClick = back)
                .padding(bottom = fade)
                .background(shade))
        }

        if (preview) listPanel(false)
        Box(Modifier.fillMaxSize()) {
            val width = if (vertical) with(density) {
                if (direction == LayoutDirection.Ltr) fold.bounds.left.toDp() else this@BoxWithConstraints.maxWidth - fold.bounds.right.toDp()
            } else 368.dp
            if (split) {
                val sidebar = if (tabletop) Modifier.height(with(density) { fold.bounds.top.toDp() }) else Modifier.width(width)
                Box(sidebar.focusProperties { canFocus = !blocked }) {
                    val modifier = if (blocked) Modifier.clearAndSetSemantics { disabled() } else Modifier
                    Box(modifier) { listPanel(true) }
                    if (blocked) Scrim(Modifier.matchParentSize(), 0.dp)
                }
            }
            val panel = when {
                !split -> Modifier
                tabletop -> Modifier.padding(top = with(density) { fold.bounds.bottom.toDp() })
                else -> Modifier.padding(start = width + with(density) { (fold?.bounds?.width() ?: 1).toDp() })
            }
            Box(Modifier.fillMaxSize().then(panel).graphicsLayer {
                if (preview) {
                    translationX = size.width * gesture * if (direction == LayoutDirection.Ltr) .38f else -.38f
                    scaleX = 1f - gesture * .055f
                    scaleY = scaleX
                    shape = RoundedCornerShape((gesture * 32).dp)
                    clip = true
                }
            }.background(colors.surface)) {
                // Live pages pad their scrollers using the measured chrome. Keep the
                // WebView attached so list updates and incoming navigation still run.
                val webPadding = when {
                    browser.demo -> Modifier.padding(top = viewport.top.dp, bottom = viewport.bottom.dp)
                    browser.style == null && bars == null -> Modifier.safeDrawingPadding()
                    else -> Modifier
                }
                if (browser.permitLoad && !browser.dead) key(browser.renderer) { AndroidView(
                    factory = { browser.makeView() },
                    update = {
                        val covered = show || issue != null
                        it.importantForAccessibility = if (covered) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                            else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
                        if (covered && it.hasFocus()) it.clearFocus()
                        // WebView 133 can report a complete Settings layout yet
                        // composite only the background. Restrict software drawing
                        // to this screen on the affected engine.
                        if (needsSettingsLayer) {
                            val layer = if (bars?.id == "settings") View.LAYER_TYPE_SOFTWARE else View.LAYER_TYPE_NONE
                            if (it.layerType != layer) it.setLayerType(layer, null)
                        }
                        it.alpha = if (covered) 0f else 1f
                    },
                    modifier = Modifier.fillMaxSize().then(webPadding).onSizeChanged { webSize = it },
                ) }
                if (drawBar) {
                    val surface = if (sheet) colors.surface else colors.surface.copy(alpha = .97f)
                    val fade = 7.dp
                    // WebView already dims the page behind the fade.
                    val edge = if (sheet) shade.compositeOver(surface) else surface
                    Box {
                        val behind = if (sheet) Modifier.focusProperties { canFocus = false }.clearAndSetSemantics {} else Modifier
                        Column(behind) {
                            Column(Modifier.fillMaxWidth().onSizeChanged { toolbarHeight = it.height }
                                .background(surface)
                                .windowInsetsPadding(safe.only(if (tabletop) WindowInsetsSides.Horizontal else WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                                ChatBar(browser, bars.behindSheet(browser.previousBar), back)
                            }
                            Spacer(Modifier.fillMaxWidth().height(fade)
                                .background(Brush.verticalGradient(listOf(edge, edge.copy(alpha = 0f)))))
                        }
                        if (sheet) Scrim(Modifier.matchParentSize(), fade)
                    }
                }
                if (show) {
                    Surface(Modifier.fillMaxSize()) {
                        Box(Modifier.windowInsetsPadding(safe.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                            .padding(bottom = viewport.bottom.dp)) {
                            Inbox(browser, list, inboxPosition, false, exit)
                        }
                    }
                }
                if (phoneTabs) {
                    Box(Modifier.align(Alignment.BottomCenter).onSizeChanged { tabHeight = it.height }) {
                        Tabs(browser, rootTabs, safe.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                    }
                }
            }
        }
        if (issue != null) Offline(browser, issue, switch, exit)
        else if (!browser.loaded) Surface(Modifier.fillMaxSize()) {
            Column(Modifier.safeDrawingPadding().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                Text("Connecting to " + browser.computerName() + "…", Modifier.padding(top = 16.dp))
            }
        } else if (reconnecting != null) {
            Surface(Modifier.align(Alignment.TopCenter).statusBarsPadding(), color = colors.secondaryContainer) {
                Text("Reconnecting to " + reconnecting + "…",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite }.padding(horizontal = 12.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
    browser.prompt?.let { prompt ->
        if (prompt.menu) Choices(prompt.actions, { browser.answer(null, null) }) { browser.answer(it, null) }
        else DialogPrompt(browser, prompt)
    } ?: browser.menu?.let { items ->
        Choices(items, { browser.menu = null }) { item ->
            browser.menu = null
            if (item === pasteItem) browser.context.transfers.paste() else browser.select(item)
        }
    }
}

private fun Browser.computerName(machine: Machine? = session?.byKey("")) =
    machine?.let { context.options.getString("name." + it.id, null) } ?: "your computer"

@Composable
private fun Offline(browser: Browser, message: String, switch: (String) -> Unit, exit: () -> Unit) {
    var previous by remember { mutableStateOf(emptyList<Destination>()) }
    var confirm by remember { mutableStateOf(false) }
    LaunchedEffect(browser) {
        previous = withContext(Dispatchers.IO) { ChatIndex(browser.context).load() }
    }
    val machine = browser.computerName()
    val request = rememberLanAccess { allowed ->
        browser.missingLan = !allowed
        if (allowed) browser.retry()
        else browser.context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", browser.context.packageName, null)))
    }
    Surface(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.safeDrawingPadding(), contentPadding = PaddingValues(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            item { Text(browser.offlineTitle ?: "Can’t reach $machine", Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.headlineMedium) }
            item { Text(message) }
            if (browser.missingLan && browser.context.lanPermissionMissing()) item {
                Button(onClick = { request(browser.session?.home) }) { Text("Allow nearby devices") }
            }
            item { Button(onClick = { browser.retry() }) { Text("Try again") } }
            items(browser.session?.machines.orEmpty().filter { it.key.isNotBlank() }) { target ->
                TextButton(onClick = { switch(target.origin) }) {
                    Text("Open " + browser.computerName(target) + " (" + target.origin.substringAfter("://") + ")")
                }
            }
            item { TextButton(onClick = { browser.preferences = true }) { Text("Settings") } }
            item { TextButton(onClick = { browser.repair = true }) { Text("Pair again") } }
            item { TextButton(onClick = { confirm = true }) { Text("Forget this computer") } }
            items(previous.filter { browser.session?.byId(it.machine) != null }) {
                Text(it.title, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth().semantics { disabled() }.padding(vertical = 8.dp))
            }
        }
    }
    if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text("Forget this computer?") },
        text = { Text(if (browser.isolated) "You’ll need a new pairing code to come back."
            else "This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.") },
        confirmButton = { TextButton(onClick = exit) { Text("Forget") } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } })
}

@Composable
private fun DialogPrompt(browser: Browser, prompt: Prompt) {
    var field by remember(prompt.id) { mutableStateOf(prompt.initial) }
    val preferred = prompt.actions.firstOrNull { it.main || it.danger } ?: prompt.actions.last()
    @Composable fun choice(item: Item) {
        TextButton(onClick = { browser.answer(item, field.takeIf { prompt.field != null }) }) {
            Text(item.label, color = if (item.danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        }
    }
    AlertDialog(
        onDismissRequest = { browser.answer(null, null) },
        title = { Text(prompt.title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (prompt.body.isNotEmpty()) Text(prompt.body)
                if (prompt.field != null) OutlinedTextField(field, { field = it }, label = { Text(prompt.field) },
                    singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { if (!preferred.danger) browser.answer(preferred, field) }))
            }
        },
        confirmButton = { choice(preferred) },
        dismissButton = { Row { prompt.actions.filter { it != preferred }.forEach { choice(it) } } },
    )
}

@Composable
private fun Choices(actions: List<Item>, dismiss: () -> Unit, pick: (Item) -> Unit) {
    var path by remember(actions) { mutableStateOf(listOf<Item>()) }
    val options = path.lastOrNull()?.items ?: actions
    ModalBottomSheet(onDismissRequest = dismiss) {
        LazyColumn(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
            path.lastOrNull()?.let { parent ->
                item {
                    ListItem(
                        headlineContent = { Text(parent.label, fontWeight = FontWeight.SemiBold) },
                        leadingContent = { Symbol("back") },
                        modifier = Modifier.clickable { path = path.dropLast(1) },
                    )
                }
            }
            items(options) { item ->
                val tint = when {
                    item.disabled -> MaterialTheme.colorScheme.onSurface.copy(alpha = .4f)
                    item.danger -> MaterialTheme.colorScheme.error
                    else -> MaterialTheme.colorScheme.onSurface
                }
                ListItem(
                    headlineContent = { Text(item.label, color = tint) },
                    leadingContent = if (item.icon.isEmpty() && item.path.isEmpty()) null else ({ Symbol(item.icon, item.path, tint) }),
                    supportingContent = if (item.hint.isBlank()) null else ({ Text(item.hint) }),
                    trailingContent = {
                        when {
                            item.items.isNotEmpty() -> Symbol("right")
                            item.selected -> Symbol("check")
                            item.count > 0 -> Badge { Text(item.count.toString()) }
                        }
                    },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable(enabled = !item.disabled) {
                        if (item.items.isNotEmpty()) path = path + item else pick(item)
                    },
                )
            }
        }
    }
}

@Composable
private fun NativeAction(item: Item, onClick: () -> Unit) {
    if (item.main && item.path.isBlank()) {
        Button(onClick = onClick, enabled = !item.disabled) { Text(item.label, maxLines = 1) }
    } else if (item.icon == "action" && item.path.isBlank()) {
        TextButton(onClick = onClick, enabled = !item.disabled) { Text(item.label, maxLines = 1) }
    } else {
        IconButton(
            onClick = onClick, enabled = !item.disabled,
            modifier = Modifier.semantics { contentDescription = item.label },
        ) {
            BadgedBox(badge = { if (item.count > 0) Badge { Text(item.count.toString()) } }) {
                Symbol(item.icon, item.path, if (item.danger) MaterialTheme.colorScheme.error else LocalContentColor.current)
            }
        }
    }
}

@Composable
private fun ChatBar(browser: Browser, bar: Chrome, back: () -> Unit) {
    val nav = bar.back ?: bar.backAction(browser.chats)?.takeUnless { bar.root }
    val leading = bar.leading.take(if (nav == null) 1 else 0)
    val trailing = bar.trailing.take(2)
    val actions = bar.leading.drop(leading.size) + bar.trailing.drop(trailing.size) + bar.more
    val commands = if (bar.modal || bar.id != "room") emptyList() else bar.commands.filter { it.key.isNotBlank() }.map {
        it.copy(hint = it.key.replace("mod+", "Ctrl+").replace("shift+", "Shift+"))
    }
    val overflow = (commands.filter { it.key in setOf("mod+f", "mod+r") } + actions +
        listOfNotNull(pasteItem.takeIf { !browser.demo && bar.id == "room" && !bar.modal }) +
        listOfNotNull(if (commands.isEmpty()) null else Item("", "All commands", items = commands))).distinctBy { it.act to it.label }
    TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent),
        navigationIcon = {
            if (nav != null) NativeAction(nav.copy(icon = nav.icon.ifBlank { "back" })) { back() }
            for (item in leading) NativeAction(item) { browser.select(item) }
        },
        title = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!bar.modal && bar.mark != null) Avatar(bar.mark, 36)
                Column(if (bar.titleAct == null) Modifier else Modifier.clickable { browser.send(action(bar.titleAct)) }) {
                    Text(bar.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (bar.subtitle.isNotBlank()) {
                        Text(bar.subtitle, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        },
        actions = {
            for (item in trailing) NativeAction(item) { browser.select(item) }
            if (overflow.isNotEmpty()) NativeAction(Item("", "More options", "more")) { browser.menu = overflow }
        },
        windowInsets = WindowInsets(0),
    )
    if (bar.search != null && bar.search.act != browser.chats?.search?.act) SearchField(bar.search) { browser.send(action(bar.search.act, it)) }
    if (bar.segments.isNotEmpty()) {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            bar.segments.forEach { segment ->
                FilterChip(selected = segment.selected, onClick = { browser.select(segment) }, label = { Text(segment.label) }, enabled = !segment.disabled)
            }
        }
    }
}

@Composable
private fun Tabs(browser: Browser, items: List<Item>, insets: WindowInsets) {
    NavigationBar(windowInsets = insets, containerColor = MaterialTheme.colorScheme.surfaceContainer) {
        val compact = LocalDensity.current.fontScale > 1.4f
        items.forEach { tab ->
            NavigationBarItem(
                selected = tab.selected, onClick = { browser.select(tab) }, enabled = !tab.disabled,
                modifier = if (compact) Modifier.semantics { contentDescription = tab.label } else Modifier,
                icon = { Symbol(tab.icon, tab.path) },
                label = if (compact) null else { { Text(tab.label, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis) } },
            )
        }
    }
}

@Composable
private fun SearchField(field: Search, browser: Browser? = null, send: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    var text by remember(field.act) { mutableStateOf(field.value) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(browser?.searchRequest) {
        if (browser?.searchRequest == true) {
            focus.requestFocus()
            browser.searchRequest = false
        }
    }
    var focused by remember(field.act) { mutableStateOf(false) }
    LaunchedEffect(field.value, focused) { text = field.display(text, focused) }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(CircleShape).background(colors.surfaceContainerHigh).padding(start = 18.dp, end = 8.dp).heightIn(min = 52.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Symbol("search", tint = colors.onSurfaceVariant)
        BasicTextField(
            value = text, onValueChange = { text = it; send(it) }, singleLine = true,
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
            cursorBrush = SolidColor(colors.primary),
            modifier = Modifier.weight(1f).focusRequester(focus).onFocusChanged { focused = it.isFocused }.semantics { contentDescription = field.label }.padding(vertical = 12.dp),
            decorationBox = { fieldInput ->
                if (text.isEmpty()) Text(field.label, color = colors.onSurfaceVariant)
                fieldInput()
            },
        )
        if (text.isNotEmpty()) NativeAction(Item("", "Clear search", "close")) { text = ""; send("") }
    }
}

@Composable
private fun Inbox(browser: Browser, list: Chats, position: LazyListState, expanded: Boolean, exit: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val focus = LocalFocusManager.current
    val machine = list.machines.firstOrNull { it.selected } ?: list.machines.firstOrNull()
    var query by remember { mutableStateOf("") }
    var folded by remember { mutableStateOf(setOf<String>()) }
    val rows = list.sections.map { section ->
        if (!browser.demo) section else section.copy(
            rows = section.rows.filter { query.isBlank() || it.title.contains(query, true) || it.line.contains(query, true) },
            folded = section.id in folded,
        )
    }
    fun activate(item: Item) {
        if (browser.demo) return
        browser.select(item)
    }
    // At accessibility sizes the extended button can cover a chat title.
    // Keep its action in the header, leaving the full list available to scroll.
    val compact = LocalDensity.current.fontScale > 1.4f
    val first = list.new.firstOrNull()
    val createLabel = list.new.singleOrNull()?.label ?: "New chat"
    fun createChat() {
        if (list.new.size > 1) browser.menu = list.new else first?.let(::activate)
    }
    Scaffold(
        contentWindowInsets = WindowInsets(0),
        floatingActionButton = {
            if (first != null && !compact) ExtendedFloatingActionButton(
                text = { Text(createLabel) },
                icon = { Symbol(first.icon.ifBlank { "plus" }, first.path) },
                onClick = ::createChat,
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 8.dp, top = 12.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Chats", modifier = Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Medium)
                if (machine != null) {
                    TextButton(
                        onClick = { browser.menu = list.machines },
                        enabled = list.machines.size > 1,
                        colors = ButtonDefaults.textButtonColors(disabledContentColor = colors.onSurfaceVariant),
                    ) {
                        Symbol("computer", size = 18)
                        Spacer(Modifier.width(6.dp))
                        Text(machine.label, modifier = Modifier.widthIn(max = 110.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (compact && first != null) {
                    FilledIconButton(
                        onClick = ::createChat,
                        modifier = Modifier.semantics { contentDescription = createLabel },
                    ) { Symbol(first.icon.ifBlank { "plus" }, first.path) }
                }
                if (browser.demo) NativeAction(Item("", "Exit sample chats", "close"), exit)
            }
            SearchField(list.search, browser) {
                if (browser.demo) query = it else browser.send(action(list.search.act, it))
            }
            RefreshChats(browser, list.rev) {
                LazyColumn(
                    Modifier.fillMaxSize(), state = position,
                    contentPadding = PaddingValues(start = 12.dp, top = 4.dp, end = 12.dp,
                        bottom = if (compact || first == null) 12.dp else 106.dp),
                ) {
                    for (section in rows) {
                        if (section.rows.isEmpty() && !section.folded) continue
                        item(key = "section:" + section.id) {
                            Row(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp))
                                    .semantics(mergeDescendants = true) { heading() }
                                    .then(if (section.act.isBlank()) Modifier else Modifier.clickable(
                                        role = Role.Button, onClickLabel = if (section.folded) "Expand" else "Collapse",
                                    ) {
                                        if (browser.demo) folded = if (section.folded) folded - section.id else folded + section.id
                                        else browser.send(action(section.act))
                                    }).padding(start = 14.dp, end = 10.dp).heightIn(min = 48.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                // Needs you is the one in colour: the same orange its chats' words have.
                                val needs = section.id == "needs"
                                val ink = if (needs) colors.tertiary else colors.onSurfaceVariant
                                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    if (section.id == "pinned") Symbol("pin", tint = ink, size = 16)
                                    Text(section.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = ink)
                                    Text(section.count.toString(), style = MaterialTheme.typography.titleSmall,
                                        color = if (needs) ink else ink.copy(alpha = .8f))
                                }
                                if (section.act.isNotBlank()) Symbol(if (section.folded) "right" else "down", tint = colors.onSurfaceVariant, size = 20)
                            }
                        }
                        if (!section.folded) items(section.rows.size, key = { "chat:" + section.rows[it].id }) { index ->
                            val chat = section.rows[index]
                            ChatRow(chat, expanded, index == 0, index == section.rows.lastIndex,
                                open = {
                                    focus.clearFocus()
                                    if (browser.demo) browser.demoList = false else browser.send(action(chat.act))
                                },
                                menu = { browser.menu = chat.menu.ifEmpty { chat.start + chat.end }.takeIf { it.isNotEmpty() } },
                                swipe = { browser.menu = it },
                            )
                        }
                    }
                    if (rows.none { it.rows.isNotEmpty() || it.folded }) {
                        item { Text(list.empty, Modifier.padding(20.dp), style = MaterialTheme.typography.bodyLarge) }
                    }
                }
            }
        }
    }
}

@Composable
private fun RefreshChats(browser: Browser, revision: Long, content: @Composable () -> Unit) {
    if (!browser.ready || browser.demo) {
        content()
        return
    }
    var requested by remember { mutableStateOf<Long?>(null) }
    LaunchedEffect(requested, revision) {
        if (requested == null) return@LaunchedEffect
        // An unchanged list produces no new revision.
        if (requested == revision) delay(2_000)
        requested = null
    }
    PullToRefreshBox(isRefreshing = requested != null, onRefresh = {
        if (requested == null && browser.chrome?.modal != true && browser.menu == null && browser.prompt == null) {
            requested = revision
            browser.send(action("chats.refresh"))
        }
    }) { content() }
}

/** A chat: its agent's picture, its name (bold with a reply no one has read) and its state in words, in the state's colour. */
@Composable
private fun ChatRow(chat: Chat, expanded: Boolean, first: Boolean, last: Boolean, open: () -> Unit, menu: () -> Unit, swipe: (List<Item>) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val selected = chat.selected && expanded
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val actions = if (chat.start.isEmpty() && chat.end.isEmpty()) Modifier else
        Modifier.pointerInput(chat.id, chat.start, chat.end, rtl) {
            var distance = 0f
            detectHorizontalDragGestures(onDragStart = { distance = 0f }, onDragEnd = {
                val side = if ((distance > 0) != rtl) chat.start else chat.end
                if (kotlin.math.abs(distance) >= 48.dp.toPx() && side.isNotEmpty()) swipe(side)
            }) { change, delta -> change.consume(); distance += delta }
        }
    val detail = chat.line.ifBlank { chat.statusText.ifBlank { chat.time } }
    val lines = if (LocalDensity.current.fontScale > 1.4f) 2 else 1
    val top = if (first) 22.dp else 5.dp
    val bottom = if (last) 22.dp else 5.dp
    val shape = RoundedCornerShape(top, top, bottom, bottom)
    val tint = color(chat.marks.firstOrNull()?.color.orEmpty(), colors.primary)
    // The open chat, tinted in its agent's colour: the list stays beside it.
    val ground = if (!selected) SolidColor(colors.surfaceContainerLow) else Brush.horizontalGradient(
        listOf(lerp(colors.surfaceContainerLow, tint, .30f), lerp(colors.surfaceContainerLow, tint, .12f)).let { if (rtl) it.reversed() else it })
    Row(
        Modifier.fillMaxWidth().padding(bottom = 2.dp).clip(shape).background(ground)
            .then(actions).combinedClickable(role = Role.Button, onClick = open, onLongClick = menu, onLongClickLabel = "Chat actions")
            .semantics(mergeDescendants = true) {
                val words = listOfNotNull("Unread".takeIf { chat.unread }, chat.statusText.takeIf { it.isNotBlank() && !detail.contains(it) })
                if (words.isNotEmpty()) stateDescription = words.joinToString()
                this.selected = selected
            }
            .heightIn(min = 68.dp).padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Avatars(chat.marks, 42)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(chat.title, style = MaterialTheme.typography.titleMedium, fontWeight = if (chat.unread) FontWeight.Bold else FontWeight.Medium,
                maxLines = lines, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                StateMark(chat.status)
                Text(detail, style = MaterialTheme.typography.bodyMedium, color = colors.stateColor(chat.status),
                    maxLines = lines, overflow = TextOverflow.Ellipsis)
            }
        }
        if (chat.unread) Box(Modifier.size(10.dp).background(colors.primary, CircleShape))
    }
}

/** The state's colour beside its words: a dot, or a ring for an agent that's working (it turns) or waits for a limit. */
@Composable
private fun StateMark(state: String) {
    val colors = MaterialTheme.colorScheme
    when (state) {
        "working" -> CircularProgressIndicator(Modifier.size(11.dp).clearAndSetSemantics {}, strokeWidth = 2.dp, color = colors.primary)
        "queued" -> Box(Modifier.size(10.dp).border(2.dp, colors.onSurfaceVariant, CircleShape))
        "waiting", "error" -> Box(Modifier.size(8.dp).background(colors.stateColor(state), CircleShape))
    }
}

/** A chat's picture. A group chat shows its first two agents, one over the other. */
@Composable
private fun Avatars(marks: List<Mark>, size: Int) {
    if (marks.size < 2) return Avatar(marks.firstOrNull(), size)
    val each = (size * .7f).roundToInt()
    Box(Modifier.size(size.dp)) {
        Box(Modifier.align(Alignment.TopEnd)) { Avatar(marks[1], each) }
        // A thin gap in the row's colour keeps the two apart.
        Box(Modifier.align(Alignment.BottomStart).offset((-2).dp, 2.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerLow, RoundedCornerShape((each * .3f + 2).dp)).padding(2.dp)) { Avatar(marks[0], each) }
    }
}

/** An agent's picture as the web app has it: its mark in its own colour, on a tile with a trace of that colour. */
@Composable
private fun Avatar(mark: Mark?, size: Int) {
    val colors = MaterialTheme.colorScheme
    val tint = color(mark?.color.orEmpty(), colors.primary)
    val ground = colors.surfaceContainerLow
    val shape = RoundedCornerShape((size * .3f).dp)
    Box(
        Modifier.size(size.dp).background(color(mark?.tile?.fill.orEmpty(), lerp(ground, tint, .12f)), shape)
            .border(maxOf(1f, size / 22f).dp, color(mark?.tile?.edge.orEmpty(), lerp(ground, tint, .56f)), shape)
            .semantics { contentDescription = mark?.label.orEmpty() },
        contentAlignment = Alignment.Center,
    ) {
        AgentGlyph(mark, (size * if (mark?.name == "builtin") .74 else .56).roundToInt(), color(mark?.tile?.ink.orEmpty(), tint))
    }
}
