package dev.pi.remote.app.ui.session

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.ui.platform.LocalDensity
import androidx.activity.compose.BackHandler
import dev.pi.remote.protocol.ContextStats
import dev.pi.remote.protocol.ReviewDiffResult
import dev.pi.remote.protocol.SessionUsage
import dev.pi.remote.app.ui.IncomingShare
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import dev.pi.remote.app.data.Attachment
import dev.pi.remote.app.data.AttachmentPrep
import kotlinx.coroutines.flow.first
import dev.pi.remote.app.ui.rich.MarkdownCache
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.LocalUiPrefs
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.Submission
import dev.pi.remote.canvas.CanvasQuote
import dev.pi.remote.app.data.restoreBeforeDraft
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import dev.pi.remote.app.data.OutboxEntry
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.ConnectionBanner
import dev.pi.remote.app.ui.Dot
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.TopBar
import dev.pi.remote.app.ui.reducedMotion
import dev.pi.remote.app.ui.rich.LocalFileOpen
import dev.pi.remote.app.ui.rich.MermaidSource
import dev.pi.remote.app.ui.rich.parseFileTarget
import dev.pi.remote.app.ui.inbox.ChildSessionPicker
import dev.pi.remote.app.ui.inbox.SessionActions
import dev.pi.remote.app.ui.inbox.inboxSignals
import dev.pi.remote.app.ui.useTicker
import dev.pi.remote.net.HostConnection
import dev.pi.remote.app.data.SettingChange
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.protocol.ToolStep
import dev.pi.remote.protocol.UiNotify
import dev.pi.remote.protocol.UiResponse
import dev.pi.remote.sync.SessionTimeline
import dev.pi.remote.text.TimeDividers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

