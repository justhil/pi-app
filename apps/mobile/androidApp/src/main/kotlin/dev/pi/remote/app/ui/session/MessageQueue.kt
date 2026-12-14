package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.DeliveryIssue
import dev.pi.remote.app.data.OutboxEntry
import dev.pi.remote.app.data.body
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.ConfirmActionContent
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.protocol.PromptQueue

/** The bar always uses a single line. A long offline queue must never push the input off screen. */
@Composable
internal fun MessageQueue(
    local: List<OutboxEntry>, queue: PromptQueue?, sendingId: String?, enabled: Boolean, online: Boolean,
    onEdit: ((String) -> Unit)?, onRemove: ((String) -> Unit)?, onRetry: ((String) -> Unit)?,
    onDequeue: () -> Unit, onEditOne: ((Int) -> Unit)?, onRemoveOne: ((Int) -> Unit)?,
) {
    val remote = queue?.let { it.steering + it.followUp }.orEmpty()
    if (local.isEmpty() && remote.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    var dropping by remember(local, queue, sendingId) { mutableStateOf<(() -> Unit)?>(null) }
    val issue = local.firstNotNullOfOrNull { it.issue }
    val sending = sendingId != null && local.any { it.id == sendingId }
    val color = when {
        issue != null -> Pi.c.bad
        local.isNotEmpty() && !online -> Pi.c.warn
        else -> Pi.c.blue
    }
    val title = when {
        issue == DeliveryIssue.CANVAS_CHANGED -> stringResource(R.string.chat_board_stale)
        issue == DeliveryIssue.UNCERTAIN -> stringResource(R.string.chat_uncertain)
        issue != null -> stringResource(R.string.chat_rejected)
        sending -> stringResource(R.string.sending)
        local.isNotEmpty() && !online -> stringResource(R.string.chat_offline_queue)
        else -> stringResource(R.string.chat_queued, local.size + remote.size)
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp))
            .clickable(role = Role.Button) { open = true }.padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (sending && issue == null) Spinner(color) else PiIcon(if (issue == null) PiIcons.Queue else PiIcons.Alert, color, 16.dp)
        Text(title, color = color, style = Pi.t.secondary, maxLines = 1)
        val sample = local.firstOrNull()?.let { row -> row.body().ifBlank { row.files.joinToString { it.name } } }
            ?: threadPrompt(remote.firstOrNull().orEmpty())
        Text(sample.take(160).replace('\n', ' '), style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 16.dp)
    }
    if (!open) return
    PiSheet({ open = false; dropping = null }) {
        val confirm = dropping
        if (confirm != null) {
            ConfirmActionContent(stringResource(R.string.chat_remove_title), stringResource(R.string.chat_remove_body),
                stringResource(R.string.chat_remove_confirm), { dropping = null; confirm() }, { dropping = null })
        } else Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 16.dp)) {
            SheetTitle(stringResource(R.string.chat_queue))
            LazyColumn(Modifier.weight(1f, fill = false)) {
                if (local.isNotEmpty()) item("local") {
                    Text(stringResource(R.string.chat_outbox), style = Pi.t.secondary, color = Pi.c.fg2)
                }
                itemsIndexed(local, key = { _, row -> row.id }) { index, row ->
                    val inFlight = row.id == sendingId
                    val detail = when {
                        row.issue == DeliveryIssue.CANVAS_CHANGED -> R.string.chat_board_stale_detail
                        row.issue == DeliveryIssue.REJECTED -> R.string.chat_rejected_desc
                        row.issue == DeliveryIssue.UNCERTAIN -> R.string.chat_uncertain_desc
                        inFlight -> R.string.sending
                        index > 0 && local.take(index).any { it.issue != null } -> R.string.chat_queue_held
                        else -> R.string.chat_offline_queue
                    }
                    Column(Modifier.padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        val body = listOf(row.body(), row.files.joinToString(" · ") { it.name }).filter { it.isNotBlank() }.joinToString("\n")
                        Text(body, color = Pi.c.fg, style = Pi.t.body, maxLines = 5, overflow = TextOverflow.Ellipsis)
                        Text(stringResource(detail), color = if (row.issue == null) Pi.c.fg2 else Pi.c.bad, style = Pi.t.secondary)
                        if (!inFlight && row.canvasBoardId != null) {
                            Text(stringResource(R.string.chat_board_edit), color = Pi.c.fg2, style = Pi.t.meta)
                        }
                        if (!inFlight) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            if (onEdit != null) IconAction(PiIcons.Pencil, stringResource(R.string.chat_edit),
                                { onEdit(row.id); open = false }, enabled = enabled)
                            if (onRemove != null) IconAction(PiIcons.Trash, stringResource(R.string.queue_remove_one),
                                { dropping = { onRemove(row.id) } }, enabled = enabled)
                            if (row.issue != null && onRetry != null) QuietButton(stringResource(R.string.chat_retry),
                                { onRetry(row.id) }, color = Pi.c.blue, enabled = enabled && online)
                        }
                        Hairline()
                    }
                }
                if (remote.isNotEmpty()) item("remote") {
                    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.chat_desktop_queue, remote.size), style = Pi.t.secondary, color = Pi.c.fg2,
                            modifier = Modifier.weight(1f))
                        QuietButton(stringResource(R.string.queue_restore), { open = false; onDequeue() },
                            enabled = enabled && online, color = Pi.c.blue)
                    }
                }
                itemsIndexed(remote) { index, message ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            val steer = index < (queue?.steering?.size ?: 0)
                            Text(stringResource(if (steer) R.string.chat_now else R.string.chat_later), style = Pi.t.meta, color = Pi.c.blue)
                            Text(message, style = Pi.t.body, color = Pi.c.fg, maxLines = 5, overflow = TextOverflow.Ellipsis)
                        }
                        if (onEditOne != null) IconAction(PiIcons.Pencil, stringResource(R.string.chat_edit),
                            { open = false; onEditOne(index) }, enabled = enabled && online)
                        if (onRemoveOne != null) IconAction(PiIcons.Trash, stringResource(R.string.queue_remove_one),
                            { dropping = { onRemoveOne(index) } }, enabled = enabled && online)
                    }
                    Hairline()
                }
            }
        }
    }
}
