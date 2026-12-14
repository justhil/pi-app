package dev.pi.remote.app.ui.inbox

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.MutableState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.InboxState
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.ConnectionBanner
import dev.pi.remote.app.ui.Dot
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PullRefresh
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.countsLine
import dev.pi.remote.app.ui.formatAgo
import dev.pi.remote.app.ui.hosts.PiMark
import dev.pi.remote.app.ui.useTicker
import dev.pi.remote.app.ui.verbFor
import dev.pi.remote.net.HostConnection
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.text.formatClock

private data class Section(val key: String, val title: String, val rows: List<SessionEntry>, val projectId: String? = null)

/** Keep filters and the scroll anchor when the same inbox moves between the phone route
 * and the tablet pane. Never carry search terms over to a different computer. */
internal class InboxPosition(
    val project: MutableState<String?>,
    val lens: MutableState<InboxLens>,
    val searching: MutableState<Boolean>,
    val query: MutableState<String>,
    val lastScope: MutableState<String>,
    val list: LazyListState,
    val dismissSheets: MutableState<Boolean> = mutableStateOf(false),
)

@Composable
internal fun rememberInboxPosition(host: String? = null) = androidx.compose.runtime.key(host) {
    val project = rememberSaveable { mutableStateOf<String?>(null) }
    val lens = rememberSaveable { mutableStateOf(InboxLens.ALL) }
    val searching = rememberSaveable { mutableStateOf(false) }
    val query = rememberSaveable { mutableStateOf("") }
    val scope = rememberSaveable { mutableStateOf("") }
    val list = rememberLazyListState()
    remember { InboxPosition(project, lens, searching, query, scope, list) }
}

