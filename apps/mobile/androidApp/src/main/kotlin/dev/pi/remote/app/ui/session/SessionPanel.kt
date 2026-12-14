package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Dot
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.copyText
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.piui.uibColor
import dev.pi.remote.protocol.ContextStats
import dev.pi.remote.protocol.ReviewDiffResult
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.protocol.SessionUsage
import dev.pi.remote.sync.SessionTimeline
import dev.pi.remote.text.formatClock
import kotlin.math.roundToInt

/** `$0.41`, `<$0.01` for tiny amounts. */
fun formatCost(usd: Double): String = when {
    usd <= 0.0 -> "$0"
    usd < 0.01 -> "<$0.01"
    usd >= 100 -> "$" + "%.0f".format(usd)
    else -> "$" + "%.2f".format(usd)
}

fun formatTokens(n: Long): String = when {
    n < 1000 -> "$n"
    n < 1_000_000 -> (if (n < 10_000) "%.1fk".format(n / 1000.0) else "${(n / 1000.0).roundToInt()}k").replace(".0k", "k")
    else -> "%.1fM".format(n / 1_000_000.0).replace(".0M", "M")
}

/** Everything the panel shows that the phone already knows. */
data class SessionFacts(
    val title: String,
    val projectPath: String,
    val status: String,
    val statusColor: Color,
    val model: String?,
    val thinking: String?,
    val persona: String? = null,
    val turns: Int,
    val toolCalls: Int,
    val files: Int,
    val added: Int,
    val deleted: Int,
    val workedMs: Long,
    val toolsOn: Int,
    val queued: Int,
    val todoDone: Int?,
    val todoTotal: Int?,
    val sessionFile: String,
    val hasOlder: Boolean,
)

fun sessionFacts(
    title: String,
    projectPath: String,
    status: String,
    statusColor: Color,
    timeline: SessionTimeline?,
    toolsOn: Int,
    persona: String? = null,
): SessionFacts {
    val turns = timeline?.turns.orEmpty()
    val files = turns.flatMap { it.files }.groupBy { it.path }
    val todo = timeline?.state?.todo
    return SessionFacts(
        title = title,
        projectPath = projectPath,
        status = status,
        statusColor = statusColor,
        model = timeline?.state?.model,
        thinking = timeline?.state?.thinking,
        persona = persona,
        turns = turns.size,
        toolCalls = turns.sumOf { t -> t.activity.counts.let { it.read + it.edit + it.write + it.run + it.search + it.other } },
        files = files.size,
        added = files.values.sumOf { list -> list.sumOf { it.add } },
        deleted = files.values.sumOf { list -> list.sumOf { it.del } },
        workedMs = turns.sumOf { it.durationMs ?: 0L },
        toolsOn = toolsOn,
        queued = timeline?.state?.queue?.let { it.steering.size + it.followUp.size } ?: 0,
        todoDone = todo?.items?.count { it.status == "completed" },
        todoTotal = todo?.items?.count { it.status != "cancelled" },
        sessionFile = timeline?.sessionKey.orEmpty(),
        hasOlder = timeline?.hasOlder == true,
    )
}

/**
 * Right-hand session panel: slides over the timeline without covering it fully (the page stays
 * visible under a scrim, with a shadow on the panel edge). [progress] is 0 (closed) … 1 (open)
 * and follows the finger while dragging.
 */
