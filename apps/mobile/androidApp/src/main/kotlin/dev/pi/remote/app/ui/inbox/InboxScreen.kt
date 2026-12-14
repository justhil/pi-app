package dev.pi.remote.app.ui.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.InboxState
import dev.pi.remote.app.data.LocalUiPrefs
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.UiPrefs
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IncomingShare
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.ConfirmActionContent
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.SwitchOption
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SectionLabel
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.session.UsageSheet
import dev.pi.remote.net.HostConnection
import dev.pi.remote.protocol.HostBrowseResult
import dev.pi.remote.protocol.SessionSummary
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

private fun formatBytes(bytes: Long): String = when {
    bytes < 1024L -> "${bytes.coerceAtLeast(0)} B"
    bytes < 1024L * 1024L -> "%.0f KB".format(bytes / 1024.0)
    else -> "%.1f MB".format(bytes / (1024.0 * 1024.0))
}

internal data class InboxSignals(
    val unread: Set<String>,
    val drafts: Map<String, String>,
    val pending: Set<String>,
    val held: Set<String>,
    val failed: Set<String>,
    val canvasPending: Set<String>,
)

@Composable
internal fun inboxSignals(repo: RemoteRepository): InboxSignals {
    val unread by repo.unread.collectAsState()
    val textDrafts by repo.drafts.collectAsState()
    val files by repo.attachments.files.collectAsState()
    val fileDrafts = files.mapValues { (_, items) -> stringResource(R.string.chat_chip_files, items.size) }
    val drafts = remember(textDrafts, fileDrafts) { fileDrafts + textDrafts.filterValues { it.isNotBlank() } }
    val queued by repo.outbox.collectAsState()
    val canvas by repo.canvasOutbox.collectAsState()
    val sending by repo.pendingSends.collectAsState()
    val pending = remember(queued, canvas, sending) {
        (queued.map { it.sessionKey } + canvas.map { it.sessionKey } + sending.keys).toSet()
    }
    val held = remember(canvas) { canvas.filter { it.needsRecovery }.mapTo(hashSetOf()) { it.sessionKey } }
    val messageIssues = remember(queued) { queued.filter { it.issue != null }.mapTo(hashSetOf()) { it.sessionKey } }
    val canvasPending = remember(canvas) { canvas.mapTo(mutableSetOf()) { it.sessionKey } }
    return InboxSignals(unread, drafts, pending, held, messageIssues, canvasPending)
}