@Composable
internal fun InboxContent(
    hostName: String,
    connection: HostConnection.State,
    inbox: InboxState,
    canCreate: Boolean,
    onOpen: (String) -> Unit,
    onHosts: () -> Unit,
    onRetry: () -> Unit,
    onNew: () -> Unit,
    grouping: String = "status",
    onNewIn: ((String) -> Unit)? = null,
    onMenu: (() -> Unit)? = null,
    refreshing: Boolean = false,
    onRefresh: () -> Unit = {},
    modifier: Modifier = Modifier.fillMaxSize(),
    unread: Set<String> = emptySet(),
    collapsedIds: Set<String>? = null,
    onToggleCollapse: ((String, Boolean) -> Unit)? = null,
    onLongPressSession: ((SessionSummary) -> Unit)? = null,
    drafts: Map<String, String> = emptyMap(),
    pending: Set<String> = emptySet(),
    held: Set<String> = emptySet(),
    failedMessages: Set<String> = emptySet(),
    currentSession: String? = null,
    readOnly: Boolean = false,
    creating: Boolean = false,
    canvasPending: Set<String> = emptySet(),
    position: InboxPosition = rememberInboxPosition(),
    onOpenCanvas: ((String) -> Unit)? = null,
    loadReadings: suspend (Set<String>) -> Map<String, dev.pi.remote.app.data.CanvasReading> = { emptyMap() },
) {
    var project by position.project
    var lens by position.lens
    var choosingProject by rememberSaveable { mutableStateOf(false) }
    var searching by position.searching
    var query by position.query
    val localClosed = remember { mutableStateMapOf<String, Boolean>() }
    val expanded = remember { mutableStateMapOf<String, Boolean>() }
    val index = remember(inbox, unread, drafts) { InboxIndex(inbox, unread, drafts) }
    val filter = project?.takeIf { id ->
        id in index.projectCounts || index.regular.any { it.id == id } || (id == TEMPORARY && index.temporaryIds.isNotEmpty())
    }
    val result = remember(index, filter, query, lens) { index.list(filter, query, lens) }
    val byProject = grouping == "project" && query.isBlank() && lens == InboxLens.ALL && filter == null
    val online = connection is HostConnection.State.Ready
    val now = useTicker(active = true, periodMs = 60_000)
    val temporary = stringResource(R.string.temporary_chats)
    fun projectTitle(id: String) = if (id == TEMPORARY || id in index.temporaryIds) temporary else index.projectName(id)
    fun endSearch() { searching = false; query = "" }
    fun reset() { endSearch(); lens = InboxLens.ALL; project = null }
    fun newSession() {
        if (filter != null && filter != TEMPORARY && filter !in index.unlisted && onNewIn != null) onNewIn(filter)
        else onNew()
    }
    BackHandler(enabled = searching) { endSearch() }
    if (choosingProject) {
        ProjectPicker(index, filter, onSet = { project = it; choosingProject = false }, onDismiss = { choosingProject = false })
    }

    val needs = stringResource(R.string.inbox_needs)
    val active = stringResource(R.string.inbox_running)
    val days = listOf(stringResource(R.string.bucket_today), stringResource(R.string.bucket_yesterday),
        stringResource(R.string.bucket_week), stringResource(R.string.bucket_older))
    val sections = remember(index, result, byProject, now, days, temporary, needs, active) {
        buildList {
            if (result.needs.isNotEmpty()) add(Section("needs", needs, result.needs))
            if (result.running.isNotEmpty()) add(Section("running", active, result.running))
            if (byProject) {
                val groups = result.recent.groupBy { if (it.session.projectId in index.temporaryIds) TEMPORARY else it.session.projectId }
                val ids = index.regular.map { it.id } + groups.keys
                for (id in ids.distinct()) add(Section("project-$id", projectTitle(id), groups[id].orEmpty(), id))
            } else {
                result.recent.groupBy { dayBucket(it.session.updatedAt, now) }.toSortedMap().forEach { (day, rows) ->
                    add(Section("day-$day", days[day], rows))
                }
            }
        }
    }
    val list = position.list
    var lastScope by position.lastScope
    LaunchedEffect(filter, query, lens, grouping) {
        val next = "$filter\u0000$lens\u0000$grouping\u0000$query"
        if (lastScope.isNotEmpty() && next != lastScope) list.scrollToItem(0)
        lastScope = next
    }

    Column(modifier.background(Pi.c.bg)) {
        if (searching) {
            Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(start = 14.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                SearchInput(query, { query = it }, stringResource(if (lens == InboxLens.CANVAS) R.string.workspace_find else R.string.inbox_search_hint), Modifier.weight(1f), focus = true)
                QuietButton(stringResource(R.string.cancel), ::endSearch)
            }
        } else {
            Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(start = 16.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                val switch = stringResource(R.string.inbox_hosts)
                Row(Modifier.weight(1f).heightIn(min = 52.dp).clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button, onClickLabel = switch, onClick = onHosts),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    PiMark()
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            Text(hostName.ifBlank { "pi" }, style = Pi.t.title, color = Pi.c.fg, maxLines = 1,
                                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            PiIcon(PiIcons.ChevronDown, Pi.c.fg2, 14.dp)
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Dot(if (online) Pi.c.ok else Pi.c.warn, 6.dp)
                            val status = stringResource(when {
                                online -> R.string.hosts_connected
                                connection is HostConnection.State.Connecting -> R.string.conn_connecting
                                else -> R.string.inbox_offline
                            })
                            val sub = when {
                                readOnly -> stringResource(R.string.inbox_view_only)
                                index.regular.size == 1 -> stringResource(R.string.inbox_project_one)
                                index.regular.isNotEmpty() -> stringResource(R.string.inbox_project_count, index.regular.size)
                                else -> null
                            }
                            Text(listOfNotNull(status, sub).joinToString(" · "), style = Pi.t.meta, color = Pi.c.fg2,
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                IconAction(PiIcons.Search, stringResource(R.string.inbox_search), { searching = true })
                if (onMenu != null) IconAction(PiIcons.More, stringResource(R.string.more), onMenu)
                if (canCreate || creating) {
                    val label = stringResource(if (creating) R.string.inbox_creating else R.string.inbox_new)
                    Box(Modifier.size(48.dp).clip(RoundedCornerShape(14.dp))
                        .semantics { contentDescription = label }.clickable(enabled = canCreate && !creating,
                            role = Role.Button, onClick = ::newSession).padding(6.dp).clip(RoundedCornerShape(12.dp))
                        .background(Pi.c.fg), contentAlignment = Alignment.Center) {
                        if (creating) Spinner(Pi.c.bg, 18.dp) else PiIcon(PiIcons.Plus, Pi.c.bg, 21.dp)
                    }
                }
            }
        }
        ConnectionBanner(connection, onRetry)
        if (online && inbox.refreshFailed && inbox.sessions.isNotEmpty()) {
            dev.pi.remote.app.ui.Banner(stringResource(R.string.inbox_refresh_error), stringResource(R.string.conn_retry), onRefresh)
        }
        Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 5.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()).selectableGroup()) {
                LensTab(stringResource(R.string.inbox_all), selected = lens == InboxLens.ALL) { lens = InboxLens.ALL }
                if (onOpenCanvas != null) LensTab(stringResource(R.string.workspace_name), held.size,
                    lens == InboxLens.CANVAS) { lens = InboxLens.CANVAS }
                LensTab(stringResource(R.string.inbox_filter_unread), result.unread, lens == InboxLens.UNREAD) { lens = InboxLens.UNREAD }
                LensTab(stringResource(R.string.inbox_filter_action), result.pending, lens == InboxLens.NEEDS) { lens = InboxLens.NEEDS }
                LensTab(active, result.active, lens == InboxLens.RUNNING) { lens = InboxLens.RUNNING }
                if (result.drafts > 0 || lens == InboxLens.DRAFTS) {
                    LensTab(stringResource(R.string.inbox_filter_drafts), result.drafts, lens == InboxLens.DRAFTS) { lens = InboxLens.DRAFTS }
                }
            }
            if (index.regular.size + index.unlisted.size + (if (index.temporaryIds.isNotEmpty()) 1 else 0) > 1 || filter != null) {
                IconAction(PiIcons.Folder, stringResource(R.string.inbox_filter_project), { choosingProject = true },
                    tint = if (filter != null) Pi.c.blue else Pi.c.fg2, size = 19.dp)
            }
        }
        Hairline()
        if (filter != null) {
            Row(Modifier.fillMaxWidth().background(Pi.c.surface).padding(start = 18.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PiIcon(PiIcons.Folder, Pi.c.blue, 16.dp)
                Text(projectTitle(filter), style = Pi.t.secondary, color = Pi.c.fg,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                IconAction(PiIcons.X, stringResource(R.string.inbox_filter_all_projects), { project = null }, size = 16.dp)
            }
        }
        Box(Modifier.fillMaxWidth().weight(1f)) {
            PullRefresh(refreshing, onRefresh, Modifier.fillMaxSize()) {
                if (lens == InboxLens.CANVAS && onOpenCanvas != null) {
                    CanvasInbox(index, filter, query, canvasPending, held, list, online, now, refreshing, loadReadings, onOpenCanvas) {
                        InboxEmpty(online, inbox, readOnly, InboxLens.ALL, query, filter, ::reset, if (online) onRefresh else onRetry, if (canCreate) ::newSession else null)
                    }
                    return@PullRefresh
                }
                LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(bottom = 20.dp)) {
                    if (sections.isEmpty()) {
                        item("empty") {
                            Box(Modifier.fillParentMaxSize().padding(26.dp), contentAlignment = Alignment.Center) {
                                InboxEmpty(online, inbox, readOnly, lens, query, filter, ::reset, if (online) onRefresh else onRetry, if (canCreate) ::newSession else null)
                            }
                        }
                    }
                    for ((sectionIndex, section) in sections.withIndex()) {
                        val id = section.projectId
                        val closed = id != null && (collapsedIds?.contains(id) ?: localClosed[id] ?: (id == TEMPORARY))
                        // A new "Today" section should be visible at the top. Keep the other keys
                        // stable so reading an older conversation does not jump on a live update.
                        item(if (sectionIndex == 0) "top" else "h-${section.key}", contentType = "header") {
                            SectionHeader(
                                section.title, section.rows.size, closed,
                                onToggle = if (id == null) null else ({
                                    if (onToggleCollapse == null) localClosed[id] = !closed else onToggleCollapse(id, !closed)
                                }),
                                onNew = if (id != null && id != TEMPORARY && id !in index.unlisted && canCreate && onNewIn != null) {
                                    { onNewIn(id) }
                                } else null,
                            )
                        }
                        if (closed) continue
                        items(section.rows, key = { "s-${it.session.sessionKey}" }, contentType = { "chat" }) { entry ->
                            val s = entry.session
                            val key = s.sessionKey
                            val open = expanded[key] == true
                            SessionRow(s, currentSession == key, key in unread, drafts[key], key in pending, key in held, key in failedMessages,
                                if (id == null && filter == null) projectTitle(s.projectId) else null, now, onOpen, onLongPressSession)
                            if (entry.children.isNotEmpty()) {
                                ChildToggle(entry.children, unread, open) { expanded[key] = !open }
                                if (open) Column(Modifier.padding(start = 18.dp)) {
                                    for (child in entry.children) {
                                        val childKey = child.sessionKey
                                        androidx.compose.runtime.key(childKey) {
                                            SessionRow(child, currentSession == childKey, childKey in unread, drafts[childKey],
                                                childKey in pending, childKey in held, childKey in failedMessages, null, now, onOpen, onLongPressSession, child = true)
                                        }
                                    }
                                }
                            }
                            Hairline(Modifier.padding(horizontal = 18.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LensTab(label: String, count: Int = 0, selected: Boolean, onClick: () -> Unit) {
    val color = if (selected) Pi.c.blue else Pi.c.fg2
    Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp)
        .selectable(selected, role = Role.Tab, onClick = onClick), contentAlignment = Alignment.Center) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label, style = Pi.t.secondary, color = color, maxLines = 1)
            if (count > 0) Text(count.toString(), style = Pi.t.meta, color = if (selected) Pi.c.blue else Pi.c.fg3)
        }
        if (selected) Box(Modifier.align(Alignment.BottomCenter).width(26.dp).height(2.dp)
            .clip(RoundedCornerShape(2.dp)).background(Pi.c.blue))
    }
}

@Composable
private fun ProjectPicker(index: InboxIndex, current: String?, onSet: (String?) -> Unit, onDismiss: () -> Unit) {
    val all = stringResource(R.string.inbox_filter_all_projects)
    val temporary = stringResource(R.string.temporary_chats)
    var query by rememberSaveable { mutableStateOf("") }
    val options = remember(index, all, temporary) {
        buildList<Pair<String?, String>> {
            add(null to all)
            index.regular.forEach { add(it.id to it.name) }
            index.unlisted.forEach { add(it to index.projectName(it)) }
            if (index.temporaryIds.isNotEmpty()) add(TEMPORARY to temporary)
        }
    }
    val results = options.filter { (id, title) ->
        query.isBlank() || title.contains(query.trim(), true) || id?.contains(query.trim(), true) == true
    }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().heightIn(max = 580.dp)) {
            Row(Modifier.padding(start = 20.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.inbox_filter_project), color = Pi.c.fg, style = Pi.t.title, modifier = Modifier.weight(1f))
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
            }
            if (options.size > 7) SearchInput(query, { query = it }, stringResource(R.string.new_session_search),
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            if (results.isEmpty()) Text(stringResource(R.string.inbox_search_no_project), style = Pi.t.secondary, color = Pi.c.fg2,
                modifier = Modifier.padding(20.dp))
            LazyColumn(Modifier.weight(1f, fill = false).selectableGroup(), contentPadding = PaddingValues(bottom = 16.dp)) {
                items(results) { (id, title) ->
                    val selected = current == id
                    Row(Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton) { onSet(id) }
                        .heightIn(min = 54.dp).padding(horizontal = 20.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        PiIcon(if (selected) PiIcons.Check else PiIcons.Folder, if (selected) Pi.c.blue else Pi.c.fg3, 18.dp)
                        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
                            Text(title, style = Pi.t.body, color = if (selected) Pi.c.blue else Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (id != null && options.count { it.second == title } > 1) {
                                Text(id, style = Pi.t.meta, color = Pi.c.fg3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        Text((if (id == null) index.sessions.size else index.projectCounts[id] ?: 0).toString(), style = Pi.t.meta, color = Pi.c.fg2)
                    }
                }
            }
        }
    }
}

@Composable
private fun InboxEmpty(
    online: Boolean, inbox: InboxState, readOnly: Boolean, lens: InboxLens, query: String,
    filter: String?, reset: () -> Unit, onRetry: () -> Unit, onNew: (() -> Unit)?,
) {
    if (online && inbox.refreshFailed && inbox.sessions.isEmpty()) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            PiIcon(PiIcons.Wifi, Pi.c.fg2, 28.dp)
            Text(stringResource(R.string.inbox_load_failed), style = Pi.t.body, color = Pi.c.fg)
            QuietButton(stringResource(R.string.conn_retry), onRetry, color = Pi.c.blue)
        }
        return
    }
    if (!inbox.loaded && online && query.isEmpty()) {
        Spinner(size = 22.dp)
        return
    }
    val filtered = query.isNotEmpty() || filter != null || lens != InboxLens.ALL
    val title = when {
        query.isNotBlank() -> R.string.inbox_search_empty
        lens == InboxLens.NEEDS -> R.string.inbox_filter_none_needs
        lens == InboxLens.UNREAD -> R.string.inbox_filter_none_unread
        lens == InboxLens.RUNNING -> R.string.inbox_filter_none_running
        lens == InboxLens.DRAFTS -> R.string.inbox_filter_none_drafts
        filter != null -> R.string.inbox_filter_empty
        !online -> R.string.inbox_empty_offline
        else -> R.string.inbox_empty
    }
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        PiIcon(when {
            query.isNotBlank() -> PiIcons.Search
            filtered -> PiIcons.Check
            !online -> PiIcons.Wifi
            else -> PiIcons.Folder
        }, Pi.c.fg3, 28.dp)
        Text(stringResource(title), style = Pi.t.title, color = Pi.c.fg, textAlign = TextAlign.Center)
        when {
            filtered -> QuietButton(stringResource(R.string.inbox_filter_reset), reset, color = Pi.c.blue)
            !online -> QuietButton(stringResource(R.string.conn_retry), onRetry, color = Pi.c.blue)
            else -> {
                val hint = when {
                    readOnly -> R.string.inbox_empty_readonly
                    inbox.projects.none { !it.temporary } && !inbox.allowAllProjects -> R.string.inbox_no_projects
                    else -> R.string.inbox_empty_start
                }
                Text(stringResource(hint), style = Pi.t.secondary, color = Pi.c.fg2, textAlign = TextAlign.Center)
                if (hint == R.string.inbox_empty_start && onNew != null) {
                    PrimaryButton(stringResource(R.string.inbox_new), onNew, icon = PiIcons.Plus)
                }
            }
        }
    }
}

@Composable
private fun SectionHeader(name: String, count: Int, closed: Boolean, onToggle: (() -> Unit)?, onNew: (() -> Unit)?) {
    val action = stringResource(if (closed) R.string.inbox_group_open else R.string.inbox_group_close)
    Row(Modifier.fillMaxWidth().background(Pi.c.card)
        .then(if (onToggle == null) Modifier else Modifier.clickable(role = Role.Button, onClickLabel = action, onClick = onToggle))
        .heightIn(min = if (onToggle == null) 36.dp else 48.dp).padding(start = 18.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (onToggle != null) PiIcon(if (closed) PiIcons.ChevronRight else PiIcons.ChevronDown, Pi.c.fg3, 14.dp)
            Text(name, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false).semantics { heading() })
            Text(count.toString(), style = Pi.t.meta, color = Pi.c.fg3)
        }
        if (onNew != null) IconAction(PiIcons.Plus, stringResource(R.string.inbox_new) + " · " + name, onNew, size = 18.dp)
    }
}

@Composable
private fun ChildToggle(children: List<SessionSummary>, unread: Set<String>, open: Boolean, onToggle: () -> Unit) {
    val running = children.count { it.status == "running" }
    val pending = children.count { it.status == "needsInput" || it.status == "failed" }
    val unseen = children.count { it.sessionKey in unread }
    val hint = when {
        pending > 0 -> stringResource(R.string.inbox_sub_needs, pending)
        unseen > 0 -> stringResource(R.string.inbox_sub_unread, unseen)
        else -> null
    }
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onToggle).heightIn(min = 48.dp).padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        PiIcon(if (open) PiIcons.ChevronDown else PiIcons.ChevronRight, Pi.c.fg3, 14.dp)
        val title = if (running > 0) stringResource(R.string.subagents_running, children.size, running)
            else stringResource(R.string.subagents_count, children.size)
        Text(listOfNotNull(title, hint).joinToString(" · "), style = Pi.t.secondary,
            color = when { pending > 0 -> Pi.c.warn; unseen + running > 0 -> Pi.c.blue; else -> Pi.c.fg2 })
    }
}

