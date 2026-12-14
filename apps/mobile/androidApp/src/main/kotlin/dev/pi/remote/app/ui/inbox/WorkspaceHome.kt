package dev.pi.remote.app.ui.inbox

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.CanvasReading
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.SectionLabel
import dev.pi.remote.app.ui.hosts.PairingArt
import dev.pi.remote.app.ui.useTicker

/** The large-screen detail area stays useful without silently marking a conversation as read. */
@Composable
internal fun WorkspaceHome(repo: RemoteRepository, onOpen: (String) -> Unit, onCanvas: (String) -> Unit) {
    val host by repo.active.collectAsState()
    val inbox by repo.inbox.collectAsState()
    val waiting by repo.canvasOutbox.collectAsState()
    val id = host?.hostId
    val now = useTicker(true, 60_000)
    val index = remember(inbox) { InboxIndex(inbox, emptySet(), emptyMap()) }
    val keys = remember(index) { index.sessions.mapTo(mutableSetOf()) { it.sessionKey } }
    var readings by remember(id) { mutableStateOf<Map<String, CanvasReading>>(emptyMap()) }
    LaunchedEffect(id, keys, waiting.isEmpty()) {
        if (id != null) readings = repo.recentReadings(id, keys)
    }
    val boards = remember(index, readings, waiting) {
        canvasEntries(index, readings, waiting.mapTo(mutableSetOf()) { it.sessionKey },
            waiting.filter { it.needsRecovery }.mapTo(mutableSetOf()) { it.sessionKey }, null, "")
            .filter { it.pending || it.reading != null }.take(3)
    }
    val tasks = index.sessions.filter { it.status == "needsInput" || it.status == "running" }
        .sortedByDescending { it.status == "needsInput" }.take(3)
    val empty = boards.isEmpty() && tasks.isEmpty()
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 590.dp).verticalScroll(rememberScrollState())
            .padding(horizontal = 36.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (empty || tasks.isEmpty() && boards.size == 1) {
                PairingArt(Modifier.widthIn(max = if (empty) 338.dp else 210.dp).fillMaxWidth())
            }
            Text(stringResource(R.string.workspace_work), style = Pi.t.heading, color = Pi.c.fg, textAlign = TextAlign.Center)
            Text(stringResource(R.string.workspace_work_detail), style = Pi.t.body, color = Pi.c.fg2,
                textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 350.dp).padding(bottom = 12.dp))
            if (tasks.isNotEmpty()) {
                for (session in tasks) {
                    val needs = session.status == "needsInput"
                    OptionAction(
                        if (needs) PiIcons.Question else PiIcons.Loader,
                        session.title.ifBlank { stringResource(R.string.session_untitled) },
                        { onOpen(session.sessionKey) }, Modifier.padding(horizontal = 18.dp),
                        description = stringResource(if (needs) R.string.workspace_next else R.string.workspace_progress),
                        navigate = true, tint = if (needs) Pi.c.warn else Pi.c.blue,
                    )
                }
            }
            if (boards.isNotEmpty()) {
                Column {
                    SectionLabel(stringResource(R.string.workspace_recent))
                    Hairline(Modifier.padding(horizontal = 18.dp))
                    for (row in boards) {
                        CanvasInboxRow(row, index.projectName(row.session.projectId), now, onCanvas)
                        Hairline(Modifier.padding(horizontal = 18.dp))
                    }
                }
            }
        }
    }
}
