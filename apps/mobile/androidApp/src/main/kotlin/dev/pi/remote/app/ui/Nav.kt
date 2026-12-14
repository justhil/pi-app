package dev.pi.remote.app.ui

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.unit.dp
import androidx.navigation.compose.currentBackStackEntryAsState
import dev.pi.remote.app.ui.inbox.WorkspaceHome
import dev.pi.remote.app.ui.inbox.rememberInboxPosition
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.runtime.CompositionLocalProvider
import dev.pi.remote.app.data.LocalAttachmentImages
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.ui.canvas.CanvasScreen
import dev.pi.remote.canvas.CanvasQuote
import dev.pi.remote.app.ui.canvas.LocalStylusBridge
import dev.pi.remote.app.ui.canvas.StylusSettingsScreen
import dev.pi.remote.app.ui.hosts.HostsScreen
import dev.pi.remote.app.ui.inbox.InboxScreen
import dev.pi.remote.app.ui.inbox.InboxLens
import dev.pi.remote.app.ui.session.SessionScreen

data class OpenTarget(val hostId: String?, val sessionKey: String?, val canvas: Boolean = false)

@Composable
fun PiRemoteNav(repo: RemoteRepository, incomingLink: String?, onLinkConsumed: () -> Unit, incomingTarget: OpenTarget? = null, onTargetConsumed: () -> Unit = {}) {
    val nav = rememberNavController()
    val active by repo.active.collectAsState()
    val start = remember { if (active == null) "hosts" else "inbox" }
    val still = reducedMotion()
    val entry by nav.currentBackStackEntryAsState()
    val paneState = rememberSaveableStateHolder()
    val position = rememberInboxPosition(active?.hostId)
    val selected = entry?.takeIf { it.destination.route == "session/{key}" }?.arguments?.getString("key")
    fun openSession(key: String) {
        if (selected == key) return
        nav.navigate("session/${Uri.encode(key)}") { popUpTo("inbox") { inclusive = false } }
    }
    fun openCanvas(key: String) {
        nav.navigate("canvas/${Uri.encode(key)}") { launchSingleTop = true }
    }
    fun conversation(key: String) {
        val previous = nav.previousBackStackEntry
        if (previous?.destination?.route == "session/{key}" && previous.arguments?.getString("key") == key) nav.popBackStack()
        else openSession(key)
    }
    @Composable
    fun Inbox(current: String?) {
        InboxScreen(
            repo = repo, currentSession = current, position = position,
            onOpen = ::openSession, onOpenCanvas = ::openCanvas,
            onHosts = { nav.navigate("hosts") },
            onOpenStylusSettings = { nav.navigate("stylus-settings") },
        )
    }
    fun resetTo(route: String) {
        nav.navigate(route) {
            popUpTo(nav.graph.id) { inclusive = false }
            launchSingleTop = true
        }
    }

    LaunchedEffect(active?.hostId) {
        dev.pi.remote.app.ui.rich.MarkdownCache.useHost(active?.hostId)
        // A removed computer must not leave an old timeline reachable through Back.
        if (active == null && nav.previousBackStackEntry != null) resetTo("hosts")
    }

    LaunchedEffect(incomingTarget, active?.hostId) {
        val target = incomingTarget ?: return@LaunchedEffect
        val host = target.hostId
        if (host != null && active?.hostId != host) {
            if (repo.hosts.value.any { it.hostId == host }) {
                resetTo("inbox")
                repo.select(host)
                // Resume with the selected computer's own filters and scroll position.
                if (repo.active.value?.hostId == host) return@LaunchedEffect
            }
            resetTo("hosts")
        } else if (active == null) {
            resetTo("hosts")
        } else {
            // A launcher tap must not land behind a previously opened settings sheet.
            position.dismissSheets.value = true
            val key = target.sessionKey
            if (!key.isNullOrBlank()) {
                if (nav.currentDestination?.route == "hosts") resetTo("inbox")
                if (selected != key) {
                    nav.navigate("session/${Uri.encode(key)}") {
                        popUpTo("inbox") { inclusive = false }
                        launchSingleTop = true
                    }
                }
            } else {
                position.project.value = null
                position.lens.value = if (target.canvas) InboxLens.CANVAS else InboxLens.ALL
                position.query.value = ""
                position.searching.value = false
                if (nav.currentDestination?.route != "inbox") resetTo("inbox")
                position.list.requestScrollToItem(0)
            }
        }
        onTargetConsumed()
    }
    LaunchedEffect(incomingLink) {
        if (incomingLink != null && nav.currentDestination?.route != "hosts") nav.navigate("hosts")
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(Pi.c.bg)) {
        val wide = maxWidth >= 840.dp && maxHeight >= 480.dp
        val side = (maxWidth * .34f).coerceIn(336.dp, 410.dp)
        val showInbox = wide && (entry?.destination?.route == "inbox" || selected != null)
        // Canvas editors live in their own windows. Resizing the stage behind a keyboard
        // refits the document on each IME frame and evicts visible PDF pages.
        val insets = when (entry?.destination?.route) {
            "canvas/{key}", "reference/{key}/{header}" -> WindowInsets.systemBars.union(WindowInsets.displayCutout)
            else -> WindowInsets.safeDrawing
        }
        Row(Modifier.fillMaxSize().windowInsetsPadding(insets)) {
            if (showInbox) {
                Box(Modifier.fillMaxHeight().width(side)) {
                    paneState.SaveableStateProvider(active?.hostId.orEmpty()) { Inbox(selected) }
                }
                Box(Modifier.fillMaxHeight().width(1.dp).background(Pi.c.line))
            }
            // Navigation's default is a 700ms crossfade, which reads as lag; use a short native-feeling slide.
            NavHost(
                nav, startDestination = start, modifier = Modifier.weight(1f).fillMaxHeight(),
                enterTransition = { if (still) androidx.compose.animation.EnterTransition.None else slideInHorizontally(tween(220)) { it / 5 } + fadeIn(tween(160)) },
                exitTransition = { if (still) androidx.compose.animation.ExitTransition.None else fadeOut(tween(120)) },
                popEnterTransition = { if (still) androidx.compose.animation.EnterTransition.None else fadeIn(tween(160)) },
                popExitTransition = { if (still) androidx.compose.animation.ExitTransition.None else slideOutHorizontally(tween(200)) { it / 5 } + fadeOut(tween(140)) },
            ) {
                composable("hosts") {
                    HostsScreen(
                        repo = repo,
                        incomingLink = incomingLink,
                        onLinkConsumed = onLinkConsumed,
                        onOpenHost = { resetTo("inbox") },
                        onBack = { if (!nav.popBackStack()) resetTo("inbox") },
                    )
                }
                composable("inbox") {
                    if (wide) WorkspaceHome(repo, ::openSession, ::openCanvas)
                    else Inbox(null)
                }
                // Navigation has decoded the path argument once. A literal "%2F" is part of the key.
                composable("session/{key}") { entry ->
                    val key = entry.arguments?.getString("key").orEmpty()
                    val images = remember(entry) { repo.active.value?.hostId?.let { repo.attachmentStore?.forHost(it) } }
                    CompositionLocalProvider(LocalAttachmentImages provides images) {
                        SessionScreen(
                            repo = repo,
                            sessionKey = key,
                            onBack = { nav.popBackStack() },
                            onOpenSession = ::conversation,
                            onPushSession = { child -> nav.navigate("session/${Uri.encode(child)}") },
                            onOpenCanvas = { openCanvas(key) },
                            onCanvasReference = { quote ->
                                nav.navigate("reference/${Uri.encode(key)}/${Uri.encode(quote.header)}")
                            },
                        )
                    }
                }
                composable("reference/{key}/{header}") { entry ->
                    val key = entry.arguments?.getString("key").orEmpty()
                    val quote = CanvasQuote.parse(entry.arguments?.getString("header").orEmpty())
                    if (quote == null) {
                        LaunchedEffect(entry) { nav.popBackStack() }
                    } else CanvasScreen(
                        repo, key, initialBoardId = quote.board, initialQuote = quote,
                        onBack = { nav.popBackStack() }, onConversation = { conversation(key) },
                        onAvailable = {
                            nav.navigate("canvas/${Uri.encode(key)}") {
                                popUpTo(entry.destination.id) { inclusive = true }
                            }
                        },
                        onOpenStylusSettings = { nav.navigate("stylus-settings") },
                    )
                }
                composable("canvas/{key}") { entry ->
                    val key = entry.arguments?.getString("key").orEmpty()
                    CanvasScreen(
                        repo = repo,
                        sessionKey = key,
                        onBack = { nav.popBackStack() }, onConversation = { conversation(key) },
                        onOpenStylusSettings = { nav.navigate("stylus-settings") },
                    )
                }
                composable("stylus-settings") {
                    val bridge = LocalStylusBridge.current
                    if (bridge != null) {
                        StylusSettingsScreen(
                            bridge = bridge,
                            onBack = { nav.popBackStack() },
                        )
                    }
                }
            }
        }
    }
}
