package dev.pi.remote.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.net.HostConnection
import dev.pi.remote.R
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.SharedContent
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons

/** The destination is always visible before transfer. Opening a conversation only shows this bar. */
@Composable
internal fun IncomingShare(
    repo: RemoteRepository,
    host: String? = null,
    destination: String? = null,
    currentBoard: Boolean = false,
    onDraft: ((String) -> Unit)? = null,
    onImport: ((share: SharedContent, separate: Boolean) -> Unit)? = null,
    onSwitch: (() -> Unit)? = null,
) {
    val waiting by repo.shares.waiting.collectAsState()
    val copying by repo.shares.preparing.collectAsState()
    val item = waiting.firstOrNull()
    if (item == null) {
        if (copying > 0) Banner(stringResource(R.string.incoming_copying))
        return
    }
    val active by repo.active.collectAsState()
    val connection by repo.connection.collectAsState()
    val enabled = host != null && host == active?.hostId && repo.canWrite
    val online = connection is HostConnection.State.Ready
    val board = onImport != null
    val file = item.boardFile
    var expanded by rememberSaveable(item.id, host, destination) { mutableStateOf(false) }
    val summary = when {
        item.empty -> stringResource(R.string.incoming_unsupported)
        waiting.size > 1 -> stringResource(R.string.incoming_count, waiting.size)
        destination == null -> stringResource(R.string.incoming_waiting)
        item.files.size > 1 -> stringResource(R.string.chat_chip_files, item.files.size)
        item.files.isNotEmpty() -> stringResource(R.string.incoming_received_file, item.files.first().name)
        else -> stringResource(R.string.incoming_text)
    }
    Row(
        Modifier.fillMaxWidth().background(Pi.c.blue.copy(alpha = .09f))
            .clickable(role = Role.Button) { expanded = true }
            .heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        PiIcon(PiIcons.Share, Pi.c.blue, 16.dp)
        Text(summary, style = Pi.t.secondary, color = Pi.c.fg, modifier = Modifier.weight(1f),
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(stringResource(R.string.incoming_view), style = Pi.t.secondary, color = Pi.c.blue)
    }
    if (!expanded) return
    PiSheet({ expanded = false }) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.incoming_received), style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
                IconAction(PiIcons.X, stringResource(R.string.close), { expanded = false })
            }
            if (item.text.isNotBlank()) Text(item.text.take(1024), style = Pi.t.body, color = Pi.c.fg, maxLines = 5, overflow = TextOverflow.Ellipsis)
            item.files.forEach { part ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    PiIcon(if (part.picture) PiIcons.Image else PiIcons.File, Pi.c.fg2, 18.dp)
                    Text(part.name, style = Pi.t.body, color = Pi.c.fg, modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text("${(part.size + 1023) / 1024} KB", style = Pi.t.meta, color = Pi.c.fg2)
                }
            }
            if (item.skipped > 0) Text(stringResource(R.string.incoming_skipped, item.skipped), color = Pi.c.warn, style = Pi.t.secondary)
            Hairline()
            if (destination != null) {
                Text("${active?.hostName.orEmpty()} · $destination", style = Pi.t.bodyMedium, color = Pi.c.fg)
            }
            val explanation = when {
                item.empty -> R.string.incoming_unsupported
                destination == null -> R.string.incoming_choose
                !enabled -> R.string.readonly
                !online && item.files.isNotEmpty() -> R.string.incoming_offline
                board && file != null -> R.string.incoming_board_warning
                !item.draftAllowed -> R.string.incoming_oversized
                item.files.isEmpty() -> R.string.incoming_draft_only
                else -> R.string.incoming_chat_warning
            }
            Text(stringResource(explanation), color = Pi.c.fg2, style = Pi.t.secondary)
            if (!item.empty && enabled) {
                if (onDraft != null && item.draftAllowed) {
                    PrimaryButton(stringResource(R.string.incoming_to_draft), { expanded = false; onDraft(item.id) },
                        Modifier.fillMaxWidth(), enabled = item.files.isEmpty() || online)
                }
                if (file != null && onImport != null) {
                    PrimaryButton(stringResource(if (currentBoard) R.string.incoming_to_board else R.string.incoming_new_board),
                        { expanded = false; onImport(item, !currentBoard) }, Modifier.fillMaxWidth(), enabled = online)
                    if (currentBoard) OptionAction(PiIcons.Plus, stringResource(R.string.incoming_new_board),
                        { expanded = false; onImport(item, true) }, enabled = online)
                }
                if (onSwitch != null && (if (board) item.draftAllowed else file != null)) {
                    OptionAction(if (board) PiIcons.Question else PiIcons.Board,
                        stringResource(if (board) R.string.incoming_other_chat else R.string.incoming_other_board),
                        { expanded = false; onSwitch() }, navigate = true)
                }
            }
            QuietButton(stringResource(R.string.share_discard), { expanded = false; repo.shares.take(item.id) },
                Modifier.align(Alignment.CenterHorizontally), color = Pi.c.bad)
        }
    }
}