@Composable
fun SessionScreen(
    repo: RemoteRepository,
    sessionKey: String,
    onBack: () -> Unit,
    onOpenSession: (String) -> Unit = {},
    onPushSession: (String) -> Unit = onOpenSession,
    onOpenCanvas: (() -> Unit)? = null,
    onCanvasReference: ((CanvasQuote) -> Unit)? = null,
) {
    val initialTimeline = remember(repo, sessionKey) { repo.timelines.value[sessionKey] }
    val timeline by remember(repo, sessionKey) {
        repo.timelines.map { it[sessionKey] }.distinctUntilChanged()
    }.collectAsState(initial = initialTimeline)
    val connection by repo.connection.collectAsState()
    val openFailed by repo.openFailed.collectAsState()
    val linkQuality by repo.linkQuality.collectAsState()
    val inbox by repo.inbox.collectAsState()
    val settingsVersion by repo.settingsVersion.collectAsState()
    val pendingSends by repo.pendingSends.collectAsState()
    val allOutbox by repo.outbox.collectAsState()
    val sendingId by repo.sendingId.collectAsState()
    val hostId = remember(sessionKey, repo) { repo.active.value?.hostId }
    val attachments by remember(repo, sessionKey) {
        repo.attachments.files.map { it[sessionKey].orEmpty() }.distinctUntilChanged()
    }.collectAsState(initial = repo.attachments.list(sessionKey))
    val allCanvasOutbox by repo.canvasOutbox.collectAsState()
    val scope = rememberCoroutineScope()
    val summary = inbox.sessions.firstOrNull { it.sessionKey == sessionKey }
    // Persist only the caret here. The repository already owns the body, including long drafts.
    var draftStart by rememberSaveable(hostId, sessionKey) { androidx.compose.runtime.mutableIntStateOf(-1) }
    var draftEnd by rememberSaveable(hostId, sessionKey) { androidx.compose.runtime.mutableIntStateOf(-1) }
    var draft by remember(hostId, sessionKey) {
        val initial = repo.draftOf(sessionKey)
        val selection = if (draftStart in 0..initial.length && draftEnd in 0..initial.length) {
            androidx.compose.ui.text.TextRange(draftStart, draftEnd)
        } else androidx.compose.ui.text.TextRange(initial.length)
        mutableStateOf(TextFieldValue(initial, selection))
    }
    androidx.compose.runtime.SideEffect {
        draftStart = draft.selection.start
        draftEnd = draft.selection.end
    }
    fun updateDraft(next: TextFieldValue) {
        if (repo.active.value?.hostId == hostId) {
            draft = next
            repo.saveDraft(sessionKey, next.text)
        }
    }
    var notice by remember { mutableStateOf<String?>(null) }
    var sheet by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    val controls = androidx.lifecycle.viewmodel.compose.viewModel<SessionControls>()
    val caps = controls.state.capabilities
    val cache = controls.state.warming
    val models = controls.state.models
    val purge = controls.state.purge
    val purgeEnabled = controls.enabled
    val purgeMode = controls.mode
    val questions = androidx.lifecycle.viewmodel.compose.viewModel<QuestionBook>()
    val context = LocalContext.current
    val resources = androidx.compose.ui.platform.LocalResources.current
    var attachSheet by rememberSaveable { mutableStateOf(false) }
    var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }
    val cameraDenied = stringResource(R.string.camera_denied)
    val attachPending = stringResource(R.string.chat_waiting)
    val blocked = stringResource(R.string.chat_blocked)
    val stale = stringResource(R.string.chat_changed)
    val tooLong = stringResource(R.string.chat_long)
    val queueFailed = stringResource(R.string.chat_queue_failed)
    val createError = stringResource(R.string.inbox_create_error)
    val settingsError = stringResource(R.string.chat_tools_saved_error)
    fun addAll(uris: List<Uri>) {
        if (hostId == repo.active.value?.hostId) repo.attachments.add(context, sessionKey, uris)
    }
    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri?.let(Uri::parse)
        cameraUri = null
        if (ok && uri != null) addAll(listOf(uri))
    }
    fun launchCamera() {
        runCatching {
            val uri = AttachmentPrep.newCameraUri(context)
            cameraUri = uri.toString()
            takePicture.launch(uri)
        }.onFailure { cameraUri = null; notice = cameraDenied }
    }
    // The manifest declares CAMERA (for QR scanning), so ACTION_IMAGE_CAPTURE requires it granted.
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera() else notice = cameraDenied
    }
    val pickPhotos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(9)) { addAll(it) }
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { addAll(it) }
    val prefs = dev.pi.remote.app.data.LocalUiPrefs.current
    val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    /** First send: ask for notifications so a finished run can reach the user in the background. */
    fun askNotificationsOnce() {
        if (android.os.Build.VERSION.SDK_INT < 33 || prefs == null || prefs.askedNotifications) return
        prefs.askedNotifications = true
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    val ready = connection is HostConnection.State.Ready
    val stopFailed = stringResource(R.string.stop_failed)
    val rewindFailed = stringResource(R.string.inspect_restore)
    val forkFailed = stringResource(R.string.inspect_fork)
    val switchFailed = stringResource(R.string.inspect_switch)
    val changingHistory = stringResource(R.string.inspect_busy)
    var stopping by remember(sessionKey) { mutableStateOf(false) }
    val runningNow = timeline?.state?.running == true || timeline?.turns?.lastOrNull()?.running == true
    LaunchedEffect(runningNow, stopping) {
        if (!runningNow) stopping = false
        else if (stopping) {
            // The host settles within a moment; never leave the stop button spinning.
            kotlinx.coroutines.delay(8_000)
            stopping = false
        }
    }
    /** Queued texts come back to the composer ahead of whatever is typed (desktop / TUI behaviour). */
    fun restore(texts: List<String>) {
        if (texts.isEmpty()) return
        val merged = restoreBeforeDraft(texts, draft.text)
        updateDraft(TextFieldValue(merged, androidx.compose.ui.text.TextRange(merged.length)))
    }

    LaunchedEffect(sessionKey, hostId) { repo.openSession(sessionKey) }
    LaunchedEffect(sessionKey, hostId, ready, settingsVersion) {
        controls.bind(repo, sessionKey)
        if (ready) controls.request(repo)
    }
    val changeable = ready && repo.canWrite && !controls.saving
    val settingsNotice = when {
        controls.failed -> settingsError
        controls.saving -> stringResource(R.string.settings_saving)
        !ready -> stringResource(R.string.settings_need_connection)
        !repo.canWrite -> stringResource(R.string.readonly)
        else -> null
    }
    var commands by remember(sessionKey) { mutableStateOf(repo.cachedCommands(sessionKey)) }
    var commandSheet by rememberSaveable { mutableStateOf(false) }
    val project = androidx.lifecycle.viewmodel.compose.viewModel<ProjectFiles>(key = "files:$hostId:$sessionKey")
    var subagentSheet by rememberSaveable { mutableStateOf(false) }
    var usageSheet by rememberSaveable { mutableStateOf(false) }
    val review = androidx.lifecycle.viewmodel.compose.viewModel<ReviewBook>(key = "review:$hostId:$sessionKey")
    val inspector = androidx.lifecycle.viewmodel.compose.viewModel<SessionInspector>(key = "inspect:$hostId:$sessionKey")
    val editingHistory = inspector.action != null
    LaunchedEffect(inspector.result) {
        val result = inspector.result ?: return@LaunchedEffect
        inspector.consume()
        if (repo.active.value?.hostId != hostId) return@LaunchedEffect
        if (result.ok) {
            notice = null
            result.restore?.takeIf { it.isNotBlank() }?.let { restore(listOf(it)) }
            result.open?.let(onOpenSession)
        } else {
            notice = when (result.action) {
                HistoryAction.REWIND -> rewindFailed
                HistoryAction.FORK -> forkFailed
                HistoryAction.SWITCH -> switchFailed
            }
        }
    }
    LaunchedEffect(ready, inspector.branchSheet) {
        if (ready && inspector.branchSheet && inspector.branches == null) {
            inspector.refreshBranches(repo, hostId, sessionKey)
        }
    }
    val sessionActions = androidx.lifecycle.viewmodel.compose.viewModel<SessionActions>(key = "new:$hostId:$sessionKey")
    LaunchedEffect(sessionActions.result) {
        val result = sessionActions.result ?: return@LaunchedEffect
        sessionActions.consume()
        if (result.host == hostId && repo.active.value?.hostId == hostId) {
            if (result.open != null) onOpenSession(result.open) else notice = createError
        }
    }
    var commandsRefresh by remember { androidx.compose.runtime.mutableIntStateOf(0) }
    var commandsLoading by remember { mutableStateOf(false) }
    var commandsFailed by remember { mutableStateOf(false) }
    LaunchedEffect(sessionKey, hostId, ready, commandSheet, commandsRefresh) {
        commandsFailed = false
        commandsLoading = ready
        if (ready) {
            val list = repo.commands(sessionKey, maxAgeMs = if (commandSheet) 3_000 else 15_000)
            if (list == null) commandsFailed = true else commands = list
            commandsLoading = false
        }
    }
    val builtinDesc = builtinSlashDesc()
    val hasPurgeSupport = purge?.personas?.isNotEmpty() == true
    val slash = remember(commands, builtinDesc, hasPurgeSupport, onOpenCanvas != null) {
        slashItems(commands.orEmpty(), builtinDesc).filterNot {
            (it.name == "/canvas" && onOpenCanvas == null) || (it.name == "/persona" && !hasPurgeSupport)
        }
    }
    fun runBuiltin(name: String): Boolean {
        fun blockedWith(message: Int): Boolean {
            notice = resources.getString(message)
            return false
        }
        when (name) {
            "/canvas" -> if (onOpenCanvas != null) onOpenCanvas() else return false
            "/model" -> sheet = "model"
            "/thinking" -> sheet = "thinking"
            "/tools" -> sheet = "tools"
            "/persona" -> if (hasPurgeSupport) sheet = "purge" else return blockedWith(R.string.slash_persona_unavailable)
            "/new" -> {
                val projectId = summary?.projectId
                if (!ready) return blockedWith(R.string.slash_new_online)
                if (!repo.canWrite) return blockedWith(R.string.readonly)
                if (projectId == null) return blockedWith(R.string.inbox_unavailable)
                if (sessionActions.busy) return false
                sessionActions.create(repo, projectId)
            }
            else -> return false
        }
        notice = null
        return true
    }
    fun pickSlash(item: SlashItem, suggestion: Boolean) {
        if (item.category == "builtin") {
            if (runBuiltin(item.name) && suggestion) updateDraft(stripSlash(draft))
        } else updateDraft(insertSlash(draft, item.name, slash))
    }
    androidx.compose.runtime.DisposableEffect(sessionKey, hostId) { onDispose { repo.closeSession(sessionKey, hostId) } }

    val selectedPersona = controls.selected
    val draftModeLabel = purgeModeLabel(purgeMode)
    val draftPurgeSummary = selectedPersona?.let { "${it.name} · $draftModeLabel" }
    val boundPersona = purge?.session
    val lockedPersonaSummary = if (purgeEnabled && selectedPersona != null) {
        "${selectedPersona.name} · $draftModeLabel"
    } else if (boundPersona?.locked == "on") {
        val name = boundPersona.personaName ?: boundPersona.personaId.orEmpty()
        val m = purgeModeLabel(boundPersona.mode)
        if (name.isNotBlank()) "$name · $m" else null
    } else null

    fun applyPurge(enabled: Boolean, personaId: String? = selectedPersona?.id, mode: String = purgeMode) {
        if (changeable) controls.request(repo, SettingChange.Persona(enabled, personaId, mode))
    }
    val activeSessions = remember(inbox.sessions, sessionKey) {
        inbox.sessions.filter { it.sessionKey != sessionKey && it.status != "idle" && it.parentSessionKey == null }
    }
    val parentSummary = remember(inbox.sessions, summary?.parentSessionKey) {
        val pk = summary?.parentSessionKey ?: return@remember null
        inbox.sessions.firstOrNull { it.sessionKey == pk }
    }
    val childSessions = remember(inbox.sessions, sessionKey) {
        inbox.sessions.filter { it.parentSessionKey == sessionKey }.sortedByDescending { it.updatedAt }
    }
    val sessionOutbox = remember(allOutbox, sessionKey) {
        allOutbox.filter { it.sessionKey == sessionKey }
    }
    val sessionCanvasOutboxCount = remember(allCanvasOutbox, sessionKey) {
        allCanvasOutbox.count { it.sessionKey == sessionKey }
    }
    val canvasHeld = allCanvasOutbox.any { it.sessionKey == sessionKey && it.needsRecovery }
    val linkHint = when {
        canvasHeld -> stringResource(R.string.chat_canvas_held)
        sessionCanvasOutboxCount > 0 -> stringResource(R.string.chat_canvas_pending, sessionCanvasOutboxCount)
        ready && linkQuality.tier.level >= 2 -> stringResource(R.string.chat_busy_network, linkQuality.rttMs)
        else -> null
    }
    val projectRoot = summary?.projectId.orEmpty()
    val parentUriHandler = LocalUriHandler.current
    val sessionUriHandler = remember(parentUriHandler, projectRoot, project) {
        object : UriHandler {
            override fun openUri(uri: String) {
                val ft = parseFileTarget(uri, projectRoot)
                if (ft != null) project.show(ft) else parentUriHandler.openUri(uri)
            }
        }
    }

    CompositionLocalProvider(
        LocalFileOpen provides { ft ->
            val norm = parseFileTarget(ft.path, projectRoot)
            project.show(if (norm != null) norm.copy(lineStart = ft.lineStart, lineEnd = ft.lineEnd) else ft)
        },
        LocalUriHandler provides sessionUriHandler,
    ) {
    val chatName = timeline?.title?.ifEmpty { null } ?: summary?.title?.ifEmpty { null } ?: stringResource(R.string.session_untitled)
    SessionContent(
        title = chatName,
        incoming = {
            IncomingShare(repo, hostId, chatName, onDraft = { id ->
                val merged = hostId?.let { repo.acceptShare(context, it, sessionKey, id) }
                if (merged == null) notice = stale else updateDraft(TextFieldValue(merged, androidx.compose.ui.text.TextRange(merged.length)))
            }, onSwitch = onOpenCanvas?.takeIf { repo.supportsCanvas })
        },
        project = summary?.projectId?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\').orEmpty(),
        timeline = timeline,
        connection = connection,
        canWrite = repo.canWrite,
        draft = draft,
        onDraft = ::updateDraft,
        notice = when {
            editingHistory -> changingHistory
            sessionActions.creating != null -> stringResource(R.string.slash_running)
            controls.failed -> settingsError
            else -> notice
        },
        selectedModel = models?.current,
        selectedThinking = models?.thinking,
        savingSettings = controls.saving,
        toolsOn = caps.count { it.enabled },
        questions = questions,
        pendingText = pendingSends[sessionKey],
        attachments = attachments,
        onAttach = { attachSheet = true },
        onRemoveAttachment = { repo.attachments.remove(sessionKey, it) },
        onRetryAttachment = { repo.attachments.retry(context, sessionKey, it) },
        onReceiveUris = { addAll(it) },
        mermaid = remember(repo) { MermaidSource { repo.mermaidScript() } },
        onBack = onBack,
        onRetry = repo::retry,
        openFailed = openFailed == sessionKey,
        onReload = { scope.launch { repo.openSession(sessionKey) } },
        onLoadOlder = { repo.loadOlder(sessionKey) },
        onSend = { mode ->
            val typed = draft.text.trim()
            val command = builtinSlash(typed)
            if (command != null) {
                if (runBuiltin(command)) updateDraft(TextFieldValue(""))
            } else if (typed.isNotEmpty() || attachments.isNotEmpty()) {
                val payload = if (mode == "prompt") controls.sendOptions() else null
                when (repo.submitDraft(hostId, sessionKey, draft.text, attachments.map { it.id }, mode, payload)) {
                    Submission.ACCEPTED -> {
                        // The repository already transferred this exact draft to durable outbound work.
                        draft = TextFieldValue("")
                        notice = null
                        askNotificationsOnce()
                    }
                    Submission.STALE -> notice = stale
                    Submission.BLOCKED -> notice = blocked
                    Submission.TOO_LONG -> notice = tooLong
                    Submission.WAITING -> notice = attachPending
                }
            }
        },
        stopping = stopping,
        onStop = {
            if (!stopping) {
                stopping = true
                scope.launch {
                    val restored = repo.abort(sessionKey)
                    if (restored == null) {
                        stopping = false
                        notice = stopFailed
                    } else restore(restored)
                }
            }
        },
        slashItems = slash,
        onSlashPick = { pickSlash(it, suggestion = true) },
        onCommands = { commandSheet = true },
        onFiles = { project.browsing = true },
        projectPath = summary?.projectId.orEmpty(),
        stats = inspector.stats?.context,
        usage = inspector.stats?.usage,
        statsLoading = inspector.loading,
        statsFailed = inspector.statsFailed,
        changingHistory = editingHistory,
        onPanelOpened = { inspector.refresh(repo, hostId, sessionKey) },
        branchCount = inspector.branches?.size,
        onBranches = { inspector.branchSheet = true },
        onFork = { inspector.change(repo, hostId, sessionKey, HistoryAction.FORK, it) },
        changes = inspector.changes,
        onReview = review::open,
        onRewind = { inspector.change(repo, hostId, sessionKey, HistoryAction.REWIND, it) },
        onDequeue = { scope.launch { repo.dequeue(sessionKey)?.let(::restore) ?: run { notice = queueFailed } } },
        onEditQueued = { idx -> scope.launch { repo.dequeue(sessionKey, idx)?.let(::restore) ?: run { notice = queueFailed } } },
        onRemoveQueued = { idx -> scope.launch { if (repo.dequeue(sessionKey, idx) == null) notice = queueFailed } },
        outbox = sessionOutbox,
        sendingId = sendingId,
        onEditOutbox = { id ->
            val merged = repo.editOutbox(sessionKey, id)
            if (merged == null) notice = queueFailed else {
                draft = TextFieldValue(merged, androidx.compose.ui.text.TextRange(merged.length))
                notice = null
            }
        },
        onCancelOutbox = { id -> if (repo.removeOutbox(id) == null) notice = queueFailed else notice = null },
        onRetryOutbox = { id -> notice = null; repo.retryOutbox(id) },
        onDismissNotice = { if (controls.failed) controls.clearError() else notice = null },
        onModel = { sheet = "model" },
        onThinkingSheet = { sheet = "thinking" },
        onTools = { sheet = "tools" },
        purgeDraft = purgeEnabled,
        purgeLabel = draftPurgeSummary,
        onTogglePurge = if (hasPurgeSupport && changeable) ({ applyPurge(!purgeEnabled) }) else null,
        onOpenPurge = if (hasPurgeSupport) ({ sheet = "purge" }) else null,
        lockedPersona = lockedPersonaSummary,
        activeSessions = activeSessions,
        onSwitchSession = onOpenSession,
        parentSummary = parentSummary,
        onOpenParent = parentSummary?.let { p -> ({ onOpenSession(p.sessionKey) }) },
        childSessions = childSessions,
        onOpenSubagents = if (childSessions.isNotEmpty()) ({ subagentSheet = true }) else null,
        onOpenUsage = { usageSheet = true },
        onOpenCanvas = onOpenCanvas,
        onCanvasReference = onCanvasReference,
        linkHint = linkHint,
        onAnswer = { resp -> questions.submit(repo, hostId, sessionKey, resp.id, resp) },
        onSkip = { id -> questions.submit(repo, hostId, sessionKey, id, null) },
        loadDetail = { step -> repo.toolDetail(sessionKey, step.toolCallId)?.output },
    )
    }

    if (inspector.branchSheet) {
        BranchSheet(
            branches = inspector.branches,
            failed = inspector.branchesFailed,
            write = repo.canWrite,
            connected = ready,
            running = runningNow,
            busy = editingHistory,
            hasQueue = sessionOutbox.isNotEmpty() || timeline?.state?.queue?.let {
                it.steering.isNotEmpty() || it.followUp.isNotEmpty()
            } == true,
            switchFailed = notice == switchFailed,
            onRetry = {
                notice = null
                inspector.refreshBranches(repo, hostId, sessionKey)
            },
            onSwitch = { leaf ->
                notice = null
                inspector.change(repo, hostId, sessionKey, HistoryAction.SWITCH, leaf)
            },
            onDismiss = { inspector.branchSheet = false },
        )
    }

    fun addToDraft(text: String): Boolean {
        if (!repo.canWrite || repo.active.value?.hostId != hostId) return false
        if (text.startsWith("@")) {
            updateDraft(insertReferences(draft, listOf(text)))
        } else {
            val merged = if (draft.text.isBlank()) text else "${draft.text}\n\n$text"
            updateDraft(TextFieldValue(merged, androidx.compose.ui.text.TextRange(merged.length)))
        }
        return true
    }
    if (review.target != null) {
        ReviewScreen(
            book = review, canComment = repo.canWrite, connected = ready,
            load = { sc, turn, path -> repo.reviewDiff(sessionKey, sc, turn, path) },
            onInsert = ::addToDraft,
        )
    }
    if (project.browsing) {
        FilePicker(
            projectName = summary?.projectId?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\').orEmpty(),
            book = project, canWrite = repo.canWrite, connected = ready,
            load = { path -> repo.listFiles(sessionKey, path) },
            search = { q -> repo.searchFiles(sessionKey, q) },
            onInsert = { paths ->
                if (!repo.canWrite || repo.active.value?.hostId != hostId) false else {
                    updateDraft(insertMentions(draft, paths))
                    true
                }
            },
        )
    }
    if (project.preview != null) {
        FilePreviewScreen(
            book = project, canWrite = repo.canWrite, connected = ready,
            load = { path -> repo.readFile(sessionKey, path) }, onInsert = ::addToDraft,
        )
    }

    if (subagentSheet) {
        if (childSessions.isEmpty()) LaunchedEffect(Unit) { subagentSheet = false }
        else ChildSessionPicker(childSessions, inboxSignals(repo),
            onOpen = { key -> subagentSheet = false; onPushSession(key) },
            onDismiss = { subagentSheet = false },
        )
    }

    if (usageSheet) {
        UsageSheet(
            host = hostId, connected = ready,
            load = { days -> repo.usageSummary(days) },
            cached30d = repo.hostMeta.collectAsState().value.usage30d,
            onDismiss = { usageSheet = false },
        )
    }

    if (commandSheet) {
        val status = when {
            !ready && commands.isNullOrEmpty() -> stringResource(R.string.slash_offline)
            !ready -> stringResource(R.string.slash_cached)
            commandsFailed -> stringResource(R.string.slash_failed)
            else -> null
        }
        CommandSheet(slash, commandsLoading, status, if (ready && commandsFailed) ({ commandsRefresh++ }) else null, onPick = { item ->
            commandSheet = false
            pickSlash(item, suggestion = false)
        }, onDismiss = { commandSheet = false })
    }

    if (attachSheet) {
        ComposerMenu(
            online = ready, model = (models?.current ?: timeline?.state?.model)?.substringAfter('/'),
            thinking = thinkingLabel(models?.thinking ?: timeline?.state?.thinking), tools = caps.count { it.enabled },
            persona = lockedPersonaSummary, onProject = { project.browsing = true },
            onCommands = { commandSheet = true }, onCanvas = onOpenCanvas, onModel = { runBuiltin("/model") },
            onThinking = { runBuiltin("/thinking") }, onTools = { runBuiltin("/tools") },
            onPersona = if (hasPurgeSupport) ({ runBuiltin("/persona") }) else null,
            onCamera = {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) launchCamera()
                else cameraPermission.launch(Manifest.permission.CAMERA)
            },
            onPhotos = { pickPhotos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
            onFiles = { pickFiles.launch(arrayOf("*/*")) },
            onDismiss = { attachSheet = false },
        )
    }

    when (sheet) {
        "tools" -> ToolsSheet(
            caps, cache, changeable,
            onCapability = { id, on -> controls.request(repo, SettingChange.Capability(id, on)) },
            onCache = { mode -> controls.request(repo, SettingChange.Warming(mode)) },
            onDismiss = { sheet = null },
            notice = settingsNotice,
            purgeSummary = if (purgeEnabled) draftPurgeSummary else null,
            onOpenPurge = if (hasPurgeSupport) ({ sheet = "purge" }) else null,
        )
        "purge" -> PurgeSheet(
            state = purge,
            draftEnabled = purgeEnabled,
            draftPersonaId = selectedPersona?.id.orEmpty(),
            draftMode = purgeMode,
            canWrite = changeable, notice = settingsNotice,
            onToggle = { on -> applyPurge(on) },
            onSelectPersona = { id ->
                applyPurge(true, id, purgeMode)
                sheet = null
            },
            onSelectMode = { mode -> applyPurge(purgeEnabled, selectedPersona?.id, mode) },
            onDismiss = { sheet = null },
            midSession = !timeline?.turns.isNullOrEmpty() || runningNow,
        )
        "model" -> ModelSheet(
            models, changeable, loading = controls.loading, notice = settingsNotice,
            onRetry = { controls.request(repo) },
            onModel = { id ->
                controls.request(repo, SettingChange.Model(id))
                sheet = null
            },
            onDismiss = { sheet = null },
        )
        "thinking" -> ThinkingSheet(
            models?.thinking ?: timeline?.state?.thinking,
            models?.availableThinking ?: timeline?.state?.availableThinking.orEmpty(),
            changeable && models != null,
            notice = settingsNotice,
            onCommit = { level ->
                controls.request(repo, SettingChange.Thinking(level))
                sheet = null
            },
            onDismiss = { sheet = null },
        )
    }
}