@Composable
fun SessionPanel(
    progress: () -> Float,
    width: Dp,
    facts: SessionFacts,
    stats: ContextStats?,
    statsLoading: Boolean,
    onClose: () -> Unit,
    connected: Boolean,
    statsFailed: Boolean,
    refresh: () -> Unit,
    onCanvas: (() -> Unit)?,
    onFiles: (() -> Unit)?,
    modifier: Modifier = Modifier,
    changes: ReviewDiffResult? = null,
    onChanges: (() -> Unit)? = null,
    branchCount: Int? = null,
    onBranches: (() -> Unit)? = null,
    usage: SessionUsage? = null,
    onOpenUsage: (() -> Unit)? = null,
    activeSessions: List<SessionSummary> = emptyList(),
    onSwitchSession: ((String) -> Unit)? = null,
) {
    val p = progress().coerceIn(0f, 1f)
    if (p <= 0.001f) return
    // [modifier] carries the same horizontal drag as the page, so the panel follows the finger closed too.
    Box(modifier.fillMaxSize()) {
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = p }.background(Pi.c.scrim)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClose),
        )
        Column(
            Modifier.align(Alignment.CenterEnd).offset { IntOffset((width.toPx() * (1f - progress().coerceIn(0f, 1f))).roundToInt(), 0) }.width(width).fillMaxHeight()
                .shadow(elevation = (16 * p).dp, shape = RoundedCornerShape(topStart = 18.dp, bottomStart = 18.dp), ambientColor = Color.Black.copy(alpha = 0.3f), spotColor = Color.Black.copy(alpha = 0.3f))
                .clip(RoundedCornerShape(topStart = 18.dp, bottomStart = 18.dp)).background(Pi.c.bg)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .statusBarsPadding().navigationBarsPadding(),
        ) {
            val context = androidx.compose.ui.platform.LocalContext.current
            Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(start = 20.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.panel_title), style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = Modifier.weight(1f))
                if (statsLoading) Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) { Spinner() }
                else IconAction(PiIcons.Refresh, stringResource(R.string.reader_refresh), refresh, size = 18.dp, enabled = connected)
                IconAction(PiIcons.X, stringResource(R.string.close), onClose)
            }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 20.dp)) {
                Text(facts.title.ifEmpty { stringResource(R.string.session_untitled) }, style = Pi.t.title, color = Pi.c.fg,
                    maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp))
                if (facts.projectPath.isNotEmpty()) {
                    Text(facts.projectPath, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 4.dp))
                }
                Row(Modifier.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Dot(facts.statusColor, 7.dp)
                    Text(facts.status, style = Pi.t.secondary, color = Pi.c.fg2)
                    val branch = changes?.branch
                    if (!branch.isNullOrBlank()) {
                        PiIcon(PiIcons.Branch, Pi.c.fg2, 14.dp, contentDescription = stringResource(R.string.inspect_git))
                        Text(branch, style = Pi.t.meta, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (!connected && (stats != null || changes != null)) PanelHint(R.string.inspect_cached)
                else if (statsFailed && connected) PanelHint(R.string.inspect_problem)
                Hairline()
                if (onCanvas != null) PanelAction(PiIcons.Board, stringResource(R.string.canvas_open)) {
                    onClose()
                    onCanvas()
                }
                if (onFiles != null) PanelAction(PiIcons.Folder, stringResource(R.string.reader_choose)) {
                    onClose()
                    onFiles()
                }
                if (onChanges != null) {
                    val files = changes?.files.orEmpty()
                    val label = when {
                        changes == null -> ""
                        !changes.isRepo -> stringResource(R.string.review_not_repo)
                        files.isEmpty() -> stringResource(R.string.review_clean)
                        else -> stringResource(R.string.panel_files_value, files.size, files.sumOf { it.add }, files.sumOf { it.del })
                    }
                    PanelAction(PiIcons.Layers, stringResource(R.string.panel_changes), label, onChanges)
                }
                if (onBranches != null) {
                    val count = when {
                        branchCount == null -> ""
                        branchCount <= 1 -> stringResource(R.string.panel_branches_one)
                        else -> pluralStringResource(R.plurals.panel_branches_count, branchCount, branchCount)
                    }
                    PanelAction(PiIcons.Branch, stringResource(R.string.inspect_title), count, onBranches)
                }
                Hairline()
                ContextBlock(stats, statsLoading)
                Section(stringResource(R.string.panel_session)) {
                    Fact(stringResource(R.string.model), facts.model?.substringAfter('/') ?: "—")
                    Fact(stringResource(R.string.thinking), thinkingLabel(facts.thinking))
                    facts.persona?.takeIf { it.isNotBlank() }?.let { Fact(stringResource(R.string.panel_persona), it) }
                    if (usage != null && usage.calls > 0) {
                        Fact(stringResource(R.string.panel_cost),
                            pluralStringResource(R.plurals.panel_cost_value, usage.calls, formatCost(usage.cost), usage.calls))
                    }
                    if (onOpenUsage != null) PanelAction(PiIcons.Sparkles, stringResource(R.string.menu_usage)) {
                        onClose()
                        onOpenUsage()
                    }
                    Fact(stringResource(R.string.panel_capabilities), facts.toolsOn.toString())
                    if (facts.queued > 0) Fact(stringResource(R.string.panel_queued), facts.queued.toString())
                    if (facts.todoTotal != null && facts.todoTotal > 0) Fact(stringResource(R.string.panel_todo), "${facts.todoDone ?: 0} / ${facts.todoTotal}")
                    if (facts.hasOlder) PanelHint(R.string.inspect_later)
                    Fact(stringResource(R.string.panel_turns), facts.turns.toString())
                    Fact(stringResource(R.string.panel_tool_calls), facts.toolCalls.toString())
                    if (facts.files > 0) Fact(stringResource(R.string.panel_files), stringResource(R.string.panel_files_value, facts.files, facts.added, facts.deleted))
                    if (facts.workedMs > 0) Fact(stringResource(R.string.panel_worked), formatClock(facts.workedMs))
                }

                if (activeSessions.isNotEmpty() && onSwitchSession != null) {
                    Section(stringResource(R.string.panel_active_sessions)) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            for (s in activeSessions.take(5)) {
                                Row(
                                    Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(8.dp))
                                        .clickable(role = Role.Button) {
                                            onClose()
                                            onSwitchSession(s.sessionKey)
                                        }.padding(vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    when (s.status) {
                                        "needsInput" -> PiIcon(PiIcons.Question, Pi.c.warn, 13.dp)
                                        "failed" -> PiIcon(PiIcons.Alert, Pi.c.bad, 13.dp)
                                        else -> Spinner(Pi.c.blue, 13.dp)
                                    }
                                    Spacer(Modifier.width(8.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            s.title.ifEmpty { stringResource(R.string.session_untitled) },
                                            style = Pi.t.secondary.copy(color = Pi.c.fg),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val proj = s.projectId.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
                                        if (proj.isNotEmpty()) Text(proj, style = Pi.t.meta.copy(color = Pi.c.fg2), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 13.dp)
                                }
                            }
                        }
                    }
                }

                if (facts.sessionFile.isNotEmpty()) {
                    Section(stringResource(R.string.panel_file)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(facts.sessionFile.substringAfterLast('/').substringAfterLast('\\'), style = Pi.t.monoSmall, color = Pi.c.fg2,
                                maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            IconAction(PiIcons.Copy, stringResource(R.string.copy), { context.copyText(facts.sessionFile) }, size = 17.dp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PanelHint(res: Int) {
    Text(stringResource(res), style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.padding(vertical = 8.dp))
}

@Composable
private fun PanelAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, value: String = "", action: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(10.dp))
        .clickable(role = Role.Button, onClick = action).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        PiIcon(icon, Pi.c.fg2, 18.dp)
        Text(label, style = Pi.t.body, color = Pi.c.fg, modifier = Modifier.weight(1f))
        if (value.isNotEmpty()) Text(value, style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.weight(1f),
            textAlign = androidx.compose.ui.text.style.TextAlign.End)
        PiIcon(PiIcons.ChevronRight, Pi.c.fg2, 14.dp)
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Spacer(Modifier.height(12.dp))
    Hairline()
    Spacer(Modifier.height(14.dp))
    Text(title, style = Pi.t.bodyMedium, color = Pi.c.fg)
    Spacer(Modifier.height(8.dp))
    content()
}

@Composable
private fun Fact(label: String, value: String) {
    Row(Modifier.fillMaxWidth().heightIn(min = 34.dp).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.weight(.87f))
        Text(value, style = Pi.t.secondary, color = Pi.c.fg, modifier = Modifier.weight(1.45f),
            textAlign = androidx.compose.ui.text.style.TextAlign.End)
    }
}

@Composable
private fun roleLabel(role: String): String = stringResource(
    when (role) {
        "system" -> R.string.role_system
        "user" -> R.string.role_user
        "assistant" -> R.string.role_assistant
        "tool" -> R.string.role_tool
        "summary" -> R.string.role_summary
        else -> R.string.role_other
    },
)

@Composable
private fun ContextBlock(stats: ContextStats?, loading: Boolean) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    if (stats == null) {
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.panel_context), style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = Modifier.weight(1f))
            if (loading) Spinner() else Text(stringResource(R.string.panel_context_none), style = Pi.t.secondary, color = Pi.c.fg2)
        }
        return
    }
    val window = stats.window?.takeIf { it > 0 }
    val ratio = window?.let { (stats.tokens.toFloat() / it).coerceAtLeast(0f) }
    val hint = stringResource(if (expanded) R.string.inspect_less else R.string.inspect_alloc)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClickLabel = hint) {
        expanded = !expanded
    }.padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.panel_context), style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = Modifier.weight(1f))
            if (ratio != null) Text("${(ratio * 100).roundToInt()}%", style = Pi.t.bodyMedium,
                color = if (ratio >= .85f) Pi.c.warn else Pi.c.fg)
            PiIcon(if (expanded) PiIcons.ChevronDown else PiIcons.ChevronRight, Pi.c.fg2, 14.dp)
        }
        val total = (window ?: stats.tokens).coerceAtLeast(1)
        val portions = stats.breakdown.filter { it.tokens > 0 }
        Row(Modifier.fillMaxWidth().height(7.dp).clip(RoundedCornerShape(4.dp)).background(Pi.c.surface)) {
            // Provider counts can differ from the estimated role breakdown. Keep the meter
            // proportional to the actual reported total and split only its filled part by role.
            val used = (stats.tokens.toFloat() / total).coerceIn(0f, 1f)
            if (used > 0f) Row(Modifier.fillMaxWidth(used).fillMaxHeight().background(Pi.c.blue)) {
                for ((index, part) in portions.withIndex()) {
                    Box(Modifier.weight(part.tokens.toFloat()).fillMaxHeight().background(uibColor(index)))
                }
            }
        }
        val description = if (window != null) stringResource(R.string.panel_context_of, formatTokens(stats.tokens), formatTokens(window))
        else stringResource(R.string.panel_context_tokens, formatTokens(stats.tokens))
        Text(description, style = Pi.t.secondary, color = Pi.c.fg2)
    }
    if (expanded) {
        for ((i, part) in stats.breakdown.filter { it.tokens > 0 }.withIndex()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                Dot(uibColor(i), 7.dp)
                Spacer(Modifier.width(10.dp))
                Text(roleLabel(part.role), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.weight(1f))
                Text(formatTokens(part.tokens), style = Pi.t.secondary, color = Pi.c.fg)
            }
        }
        Text(stringResource(R.string.panel_context_messages, stats.messages), style = Pi.t.meta, color = Pi.c.fg2,
            modifier = Modifier.padding(top = 8.dp))
    }
    if (ratio != null && ratio >= .85f) {
        Text(stringResource(R.string.panel_context_high), style = Pi.t.meta, color = Pi.c.warn)
    }
}
