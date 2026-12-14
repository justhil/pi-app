package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.formatAgo
import dev.pi.remote.app.ui.inbox.compactPreview
import dev.pi.remote.protocol.BranchInfo

internal fun visibleBranches(branches: List<BranchInfo>, query: String): List<BranchInfo> {
    val term = query.trim()
    return branches.filter { b ->
        term.isEmpty() || b.title.contains(term, true) || b.reply.orEmpty().contains(term, true) ||
            b.divergedAt.orEmpty().contains(term, true)
    }.sortedByDescending { it.current }
}

@Composable
internal fun BranchSheet(
    branches: List<BranchInfo>?, failed: Boolean, write: Boolean, connected: Boolean, running: Boolean,
    busy: Boolean, hasQueue: Boolean, switchFailed: Boolean,
    onRetry: () -> Unit, onSwitch: (String) -> Unit, onDismiss: () -> Unit,
) {
    var confirming by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    val chosen = branches?.firstOrNull { it.leafId == confirming && !it.current }
    val reason = when {
        !write -> R.string.readonly
        !connected -> R.string.inspect_unavailable
        running -> R.string.branches_running
        else -> null
    }
    val rows = remember(branches, query) { visibleBranches(branches.orEmpty(), query) }
    PiSheet({ if (chosen != null && !busy) confirming = null else onDismiss() }) {
        val focus = LocalFocusManager.current
        Column(Modifier.fillMaxWidth().padding(bottom = 14.dp)) {
            if (chosen != null) {
                Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SheetTitle(stringResource(R.string.inspect_branch_title))
                    BranchRow(chosen, false) {}
                    Text(stringResource(R.string.branches_switch_hint), style = Pi.t.secondary, color = Pi.c.fg2)
                    if (hasQueue) Text(stringResource(R.string.inspect_queued), style = Pi.t.secondary, color = Pi.c.warn)
                    if (reason != null) Text(stringResource(reason), style = Pi.t.secondary, color = Pi.c.warn)
                    if (switchFailed) {
                        Text(stringResource(R.string.inspect_switch), style = Pi.t.secondary, color = Pi.c.warn)
                        QuietButton(stringResource(R.string.reader_refresh), { confirming = null; onRetry() }, color = Pi.c.blue)
                    } else PrimaryButton(
                        stringResource(if (busy) R.string.inspect_busy else R.string.inspect_branch_apply),
                        { onSwitch(chosen.leafId) }, Modifier.fillMaxWidth(), enabled = reason == null && !busy,
                    )
                    QuietButton(stringResource(R.string.cancel), { confirming = null }, Modifier.align(Alignment.CenterHorizontally),
                        enabled = !busy)
                }
            } else {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.inspect_title), style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
                    IconAction(PiIcons.Refresh, stringResource(R.string.reader_refresh), onRetry, enabled = connected && !busy)
                }
                if (branches != null && (branches.size > 6 || query.isNotEmpty())) {
                    SearchInput(query, { query = it }, stringResource(R.string.inspect_search),
                        Modifier.padding(horizontal = 18.dp, vertical = 6.dp))
                }
                if (reason != null) Banner(stringResource(reason))
                when {
                    failed -> Banner(stringResource(R.string.branches_failed), stringResource(R.string.conn_retry), onRetry)
                    branches == null && connected -> Box(Modifier.fillMaxWidth().padding(30.dp), contentAlignment = Alignment.Center) { Spinner() }
                    branches == null -> Unit
                    rows.isEmpty() -> Text(stringResource(if (query.isBlank()) R.string.inspect_preview else R.string.inspect_none),
                        style = Pi.t.body, color = Pi.c.fg2, modifier = Modifier.padding(20.dp))
                    else -> LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(rows, key = { it.leafId }) { b ->
                            BranchRow(b, reason == null && !busy && !b.current) {
                                focus.clearFocus()
                                confirming = b.leafId
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BranchRow(b: BranchInfo, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (b.current) Pi.c.surface else Pi.c.bg)
            .then(if (enabled) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .heightIn(min = 64.dp).padding(12.dp),
        verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        PiIcon(if (b.current) PiIcons.Check else PiIcons.Branch, if (b.current) Pi.c.blue else Pi.c.fg2, 16.dp,
            Modifier.padding(top = 3.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val meta = listOfNotNull(
                if (b.current) stringResource(R.string.branches_current) else null,
                pluralStringResource(R.plurals.branches_turns, b.turns, b.turns), b.updatedAt?.let { formatAgo(it) },
            ).joinToString(" · ")
            Text(meta, style = Pi.t.meta, color = if (b.current) Pi.c.blue else Pi.c.fg2)
            Text(compactPreview(b.title).ifBlank { stringResource(R.string.session_untitled) },
                style = Pi.t.bodyMedium, color = Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis)
            b.reply?.let { Text(compactPreview(it), style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 2, overflow = TextOverflow.Ellipsis) }
            b.divergedAt?.let { Text(stringResource(R.string.branches_diverged, compactPreview(it)), style = Pi.t.meta,
                color = Pi.c.fg2, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        }
        if (enabled) PiIcon(PiIcons.ChevronRight, Pi.c.fg2, 16.dp)
    }
}