@Composable
internal fun InboxScreen(
    repo: RemoteRepository,
    onOpen: (String) -> Unit,
    onHosts: () -> Unit,
    onOpenStylusSettings: () -> Unit = {},
    currentSession: String? = null,
    position: InboxPosition = rememberInboxPosition(),
    onOpenCanvas: ((String) -> Unit)? = null,
) {
    val inbox by repo.inbox.collectAsState()
    val (unread, drafts, pending, held, messageIssues, canvasPending) = inboxSignals(repo)
    val active by repo.active.collectAsState()
    val hostId = active?.hostId
    val hostMeta by repo.hostMeta.collectAsState()
    val connection by repo.connection.collectAsState()
    val prefs = LocalUiPrefs.current
    val grouping by (prefs?.grouping ?: remember { MutableStateFlow("status") }).collectAsState()
    val collapsedPrefs by (prefs?.collapsedProjects ?: remember { MutableStateFlow(emptySet()) }).collectAsState()
    val scope = rememberCoroutineScope()
    var picking by rememberSaveable { mutableStateOf(false) }
    var browsingHost by rememberSaveable { mutableStateOf(false) }
    var menu by rememberSaveable { mutableStateOf(false) }
    var usageSheet by rememberSaveable { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var managing by rememberSaveable { mutableStateOf<String?>(null) }
    var actionNotice by rememberSaveable { mutableStateOf<Int?>(null) }
    if (position.dismissSheets.value) {
        LaunchedEffect(position) {
            picking = false
            browsingHost = false
            menu = false
            usageSheet = false
            managing = null
            position.dismissSheets.value = false
        }
    }
    val actions = viewModel<SessionActions>(key = "inbox:$hostId")
    val pendingProject = actions.creating
    val canCreate = repo.canWrite && connection is HostConnection.State.Ready
    LaunchedEffect(actions.result) {
        val outcome = actions.result ?: return@LaunchedEffect
        actions.consume()
        if (repo.active.value?.hostId != outcome.host) return@LaunchedEffect
        if (outcome.project == null) managing = null
        else {
            picking = false
            browsingHost = false
        }
        actionNotice = outcome.error
        outcome.open?.let {
            prefs?.lastProject = outcome.project
            if (position.lens.value == InboxLens.CANVAS && onOpenCanvas != null) onOpenCanvas(it) else onOpen(it)
        }
    }

    fun create(projectId: String) {
        if (!canCreate || actions.busy) return
        actionNotice = null
        actions.create(repo, projectId)
    }

    Column {
        if (currentSession == null) IncomingShare(repo)
        actionNotice?.let { Banner(stringResource(it), stringResource(R.string.close)) { actionNotice = null } }
        InboxContent(
            hostName = active?.hostName.orEmpty(),
            connection = connection,
            inbox = inbox,
            canCreate = canCreate && !actions.busy, creating = pendingProject != null,
            drafts = drafts, pending = pending, held = held, failedMessages = messageIssues,
            currentSession = currentSession, readOnly = !repo.canWrite,
            onOpenCanvas = onOpenCanvas,
            position = position,
            canvasPending = canvasPending,
            loadReadings = { keys -> if (hostId == null) emptyMap() else repo.recentReadings(hostId, keys) },
            onOpen = onOpen,
            onHosts = onHosts,
            onRetry = repo::retry,
            onNew = { picking = true },
            grouping = grouping,
            unread = unread,
            collapsedIds = collapsedPrefs,
            onToggleCollapse = { id, next -> prefs?.setProjectCollapsed(id, next) },
            onLongPressSession = { if (!actions.busy) managing = it.sessionKey },
            onNewIn = { create(it) },
            onMenu = { menu = true },
            refreshing = refreshing,
            onRefresh = {
                if (!refreshing) scope.launch {
                    refreshing = true
                    val started = System.currentTimeMillis()
                    if (connection !is HostConnection.State.Ready) repo.retry()
                    else repo.refreshInbox()
                    // Let the ring turn at least once, so a fast reply does not read as a flicker.
                    delay((600 - (System.currentTimeMillis() - started)).coerceAtLeast(0))
                    refreshing = false
                }
            },
            modifier = Modifier.weight(1f),
        )
    }

    if (picking) {
        NewSessionSheet(
            inbox = inbox,
            lastProject = prefs?.lastProject,
            pendingProject = pendingProject,
            canBrowseHost = inbox.allowAllProjects && canCreate,
            onCreate = ::create,
            onBrowseHost = {
                picking = false
                browsingHost = true
            },
            canCreate = canCreate,
            onDismiss = { picking = false },
        )
    }

    if (browsingHost) {
        HostFolderBrowserSheet(
            pendingProject = pendingProject,
            load = { path -> repo.browseHostDir(path) },
            onCreateIn = ::create,
            canCreate = canCreate,
            onDismiss = { browsingHost = false },
        )
    }

    managing?.let { key ->
        val target = inbox.sessions.firstOrNull { it.sessionKey == key }
        if (target == null) {
            LaunchedEffect(key) {
                managing = null
                if (actions.editing != key && actions.result == null) actionNotice = R.string.inbox_unavailable
            }
        } else {
            val isUnread = key in unread
            val blocked = when {
                target.status == "running" -> R.string.session_delete_running
                key in pending -> R.string.inbox_delete_warning
                !drafts[key].isNullOrBlank() -> R.string.inbox_delete_draft
                key == currentSession -> R.string.inbox_delete_active
                else -> null
            }
            SessionActionsSheet(
                session = target, isUnread = isUnread, canWrite = canCreate, busy = actions.busy,
                blocked = blocked?.let { stringResource(it) },
                onToggleRead = {
                    if (isUnread) repo.markRead(key) else repo.markUnread(key)
                    managing = null
                },
                onRename = { actions.rename(repo, key, it) },
                onDelete = { if (blocked == null && canCreate) actions.delete(repo, key) },
                onDismiss = { managing = null },
            )
        }
    }

    if (menu && prefs != null) {
        InboxMenu(
            prefs = prefs,
            loadCacheBytes = { repo.cacheSizeBytes() },
            onClearCache = {
                dev.pi.remote.app.ui.rich.MarkdownCache.clear()
                repo.clearLocalCache()
            },
            onUsage = { menu = false; usageSheet = true },
            onHosts = { menu = false; onHosts() },
            onStylusSettings = { menu = false; onOpenStylusSettings() },
            onDismiss = { menu = false },
        )
    }

    if (usageSheet) {
        UsageSheet(
            host = hostId, connected = connection is HostConnection.State.Ready,
            load = { days -> repo.usageSummary(days) },
            cached30d = hostMeta.usage30d,
            onDismiss = { usageSheet = false },
        )
    }
}

@Composable
private fun NewSessionSheet(
    inbox: InboxState,
    lastProject: String?,
    pendingProject: String?,
    canBrowseHost: Boolean,
    canCreate: Boolean,
    onCreate: (String) -> Unit,
    onBrowseHost: () -> Unit,
    onDismiss: () -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    val regular = remember(inbox.projects, lastProject) {
        inbox.projects.filterNot { it.temporary }.distinctBy { it.id }.sortedByDescending { it.id == lastProject }
    }
    val shown = remember(query, regular) {
        val q = query.trim()
        if (q.isEmpty()) regular else regular.filter {
            it.name.contains(q, true) || it.id.contains(q, true) || it.branch?.contains(q, true) == true
        }
    }
    val maxH = (LocalConfiguration.current.screenHeightDp * 0.84f).dp
    PiSheet(onDismiss) {
        Column(Modifier.padding(bottom = 16.dp).heightIn(max = maxH)) {
            SheetTitle(stringResource(R.string.new_session_title), Modifier.padding(horizontal = 20.dp))
            if (regular.size > 6 || query.isNotEmpty()) {
                SearchInput(query, { query = it }, stringResource(R.string.new_session_search),
                    Modifier.padding(start = 20.dp, end = 20.dp, bottom = 10.dp))
            }
            LazyColumn(Modifier.weight(1f, fill = false).fillMaxWidth()) {
                if (canBrowseHost && query.isBlank()) {
                    item("browse") {
                        OptionAction(
                            PiIcons.Folder, stringResource(R.string.new_session_browse_host), onBrowseHost,
                            Modifier.padding(horizontal = 20.dp), description = stringResource(R.string.new_session_browse_desc),
                            navigate = true, enabled = pendingProject == null,
                        )
                        if (regular.isNotEmpty()) Hairline(Modifier.padding(horizontal = 20.dp))
                    }
                }
                if (regular.isNotEmpty()) item("heading") { SectionLabel(stringResource(R.string.new_session_pick)) }
                if (shown.isEmpty() && (!canBrowseHost || query.isNotBlank())) {
                    item("empty") {
                        Text(stringResource(if (regular.isEmpty()) R.string.inbox_no_projects else R.string.inbox_search_no_project),
                            color = Pi.c.fg2, style = Pi.t.secondary, modifier = Modifier.padding(20.dp))
                    }
                }
                items(shown, key = { "project-${it.id}" }) { p ->
                    Row(
                        Modifier.fillMaxWidth().clickable(enabled = pendingProject == null && canCreate,
                            role = Role.Button) { onCreate(p.id) }.padding(horizontal = 20.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        PiIcon(PiIcons.Folder, Pi.c.fg2, 18.dp)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(p.name.ifBlank { p.id }, color = Pi.c.fg, style = Pi.t.bodyMedium,
                                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                if (p.id == lastProject) Text(stringResource(R.string.inbox_saved_choice), style = Pi.t.meta, color = Pi.c.blue)
                            }
                            val detail = listOfNotNull(p.branch?.takeIf { it.isNotBlank() }, p.id).joinToString(" · ")
                            Text(detail, style = Pi.t.meta, color = Pi.c.fg2, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        if (pendingProject == p.id) Spinner()
                        else PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 16.dp)
                    }
                }
            }
        }
    }
}

@Composable
private fun HostFolderBrowserSheet(
    pendingProject: String?,
    load: suspend (String?) -> Result<HostBrowseResult>,
    onCreateIn: (String) -> Unit,
    canCreate: Boolean,
    onDismiss: () -> Unit,
) {
    var requested by rememberSaveable { mutableStateOf<String?>(null) }
    var retry by remember { mutableStateOf(false) }
    var current by remember { mutableStateOf<HostBrowseResult?>(null) }
    var loading by remember { mutableStateOf(true) }
    var failed by remember { mutableStateOf(false) }
    val maxH = (LocalConfiguration.current.screenHeightDp * 0.84f).dp

    fun openDir(path: String?) {
        if (loading || pendingProject != null) return
        loading = true
        requested = path
        retry = !retry
    }

    // Do not render a late directory reply against a different path or create in an old one.
    LaunchedEffect(requested, retry) {
        failed = false
        val result = load(requested)
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        result.onSuccess { current = it }.onFailure { failed = true }
        loading = false
    }

    PiSheet(onDismiss) {
        Column(Modifier.padding(bottom = 16.dp).heightIn(max = maxH)) {
            SheetTitle(stringResource(R.string.host_browse_title), Modifier.padding(horizontal = 20.dp))
            val res = current
            if (res != null && res.roots.isNotEmpty()) {
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (r in res.roots) {
                        val label = r.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifEmpty { r }
                        val selected = res.path.startsWith(r, ignoreCase = true)
                        Box(
                            Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(9.dp))
                                .background(if (selected) Pi.c.surface else androidx.compose.ui.graphics.Color.Transparent)
                                .border(1.dp, Pi.c.line, RoundedCornerShape(7.dp))
                                .clickable(role = Role.Button, enabled = !loading && pendingProject == null) { openDir(r) }
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(label, style = Pi.t.monoSmall.copy(color = if (selected) Pi.c.fg else Pi.c.fg3))
                        }
                    }
                }
            }
            if (res != null) {
                Text(res.path, style = Pi.t.monoSmall.copy(color = Pi.c.fg2), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
                Hairline(Modifier.padding(top = 4.dp))
            }
            if (failed) Banner(stringResource(R.string.inbox_browse_failed), stringResource(R.string.conn_retry)) { openDir(requested) }
            when {
                loading -> Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { Spinner() }
                res != null -> {
                    LazyColumn(Modifier.weight(1f, fill = false)) {
                        res.parent?.let { parent ->
                            item("parent") {
                                Row(
                                    Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, enabled = pendingProject == null) { openDir(parent) }.padding(horizontal = 20.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    PiIcon(PiIcons.ChevronLeft, Pi.c.fg3, 15.dp)
                                    Spacer(Modifier.width(10.dp))
                                    Text(".. (${stringResource(R.string.host_browse_up)})", style = Pi.t.secondary.copy(color = Pi.c.fg2))
                                }
                            }
                        }
                        if (res.entries.isEmpty()) {
                            item("empty") {
                                Text(stringResource(R.string.files_empty), style = Pi.t.secondary.copy(color = Pi.c.fg3), modifier = Modifier.padding(horizontal = 20.dp, vertical = 18.dp))
                            }
                        } else {
                            items(res.entries, key = { it.path }) { entry ->
                                Row(
                                    Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, enabled = pendingProject == null) { openDir(entry.path) }.padding(horizontal = 20.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    PiIcon(if (entry.git == true) PiIcons.Branch else PiIcons.Folder, if (entry.git == true) Pi.c.blue else Pi.c.fg3, 15.dp)
                                    Spacer(Modifier.width(10.dp))
                                    Text(entry.name, style = Pi.t.secondary.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                    if (entry.git == true) {
                                        Spacer(Modifier.width(8.dp))
                                        Text(stringResource(R.string.host_browse_git), style = Pi.t.monoSmall.copy(color = Pi.c.fg3))
                                    }
                                }
                            }
                        }
                    }
                    Hairline(Modifier.padding(bottom = 10.dp))
                    PrimaryButton(
                        text = if (pendingProject == res.path) stringResource(R.string.creating) else stringResource(R.string.host_browse_create_here),
                        onClick = { onCreateIn(res.path) },
                        enabled = pendingProject == null && !loading && !failed && canCreate,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun SessionActionsSheet(
    session: SessionSummary,
    isUnread: Boolean,
    canWrite: Boolean,
    busy: Boolean,
    blocked: String?,
    onToggleRead: () -> Unit,
    onRename: (String) -> Unit,
    onDelete: () -> Unit,
    onDismiss: () -> Unit,
) {
    val key = session.sessionKey
    var renaming by rememberSaveable(key) { mutableStateOf(false) }
    var titleText by rememberSaveable(key) { mutableStateOf(session.title) }
    var confirmDelete by rememberSaveable(key, session.title) { mutableStateOf(false) }
    val title = session.title.ifBlank { stringResource(R.string.session_untitled) }
    LaunchedEffect(blocked, canWrite) { if (blocked != null || !canWrite) confirmDelete = false }
    PiSheet(onDismiss) {
        if (confirmDelete && blocked == null && canWrite && !busy) {
            ConfirmActionContent(
                stringResource(R.string.inbox_delete_title, title),
                stringResource(R.string.inbox_delete_body), stringResource(R.string.session_delete),
                { confirmDelete = false; onDelete() }, { confirmDelete = false },
            )
            return@PiSheet
        }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, bottom = 18.dp)) {
            if (busy) {
                Row(Modifier.padding(vertical = 20.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Spinner()
                    Text(stringResource(R.string.inbox_session_busy), style = Pi.t.body, color = Pi.c.fg)
                }
            } else if (renaming && canWrite) {
                val requester = remember { FocusRequester() }
                val label = stringResource(R.string.session_rename_hint)
                LaunchedEffect(Unit) { requester.requestFocus() }
                SheetTitle(stringResource(R.string.session_rename))
                BasicTextField(
                    titleText, { titleText = it }, singleLine = true,
                    textStyle = Pi.t.body.copy(color = Pi.c.fg), cursorBrush = SolidColor(Pi.c.blue),
                    modifier = Modifier.fillMaxWidth().focusRequester(requester).semantics { contentDescription = label }
                        .heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(Pi.c.surface)
                        .padding(horizontal = 14.dp, vertical = 13.dp),
                    decorationBox = { field ->
                        Box {
                            if (titleText.isEmpty()) Text(label, style = Pi.t.body, color = Pi.c.fg3)
                            field()
                        }
                    },
                )
                val next = titleText.trim()
                if (next.length > 200) Text(stringResource(R.string.inbox_rename_length), style = Pi.t.secondary,
                    color = Pi.c.bad, modifier = Modifier.padding(top = 8.dp))
                Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End)) {
                    QuietButton(stringResource(R.string.cancel), { renaming = false })
                    PrimaryButton(stringResource(R.string.session_rename_save), { onRename(next) },
                        enabled = next.length in 1..200 && next != session.title)
                }
            } else {
                Text(title, style = Pi.t.title, color = Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 8.dp, bottom = 14.dp))
                Hairline()
                OptionAction(PiIcons.Eye,
                    stringResource(if (isUnread) R.string.session_mark_read else R.string.session_mark_unread), onToggleRead)
                if (canWrite) {
                    OptionAction(PiIcons.Pencil, stringResource(R.string.session_rename), { renaming = true })
                    OptionAction(PiIcons.Trash, stringResource(R.string.session_delete), { confirmDelete = true },
                        enabled = blocked == null, description = blocked, tint = Pi.c.bad)
                }
            }
        }
    }
}

/** Theme, language, inbox grouping and local cache maintenance. */
@Composable
private fun InboxMenu(
    prefs: UiPrefs,
    loadCacheBytes: suspend () -> Long,
    onClearCache: suspend () -> Unit,
    onUsage: () -> Unit,
    onHosts: () -> Unit,
    onStylusSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    val theme by prefs.theme.collectAsState()
    val language by prefs.language.collectAsState()
    val activity = androidx.activity.compose.LocalActivity.current
    val grouping by prefs.grouping.collectAsState()
    val showIntermediateMessages by prefs.showIntermediateMessages.collectAsState()
    var activityOptions by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var cacheBytes by remember { mutableLongStateOf(-1L) }
    var cleared by remember { mutableStateOf(false) }
    var clearing by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var confirmClear by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { cacheBytes = loadCacheBytes() }

    // Keep the settings sheet and its scroll position alive underneath the confirmation.
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, bottom = 20.dp)) {
            SheetTitle(stringResource(R.string.inbox_settings))
            OptionAction(PiIcons.Pencil, stringResource(R.string.inbox_stylus), onStylusSettings, navigate = true)
            OptionAction(PiIcons.Comment, stringResource(R.string.outside_title), { activityOptions = true }, navigate = true)
            OptionAction(PiIcons.Sparkles, stringResource(R.string.menu_usage), onUsage, navigate = true)
            OptionAction(PiIcons.Monitor, stringResource(R.string.inbox_hosts), onHosts, navigate = true)
            Hairline(Modifier.padding(top = 6.dp))
            fun Modifier.label() = padding(top = 18.dp, bottom = 8.dp)
            Text(stringResource(R.string.menu_theme), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.label())
            val system = stringResource(R.string.theme_system)
            Segmented(listOf("system" to system, "light" to stringResource(R.string.theme_light),
                "dark" to stringResource(R.string.theme_dark)), theme, prefs::setTheme, fill = true)
            Text(stringResource(R.string.menu_language), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.label())
            Segmented(listOf("system" to system, "en" to "English", "zh" to "简体中文"), language,
                { if (prefs.setLanguage(it)) activity?.recreate() }, fill = true)
            Text(stringResource(R.string.menu_grouping), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.label())
            Segmented(listOf("status" to stringResource(R.string.group_status), "project" to stringResource(R.string.group_project)),
                grouping, prefs::setGrouping, fill = true)
            SwitchOption(stringResource(R.string.menu_intermediate_messages), showIntermediateMessages,
                prefs::setShowIntermediateMessages, Modifier.padding(vertical = 10.dp),
                description = stringResource(R.string.menu_intermediate_messages_hint))
            Hairline()
            if (cacheBytes >= 0L) Row(Modifier.fillMaxWidth().padding(top = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                val label = when {
                    failed -> stringResource(R.string.inbox_clear_failed)
                    clearing -> stringResource(R.string.inbox_cache_working)
                    cleared -> stringResource(R.string.menu_cache_cleared)
                    else -> stringResource(R.string.menu_cache, formatBytes(cacheBytes))
                }
                Text(label, style = Pi.t.secondary, color = if (failed) Pi.c.bad else Pi.c.fg2, modifier = Modifier.weight(1f))
                QuietButton(stringResource(R.string.menu_cache_clear), { confirmClear = true },
                    enabled = cacheBytes > 0L && !cleared && !clearing, color = Pi.c.blue)
            }
        }
    }
    if (activityOptions) ActivityOptions(prefs) { activityOptions = false }
    if (confirmClear) {
        ConfirmActionSheet(
            stringResource(R.string.inbox_cache_confirm), stringResource(R.string.inbox_cache_detail),
            stringResource(R.string.menu_cache_clear),
            onConfirm = {
                if (!clearing) {
                    confirmClear = false
                    clearing = true
                    failed = false
                    scope.launch {
                        try {
                            onClearCache()
                            cacheBytes = loadCacheBytes()
                            cleared = true
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            failed = true
                        } finally {
                            clearing = false
                        }
                    }
                }
            },
            onDismiss = { confirmClear = false },
        )
    }
}

internal fun dayBucket(ms: Long, now: Long): Int {
    val day = 86_400_000L
    val zone = java.util.TimeZone.getDefault()
    val diff = Math.floorDiv(now + zone.getOffset(now), day) - Math.floorDiv(ms + zone.getOffset(ms), day)
    return when {
        diff <= 0 -> 0
        diff == 1L -> 1
        diff < 7 -> 2
        else -> 3
    }
}