/** Same draft, pending and unread indicators as the inbox. Keep every child reachable. */
@Composable
internal fun ChildSessionPicker(
    children: List<SessionSummary>, signals: InboxSignals, onOpen: (String) -> Unit, onDismiss: () -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    val search = children.size > 5 || query.isNotEmpty()
    val visible = remember(children, signals.drafts, query) {
        val term = query.trim()
        if (term.isBlank()) children else children.filter { row ->
            row.title.contains(term, true) || row.live?.contains(term, true) == true ||
                row.preview?.contains(term, true) == true || signals.drafts[row.sessionKey]?.contains(term, true) == true
        }
    }
    PiSheet(onDismiss) {
        val now = remember { System.currentTimeMillis() }
        Column((if (search) Modifier.fillMaxSize() else Modifier.fillMaxWidth()).padding(bottom = 12.dp)) {
            Text(stringResource(R.string.subagents_count, children.size), style = Pi.t.title, color = Pi.c.fg,
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 12.dp))
            if (search) SearchInput(query, { query = it.take(512) }, stringResource(R.string.inbox_search),
                Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp))
            if (visible.isEmpty()) Text(stringResource(R.string.inbox_search_empty), color = Pi.c.fg2,
                style = Pi.t.body, modifier = Modifier.padding(18.dp))
            androidx.compose.runtime.key(query) {
                LazyColumn(Modifier.weight(1f, fill = false)) {
                    items(visible, key = { it.sessionKey }) { row ->
                        val k = row.sessionKey
                        SessionRow(row, false, k in signals.unread, signals.drafts[k], k in signals.pending, k in signals.held,
                            k in signals.failed, null, now, onOpen, null, child = true)
                        Hairline(Modifier.padding(horizontal = 18.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun SessionRow(
    s: SessionSummary, selected: Boolean, unread: Boolean, draft: String?, pending: Boolean, held: Boolean, failedMessage: Boolean,
    project: String?, now: Long, onOpen: (String) -> Unit, onLongPress: ((SessionSummary) -> Unit)?, child: Boolean = false,
) {
    val haptic = LocalHapticFeedback.current
    val unreadLabel = stringResource(R.string.inbox_filter_unread)
    val state = when (s.status) {
        "running" -> stringResource(R.string.status_running)
        "needsInput" -> stringResource(R.string.status_needs)
        "failed" -> stringResource(R.string.status_failed)
        else -> null
    }
    val tint = when (s.status) {
        "needsInput" -> Pi.c.warn
        "failed" -> Pi.c.bad
        "running" -> Pi.c.blue
        else -> Pi.c.fg2
    }
    val summary = remember(s.preview) { s.preview?.let(::compactPreview)?.takeIf { it.isNotBlank() } }
    val note = remember(draft) { draft?.let(::compactPreview)?.takeIf { it.isNotBlank() } }
    Column(
        Modifier.fillMaxWidth().background(if (selected) Pi.c.blue.copy(alpha = .09f) else Color.Transparent)
            .semantics { if (unread) stateDescription = unreadLabel }
            .combinedClickable(
                role = Role.Button, onClick = { onOpen(s.sessionKey) },
                onLongClickLabel = stringResource(R.string.inbox_actions),
                onLongClick = onLongPress?.let { callback ->
                    { haptic.performHapticFeedback(HapticFeedbackType.LongPress); callback(s) }
                },
            ).padding(horizontal = 18.dp, vertical = if (child) 10.dp else 14.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (child) PiIcon(PiIcons.Branch, Pi.c.fg3, 15.dp)
            if (unread) Dot(Pi.c.blue, 7.dp)
            Text(s.title.ifBlank { stringResource(R.string.session_untitled) }, style = Pi.t.bodyMedium,
                color = Pi.c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                if (s.status == "running") {
                    Spinner(Pi.c.blue, 12.dp)
                    val start = s.startedAt
                    Text(if (start != null) formatClock((useTicker(true) - start).coerceAtLeast(0L)) else state.orEmpty(),
                        style = Pi.t.monoSmall, color = Pi.c.blue)
                } else Text(formatAgo(s.updatedAt, now), style = Pi.t.meta, color = Pi.c.fg3)
            }
        }
        val detail = when {
            s.status == "running" -> s.live?.takeIf { it.isNotBlank() }?.let {
                listOfNotNull(s.liveCategory?.let { category -> verbFor(category) }, it).joinToString("  ")
            } ?: stringResource(R.string.inbox_ongoing)
            state != null -> summary ?: state
            note != null -> note
            else -> summary
        }
        if (detail != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                when {
                    s.status == "needsInput" -> PiIcon(PiIcons.Question, tint, 15.dp)
                    s.status == "failed" -> PiIcon(PiIcons.Alert, tint, 15.dp)
                    note != null && state == null -> Text(stringResource(R.string.inbox_draft), color = Pi.c.blue, style = Pi.t.secondary)
                }
                Text(detail, style = Pi.t.secondary, color = if (s.status == "running") Pi.c.fg2 else tint,
                    maxLines = if (s.status == "needsInput") 2 else 1, overflow = TextOverflow.Ellipsis)
            }
        }
        val work = s.counts?.let { countsLine(it) }?.takeIf { it.isNotBlank() }
        val changed = s.filesChanged?.takeIf { it > 0 }?.let { stringResource(R.string.inbox_changes, it) }
        val activity = listOfNotNull(project, changed ?: work).filter { it.isNotBlank() }.joinToString("  ·  ")
        if (activity.isNotEmpty() || pending || held || (state != null && state != detail && s.status != "failed")) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (failedMessage) {
                    PiIcon(PiIcons.Alert, Pi.c.bad, 13.dp)
                    Text(stringResource(R.string.chat_rejected), color = Pi.c.bad, style = Pi.t.meta)
                } else if (pending || held) {
                    PiIcon(if (held) PiIcons.Board else PiIcons.Queue, Pi.c.warn, 13.dp)
                    Text(stringResource(if (held) R.string.inbox_copy_pending else R.string.inbox_sync_pending),
                        color = Pi.c.warn, style = Pi.t.meta)
                } else if (state != null && state != detail && s.status != "failed") Text(state, style = Pi.t.meta, color = tint)
                if (project != null && (state == null || s.status == "failed" || state == detail) && !pending && !held) PiIcon(PiIcons.Folder, Pi.c.fg3, 13.dp)
                if (activity.isNotEmpty()) Text(activity, style = Pi.t.meta, color = Pi.c.fg3,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