/** Stateless session screen (screenshot tests drive it directly). */
@Composable
internal fun SessionContent(
    title: String,
    project: String,
    timeline: SessionTimeline?,
    connection: HostConnection.State,
    canWrite: Boolean,
    draft: TextFieldValue,
    onDraft: (TextFieldValue) -> Unit,
    notice: String?,
    toolsOn: Int,
    selectedModel: String? = null,
    selectedThinking: String? = null,
    savingSettings: Boolean = false,
    questions: QuestionBook = remember { QuestionBook() },
    pendingText: String? = null,
    attachments: List<Attachment> = emptyList(),
    onAttach: () -> Unit = {},
    onRemoveAttachment: (String) -> Unit = {},
    onRetryAttachment: (String) -> Unit = {},
    onReceiveUris: (List<Uri>) -> Unit = {},
    mermaid: MermaidSource?,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    openFailed: Boolean = false,
    onReload: () -> Unit = onRetry,
    onLoadOlder: suspend () -> Boolean,
    onSend: (String) -> Unit,
    onStop: () -> Unit,
    stopping: Boolean = false,
    onDequeue: () -> Unit = {},
    onEditQueued: ((Int) -> Unit)? = null,
    onRemoveQueued: ((Int) -> Unit)? = null,
    outbox: List<OutboxEntry> = emptyList(),
    onEditOutbox: ((String) -> Unit)? = null,
    onCancelOutbox: ((String) -> Unit)? = null,
    onRetryOutbox: ((String) -> Unit)? = null,
    sendingId: String? = null,
    onDismissNotice: () -> Unit = {},
    slashItems: List<SlashItem> = emptyList(),
    onSlashPick: (SlashItem) -> Unit = {},
    onCommands: () -> Unit = {},
    onFiles: () -> Unit = {},
    onRewind: (String) -> Unit = {},
    projectPath: String = "",
    stats: ContextStats? = null,
    usage: SessionUsage? = null,
    statsLoading: Boolean = false,
    statsFailed: Boolean = false,
    changingHistory: Boolean = false,
    onPanelOpened: () -> Unit = {},
    changes: ReviewDiffResult? = null,
    onReview: (ReviewTarget) -> Unit = {},
    branchCount: Int? = null,
    onBranches: () -> Unit = {},
    onFork: (String) -> Unit = {},
    onModel: () -> Unit,
    onThinkingSheet: () -> Unit = {},
    onTools: () -> Unit,
    onAnswer: (UiResponse) -> Unit,
    onSkip: (String) -> Unit,
    loadDetail: suspend (ToolStep) -> String?,
    listState: LazyListState = rememberLazyListState(),
    initialExpanded: Set<String> = emptySet(),
    purgeDraft: Boolean = false,
    purgeLabel: String? = null,
    onTogglePurge: (() -> Unit)? = null,
    onOpenPurge: (() -> Unit)? = null,
    lockedPersona: String? = null,
    activeSessions: List<SessionSummary> = emptyList(),
    onSwitchSession: ((String) -> Unit)? = null,
    parentSummary: SessionSummary? = null,
    onOpenParent: (() -> Unit)? = null,
    childSessions: List<SessionSummary> = emptyList(),
    onOpenSubagents: (() -> Unit)? = null,
    onOpenUsage: (() -> Unit)? = null,
    onOpenCanvas: (() -> Unit)? = null,
    onCanvasReference: ((CanvasQuote) -> Unit)? = null,
    linkHint: String? = null,
    incoming: @Composable () -> Unit = {},
) {
    val showIntermediateMessages = LocalUiPrefs.current?.showIntermediateMessages?.collectAsState()?.value ?: false
    val turns = timeline?.turns.orEmpty()
    val ready = connection is HostConnection.State.Ready
    val slots = remember(turns.size, pendingText != null) { ThreadSlots(turns.size, pendingText != null) }
    var outline by rememberSaveable { mutableStateOf(false) }
    var loadingOlder by remember { mutableStateOf(false) }
    val firstAnchor = turns.firstOrNull()?.anchor
    var olderFailed by remember(firstAnchor, ready) { mutableStateOf(false) }
    val state = timeline?.state
    val running = state?.running == true || turns.lastOrNull()?.running == true
    val expanded = rememberSaveable(saver = listSaver(
        save = { it.keys.toList().takeLast(32) },
        restore = { ids -> mutableStateMapOf<String, Boolean>().apply { ids.forEach { put(it, true) } } },
    )) { mutableStateMapOf<String, Boolean>().apply { initialExpanded.forEach { put(it, true) } } }
    val now = useTicker(running)
    val scope = rememberCoroutineScope()
    // Save stable ids, never full turns or tool output. On rotate, resolve against the live timeline.
    var logTurn by rememberSaveable { mutableStateOf<String?>(null) }
    var detailTurn by rememberSaveable { mutableStateOf<String?>(null) }
    var detailStep by rememberSaveable { mutableStateOf<String?>(null) }
    var messagePart by rememberSaveable { mutableStateOf(MessagePart.User) }
    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    var acting by rememberSaveable { mutableStateOf<String?>(null) }
    val requests = remember(timeline?.pendingUi) { timeline?.pendingUi.orEmpty().filterNot { it is UiNotify } }
    LaunchedEffect(requests, timeline != null) { if (timeline != null) questions.retain(requests) }
    val question = if (canWrite) requests.firstOrNull { it.id !in questions.deferred } else null
    val offset = remember { java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()).toLong() }
    val reviewNow by androidx.compose.runtime.rememberUpdatedState(onReview)
    // One instance for the screen's lifetime: a fresh object per recomposition would defeat skipping on every turn.
    val callbacks = remember {
        TurnCallbacks(
            onToggle = { id -> if (expanded[id] == true) expanded.remove(id) else expanded[id] = true },
            onActivity = { id -> logTurn = id },
            onStep = { turn, step ->
                detailTurn = turn.id
                detailStep = step.id
            },
            // A file under the answer opens this turn's change to it (review, comment).
            onFile = { turn, path -> reviewNow(ReviewTarget("turn", turn.id, path)) },
            onOpen = { turn, part -> messagePart = part; viewing = turn.id },
            onActions = { turn, part -> messagePart = part; acting = turn.id },
            onCanvas = onCanvasReference,
        )
    }
    // Only prewarm a small window near the reader. Appending a partial token must not
    // rescan the entire session or evict frequently-read answers from MarkdownCache.
    LaunchedEffect(listState, firstAnchor, turns.size, turns.lastOrNull()?.status, slots) {
        snapshotFlow { slots.index(listState.firstVisibleItemIndex) / 6 }.collectLatest { window ->
            withContext(Dispatchers.Default) {
                for (i in (window * 6 - 6).coerceAtLeast(0) until minOf(turns.size, window * 6 + 6)) {
                    ensureActive()
                    if (!turns[i].running) MarkdownCache.prewarm(turns[i].answer)
                }
            }
        }
    }
    val atBottom by remember(listState) { derivedStateOf { listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset < 40 } }
    fun loadOlder() {
        if (!ready || loadingOlder || timeline?.hasOlder != true) return
        loadingOlder = true
        olderFailed = false
        scope.launch {
            try { olderFailed = !onLoadOlder() } finally { loadingOlder = false }
        }
    }
    LaunchedEffect(listState, timeline?.hasOlder, firstAnchor, ready) {
        if (timeline?.hasOlder != true || !ready) return@LaunchedEffect
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.any { it.key == "older" } }
            .collect { if (it && !olderFailed) loadOlder() }
    }
    fun jumpToTurn(index: Int) { scope.launch { slots.reveal(index, listState) } }
    if (outline) ThreadOutline(
        turns, turns.getOrNull(slots.index(listState.firstVisibleItemIndex))?.id,
        timeline?.hasOlder == true, loadingOlder, olderFailed, ready, ::loadOlder,
        onJump = { id -> outline = false; jumpToTurn(turns.indexOfFirst { it.id == id }) },
        onDismiss = { outline = false },
    )

    val density = LocalDensity.current
    val still = reducedMotion()
    var panelOpen by rememberSaveable { mutableStateOf(false) }
    val panel = remember { Animatable(if (panelOpen) 1f else 0f) }
    val panelVisible by remember { derivedStateOf { panel.targetValue > 0f || panel.value > 0.001f } }
    val panelRequest by androidx.compose.runtime.rememberUpdatedState(onPanelOpened)
    val panelFocus = androidx.compose.ui.platform.LocalFocusManager.current
    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
    // A landscape IME can leave just 108 dp. Keep the editor and controls in the same
    // composition slot, and reclaim nonessential chrome before measuring the composer.
    val typing = WindowInsets.ime.getBottom(density) > 0
    val compactTyping = typing && maxHeight < 196.dp
    val showContext = maxHeight >= 258.dp
    val showHeader = !compactTyping && maxHeight >= 128.dp
    val contextHeight = (maxHeight - if (canWrite) 206.dp else 128.dp).coerceIn(0.dp, maxHeight * .4f)
    val labelCanvas = maxWidth >= 355.dp && density.fontScale <= 1.25f
    val panelWidth = minOf(maxWidth - 42.dp, 408.dp).coerceAtLeast(1.dp)
    val panelPx = with(density) { panelWidth.toPx() }
    fun settlePanel(velocity: Float) {
        val target = when {
            velocity < -700f -> 1f
            velocity > 700f -> 0f
            else -> if (panel.value > 0.5f) 1f else 0f
        }
        panelOpen = target == 1f
        if (panelOpen) panelFocus.clearFocus()
        scope.launch {
            if (still) panel.snapTo(target)
            else panel.animateTo(
                target,
                spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 500f),
                initialVelocity = (-velocity / panelPx).coerceIn(-8f, 8f),
            )
        }
    }
    val dragState = rememberDraggableState { delta -> scope.launch { panel.snapTo((panel.value - delta / panelPx).coerceIn(0f, 1f)) } }
    LaunchedEffect(panelOpen, ready) { if (panelOpen && ready) panelRequest() }
    BackHandler(enabled = panelVisible) { settlePanel(1000f) }
    var todoOpen by rememberSaveable(timeline?.sessionKey) { mutableStateOf(false) }
    val todo = state?.todo?.takeIf { it.items.isNotEmpty() }
    LaunchedEffect(todo == null, question?.id) {
        if (question != null || timeline != null && todo == null) todoOpen = false
    }
    val (statusColor, statusText) = when {
        !ready -> Pi.c.fg3 to stringResource(R.string.inbox_offline)
        openFailed -> Pi.c.warn to stringResource(R.string.chat_session_load_failed)
        timeline == null -> Pi.c.fg3 to stringResource(R.string.chat_session_loading)
        requests.isNotEmpty() -> Pi.c.warn to stringResource(R.string.status_needs)
        running -> Pi.c.blue to stringResource(R.string.status_running)
        turns.lastOrNull()?.error != null -> Pi.c.warn to stringResource(R.string.status_failed)
        turns.isEmpty() -> Pi.c.fg3 to stringResource(R.string.thread_new)
        else -> Pi.c.fg3 to stringResource(R.string.status_idle)
    }
    // Swipe left anywhere (not from the edges: those are system back) pulls the panel in; right closes it.
    Column(Modifier.fillMaxSize().background(Pi.c.bg).draggable(dragState, Orientation.Horizontal, enabled = question == null, onDragStopped = { v -> settlePanel(v) })) {
        if (showHeader) TopBar(
            title = title,
            subtitle = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Dot(statusColor, 6.dp)
                    Spacer(Modifier.width(6.dp))
                    val personaShort = lockedPersona?.substringBefore(" · ")?.takeIf { it.isNotBlank() }
                    Text(listOfNotNull(linkHint ?: statusText, project.takeIf { it.isNotEmpty() }, personaShort).joinToString(" · "),
                        style = Pi.t.meta, color = if (linkHint != null) Pi.c.fg2 else statusColor,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            },
            onBack = onBack,
            backLabel = stringResource(R.string.back),
            onTitle = if (turns.isEmpty()) null else ({ outline = true }),
            titleActionLabel = stringResource(R.string.thread_anchor),
        ) {
            if (onOpenCanvas != null) {
                if (labelCanvas) {
                    QuietButton(stringResource(R.string.canvas_open), onOpenCanvas, color = Pi.c.blue, icon = PiIcons.Board)
                } else IconAction(PiIcons.Board, stringResource(R.string.canvas_open), onOpenCanvas, tint = Pi.c.blue)
            }
            IconAction(PiIcons.More, stringResource(R.string.panel_title), { settlePanel(-1000f) })
        }
        if (showContext) Column(Modifier.heightIn(max = contextHeight).verticalScroll(rememberScrollState())) {
            notice?.let { Banner(it, stringResource(R.string.close), onDismissNotice) }
            ConnectionBanner(connection, onRetry)
            incoming()
            if (openFailed && ready && turns.isNotEmpty()) Banner(stringResource(R.string.thread_partial), stringResource(R.string.conn_retry), onReload)
            if (parentSummary != null && onOpenParent != null) {
                Row(
                    Modifier.fillMaxWidth().background(Pi.c.surface).heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onOpenParent).padding(horizontal = 16.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    PiIcon(PiIcons.ChevronLeft, Pi.c.fg3, 13.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(
                        stringResource(R.string.subagent_parent_bar, parentSummary.title.ifEmpty { stringResource(R.string.session_untitled) }),
                        style = Pi.t.meta.copy(color = Pi.c.fg2),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Hairline()
            }
            if (childSessions.isNotEmpty() && onOpenSubagents != null) {
                val childRunning = childSessions.count { it.status == "running" }
                Row(
                    Modifier.fillMaxWidth().background(Pi.c.surface).heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onOpenSubagents).padding(horizontal = 16.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (childRunning > 0) Spinner(Pi.c.blue, 12.dp) else PiIcon(PiIcons.Branch, Pi.c.fg3, 13.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(
                        if (childRunning > 0) stringResource(R.string.subagents_running, childSessions.size, childRunning)
                        else stringResource(R.string.subagents_count, childSessions.size),
                        style = Pi.t.meta.copy(color = if (childRunning > 0) Pi.c.fg else Pi.c.fg2),
                        modifier = Modifier.weight(1f),
                    )
                    PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 13.dp)
                }
                Hairline()
            }
            if (!canWrite) Banner(stringResource(R.string.readonly))
        }

        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (turns.isEmpty() && pendingText == null && question == null) {
                ThreadStart(ready, timeline != null, openFailed && ready, canWrite, running, onReload, onOpenCanvas, onFiles)
            }
            val reversed = remember(turns) { turns.asReversed() }
            if (turns.isNotEmpty() || pendingText != null) LazyColumn(state = listState, reverseLayout = true, modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(28.dp)) {
                item("pad-bottom") { Spacer(Modifier.height(4.dp)) }
                pendingText?.let { text -> item("pending-send", contentType = "pending") { PendingBubble(text) } }
                itemsIndexed(reversed, key = { _, t -> t.id }, contentType = { _, t -> if (t.running) "live" else "turn" }) { ri, t ->
                    val i = turns.size - 1 - ri
                    val prev = turns.getOrNull(i - 1)
                    val divider = t.startedAt?.takeIf { TimeDividers.showDivider(prev?.startedAt, it, offset) }
                    // Only the running turn reads the ticking clock; settled turns keep skipping.
                    TurnItem(t, expanded[t.id] == true, divider, if (t.running) now else 0L, mermaid, callbacks, showIntermediateMessages)
                }
                if (timeline?.hasOlder == true) {
                    item("older") {
                        OlderTurns(loadingOlder, olderFailed, ready, ::loadOlder)
                    }
                }
                item("pad-top") { Spacer(Modifier.height(12.dp)) }
            }

            val marks = remember(turns.size, firstAnchor, turns.lastOrNull()?.id, turns.lastOrNull()?.user?.text) {
                turns.mapIndexedNotNull { i, t ->
                    t.user.text.takeIf { it.isNotBlank() }?.let { ScrubMark(i,
                        dev.pi.remote.app.ui.inbox.compactPreview(threadPrompt(it)).take(80), t.startedAt) }
                }
            }
            val active by remember(marks, slots, listState) {
                derivedStateOf {
                    val bottomTurn = slots.index(listState.firstVisibleItemIndex)
                    marks.indexOfLast { it.turnIndex <= bottomTurn }.coerceAtLeast(0)
                }
            }
            ScrubberRail(marks, active, onJump = ::jumpToTurn,
                modifier = Modifier.align(Alignment.CenterEnd).padding(vertical = 12.dp))

            if (!atBottom && turns.isNotEmpty() && !todoOpen) {
                Box(
                    Modifier.align(Alignment.BottomEnd).padding(end = 18.dp, bottom = 10.dp).size(48.dp).clip(CircleShape).background(Pi.c.bg).border(1.dp, Pi.c.line, CircleShape)
                        .clickable(role = Role.Button) { scope.launch { if (still || listState.firstVisibleItemIndex > 8) listState.scrollToItem(0) else listState.animateScrollToItem(0) } },
                    contentAlignment = Alignment.Center,
                ) { PiIcon(PiIcons.ArrowDown, Pi.c.fg2, 16.dp, contentDescription = stringResource(R.string.jump_latest)) }
            }
        }

        if (question == null && todo != null) {
            if (showContext) TodoTray(todo) { panelFocus.clearFocus(); todoOpen = true }
            if (todoOpen) TodoList(todo, onDismiss = { todoOpen = false })
        }
        if (question != null) {
            androidx.compose.runtime.key(question.id) {
                QuestionCard(
                    question, questions.draft(question), enabled = ready && questions.busy == null,
                    busy = questions.busy == question.id, error = questions.error?.takeIf { it.first == question.id }?.second,
                    onAnswer = onAnswer, onSkip = { onSkip(question.id) }, onLater = { questions.later(question.id) },
                )
            }
        } else if (canWrite) {
            if (showContext && requests.isNotEmpty()) {
                Banner(stringResource(R.string.thread_pending, requests.size), stringResource(R.string.thread_answer), questions::resume)
            }
            Composer(
                text = draft,
                onText = onDraft,
                running = running,
                enabled = canWrite && ready && questions.busy == null && !savingSettings && !changingHistory,
                editable = canWrite && questions.busy == null && !changingHistory,
                modelLabel = (selectedModel ?: state?.model)?.substringAfter('/')?.ifEmpty { null } ?: stringResource(R.string.model),
                thinkingLabel = thinkingLabel(selectedThinking ?: state?.thinking),
                onThinking = onThinkingSheet,
                toolsOn = toolsOn,
                queue = state?.queue,
                onSend = onSend,
                onStop = onStop,
                stopping = stopping,
                onDequeue = onDequeue,
                slashItems = slashItems,
                onSlashPick = onSlashPick,
                onCommands = onCommands,
                onFiles = onFiles,
                onModel = onModel,
                onTools = onTools,
                attachments = attachments,
                onAttach = onAttach,
                onRemoveAttachment = onRemoveAttachment,
                onRetryAttachment = onRetryAttachment,
                onReceiveUris = onReceiveUris,
                purgeDraft = purgeDraft,
                purgeLabel = purgeLabel,
                onTogglePurge = onTogglePurge,
                onOpenPurge = onOpenPurge,
                onEditQueued = onEditQueued,
                onRemoveQueued = onRemoveQueued,
                outbox = outbox,
                onEditOutbox = onEditOutbox,
                onCancelOutbox = onCancelOutbox,
                onRetryOutbox = onRetryOutbox,
                sendingId = sendingId,
                canQueueOffline = !ready && !running,
            )
        }
    }


    if (panelVisible) {
        val facts = remember(title, projectPath, project, statusText, statusColor, timeline, toolsOn, lockedPersona, selectedModel, selectedThinking) {
            sessionFacts(title, projectPath.ifEmpty { project }, statusText, statusColor, timeline, toolsOn, lockedPersona)
                .copy(model = selectedModel ?: state?.model, thinking = selectedThinking ?: state?.thinking)
        }
        SessionPanel(
            progress = { panel.value },
            width = panelWidth,
            facts = facts,
            connected = ready,
            statsFailed = statsFailed,
            refresh = onPanelOpened,
            onCanvas = onOpenCanvas,
            onFiles = onFiles,
            stats = stats,
            usage = usage,
            onOpenUsage = onOpenUsage,
            statsLoading = statsLoading,
            onClose = { settlePanel(1000f) },
            changes = changes,
            branchCount = branchCount,
            activeSessions = activeSessions,
            onSwitchSession = onSwitchSession,
            onBranches = {
                settlePanel(1000f)
                onBranches()
            },
            onChanges = {
                settlePanel(1000f)
                onReview(ReviewTarget("git", turns.lastOrNull()?.id))
            },
            modifier = Modifier.draggable(dragState, Orientation.Horizontal, onDragStopped = { v -> settlePanel(v) }),
        )
    }
    }

    val part = messagePart
    acting?.let { id ->
        turns.firstOrNull { it.id == id }?.let { t ->
            MessageActionsSheet(
                t, part, canEdit = canWrite,
                onFullscreen = {
                    acting = null
                    viewing = id
                },
                onEdit = { text ->
                    val merged = restoreBeforeDraft(listOf(text), draft.text)
                    onDraft(TextFieldValue(merged, androidx.compose.ui.text.TextRange(merged.length)))
                },
                onDismiss = { acting = null },
                // Saved turns only, and never under a running agent.
                rewindLater = turns.indexOf(t).takeIf { canWrite && ready && !running && !changingHistory && !t.anchor.startsWith("live:") }?.let { turns.size - 1 - it },
                onRewind = { onRewind(t.anchor) },
                onFork = if (part == MessagePart.User && canWrite && ready && !running && !changingHistory && !t.anchor.startsWith("live:")) ({ onFork(t.anchor) }) else null,
            )
        } ?: LaunchedEffect(timeline != null, id) { if (timeline != null) acting = null }
    }
    viewing?.let { id ->
        turns.firstOrNull { it.id == id }?.let { t ->
            MessageViewer(t, part, mermaid, onDismiss = { viewing = null }, onCanvas = onCanvasReference)
        } ?: LaunchedEffect(timeline != null, id) { if (timeline != null) viewing = null }
    }
    logTurn?.let { id ->
        turns.firstOrNull { it.id == id }?.let { ActivityLog(it, ready, loadDetail) { logTurn = null } }
            ?: LaunchedEffect(timeline != null, id) { if (timeline != null) logTurn = null }
    }
    detailTurn?.let { id ->
        val source = turns.firstOrNull { it.id == id }?.steps
        val steps = remember(source) { source.orEmpty().filterIsInstance<ToolStep>() }
        val start = steps.indexOfFirst { it.id == detailStep }
        if (start >= 0) {
            ToolDetails(steps, start, ready, loadDetail, onDismiss = { detailTurn = null }, onSelect = { detailStep = it.id })
        } else LaunchedEffect(timeline != null, id) { if (timeline != null) detailTurn = null }
    }
}
