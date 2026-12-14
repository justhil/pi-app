package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.piui.display
import dev.pi.remote.protocol.DiffLine
import dev.pi.remote.protocol.RenderNode
import dev.pi.remote.protocol.ToolStep
import dev.pi.remote.text.formatDuration
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

internal val ToolStep.failed: Boolean
    get() = status == "error" || category == "run" && status == "ok" &&
        ((node.fields["exitCode"] as? JsonPrimitive)?.intOrNull ?: 0) != 0

@Composable
private fun fieldLabel(key: String): String = when (key) {
    "path" -> stringResource(R.string.detail_path)
    "offset" -> stringResource(R.string.detail_offset)
    "limit" -> stringResource(R.string.detail_limit)
    "pattern" -> stringResource(R.string.detail_pattern)
    "kind" -> stringResource(R.string.detail_kind)
    else -> key
}

/** pi edits use signed line numbers or unnumbered replacement pairs. Legacy tools can return
 * a unified patch instead. A numeric literal in a unified hunk is part of the source. */
internal class ToolDiff(text: String) {
    val lines: List<DiffLine>
    val digits: Int
    init {
        val source = SourceText(text)
        val unified = text.startsWith("@@ ") || text.contains("\n@@ ")
        var old: Int? = null
        var new: Int? = null
        var largest = 0
        val result = ArrayList<DiffLine>()
        fun advance(n: Int?) = n?.takeIf { it < Int.MAX_VALUE }?.plus(1)
        for (i in 0 until source.rowCount) {
            val row = source.row(i)
            val raw = row.text
            val sign = raw.firstOrNull()
            val header = if (unified && sign == '@') hunk.find(raw) else null
            val numbered = if (unified) null else numberedLine.matchEntire(raw)
            val line = when {
                row.continuation -> DiffLine(result.lastOrNull()?.k ?: "ctx", s = raw)
                header != null -> {
                    old = header.groupValues[1].toIntOrNull()
                    new = header.groupValues[2].toIntOrNull()
                    DiffLine("gap", s = raw)
                }
                raw.trim() == "..." -> DiffLine("gap", s = "")
                numbered != null -> {
                    val number = numbered.groupValues[1].toIntOrNull()?.takeIf { it > 0 }
                    val body = if (number == null) raw.drop(1) else numbered.groupValues[2]
                    when (sign) {
                        '+' -> DiffLine("add", n = number, s = body)
                        '-' -> DiffLine("del", o = number, s = body)
                        else -> DiffLine("ctx", o = number, s = body)
                    }
                }
                unified && old == null && new == null -> DiffLine("gap", s = raw)
                sign == '+' -> DiffLine("add", n = new, s = raw.drop(1)).also { new = advance(new) }
                sign == '-' -> DiffLine("del", o = old, s = raw.drop(1)).also { old = advance(old) }
                sign == ' ' && unified -> DiffLine("ctx", o = old, n = new, s = raw.drop(1)).also {
                    old = advance(old)
                    new = advance(new)
                }
                else -> DiffLine("ctx", s = raw)
            }
            largest = maxOf(largest, line.o ?: 0, line.n ?: 0)
            result += line
        }
        lines = result
        digits = largest.toString().length
    }

    companion object {
        private val numberedLine = Regex("""^[-+ ]\s*(\d+) (.*)$""")
        private val hunk = Regex("""^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@""")
    }
}

internal class ToolBody(node: RenderNode, fetched: String?) {
    private val preview = node.preview.orEmpty()
    private val change = node.template == "edit" || node.template == "write"
    private val output = fetched?.takeUnless { it.isEmpty() || it == preview }

    // An edit's retained tool output may just be "ok". It cannot replace the actual changes.
    val main = if (change && preview.isNotEmpty()) preview else output ?: preview
    val receipt = output?.takeIf { change && it != main }
    val limited = node.detail == true && (change || output == null)
    val tail = output != null && output.length >= 256 * 1024
    val copy = if (receipt == null) main else "$main\n\n$receipt"
}

@Composable
internal fun ToolDetails(
    steps: List<ToolStep>, index: Int, online: Boolean, load: suspend (ToolStep) -> String?,
    onDismiss: () -> Unit, onSelect: (ToolStep) -> Unit,
) {
    val step = steps.getOrNull(index) ?: return
    var wrap by rememberSaveable { mutableStateOf(true) }
    val context = LocalContext.current
    ReaderDialog(onDismiss) {
        key(step.id) {
            val node = step.node
            val request = node.detail == true && step.status != "running"
            var full by remember(step.toolCallId, request) { mutableStateOf<String?>(null) }
            var refresh by remember { mutableIntStateOf(0) }
            var loading by remember(refresh, online, request) { mutableStateOf(online && request && full == null) }
            var failed by remember(refresh, online, request) { mutableStateOf(false) }
            LaunchedEffect(step.toolCallId, online, request, refresh) {
                if (online && request && full == null) {
                    full = load(step)
                    failed = full == null
                }
                loading = false
            }
            val body = remember(node, full) { ToolBody(node, full) }
            val pan = rememberCodePan(wrap, step.id)
            val meta = listOfNotNull(
                step.toolName.takeIf { it != node.title },
                (node.fields["add"] as? JsonPrimitive)?.intOrNull?.let { "+$it" },
                (node.fields["del"] as? JsonPrimitive)?.intOrNull?.let { "−$it" },
                (node.fields["exitCode"] as? JsonPrimitive)?.intOrNull?.let { stringResource(R.string.detail_exit, it) },
                step.ms?.let(::formatDuration),
            ).joinToString(" · ")
            val status = when {
                step.status == "running" -> R.string.status_running
                step.failed -> R.string.step_failed
                step.category == "run" -> R.string.step_ok
                else -> R.string.status_idle
            }
            val title = if (node.fields.isEmpty()) node.title else when (node.template) {
                "read" -> stringResource(R.string.detail_read)
                "write" -> stringResource(R.string.detail_write)
                "edit" -> stringResource(R.string.detail_edit)
                "bash" -> stringResource(R.string.detail_run)
                "search" -> stringResource(R.string.detail_search)
                else -> node.title
            }
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
                    ReaderTitle(title, meta, Modifier.weight(1f).padding(start = 6.dp))
                    WrapAction(wrap) { wrap = it }
                    IconAction(PiIcons.Copy, stringResource(R.string.detail_copy),
                        { context.copyText(body.copy.ifEmpty { node.title }) })
                }
                Hairline()
                SelectionContainer(Modifier.weight(1f).widthIn(max = 1060.dp).fillMaxWidth()) {
                    val command = node.fields["command"].display()
                    val fields = remember(node) {
                        node.fields.filterKeys { it !in setOf("command", "add", "del", "exitCode") }
                            .map { (k, v) -> k to v.display() }.filter { it.second.isNotEmpty() }
                    }
                    val patch = remember(node.template, body.main) {
                        if (node.template == "edit" && body.main.isNotEmpty()) ToolDiff(body.main) else null
                    }
                    val source = remember(body.main) { SourceText(body.main) }
                    val receipt = remember(body.receipt) { body.receipt?.let(::SourceText) }
                    LazyColumn(Modifier.fillMaxSize().codeGestures(pan)) {
                        if (command.isNotEmpty()) item {
                            Row(Modifier.fillMaxWidth().background(Pi.c.surface).padding(start = 14.dp, end = 4.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                CodeText(AnnotatedString(command), pan, Modifier.weight(1f).padding(vertical = 10.dp))
                                IconAction(PiIcons.Copy, stringResource(R.string.detail_copy_cmd), { context.copyText(command) })
                            }
                        }
                        if (fields.isNotEmpty()) item {
                            Column(Modifier.fillMaxWidth().background(Pi.c.surface).padding(horizontal = 16.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                for ((label, value) in fields) {
                                    Text(fieldLabel(label), style = Pi.t.meta, color = Pi.c.fg2)
                                    Text(value, style = Pi.t.monoSmall, color = Pi.c.fg)
                                }
                            }
                        }
                        item {
                            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(stringResource(R.string.detail_output), style = Pi.t.secondary, color = Pi.c.fg2)
                                if (loading || step.status == "running") Spinner(size = 14.dp)
                                Text(stringResource(status), style = Pi.t.secondary,
                                    color = when { step.status == "running" -> Pi.c.blue; step.failed -> Pi.c.bad; else -> Pi.c.ok })
                            }
                        }
                        if (body.limited && !loading) item {
                            when {
                                !online && full == null -> Banner(stringResource(R.string.detail_partial_offline))
                                failed -> Banner(stringResource(R.string.detail_fail), stringResource(R.string.conn_retry)) { refresh++ }
                                else -> Banner(stringResource(R.string.detail_partial))
                            }
                        }
                        if (body.tail) item { Banner(stringResource(R.string.detail_tail)) }
                        if (patch != null) {
                            items(patch.lines.size) { i -> DiffRow(patch.lines[i], patch.digits, false, false, pan, Modifier) }
                        } else if (source.rowCount == 0 && !loading && step.status != "running") {
                            item { Text(stringResource(R.string.detail_empty), style = Pi.t.body, color = Pi.c.fg2, modifier = Modifier.padding(16.dp)) }
                        } else items(source.rowCount) { i -> ToolLine(source.row(i).text, pan) }
                        if (receipt != null) {
                            item { Hairline(Modifier.padding(vertical = 10.dp)) }
                            items(receipt.rowCount) { i -> ToolLine(receipt.row(i).text, pan) }
                        }
                        item { Hairline(Modifier.padding(top = 18.dp)) }
                    }
                }
                if (steps.size > 1) {
                    Hairline()
                    Row(Modifier.widthIn(max = 540.dp).fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.ChevronLeft, stringResource(R.string.detail_prev),
                            { steps.getOrNull(index - 1)?.let(onSelect) }, enabled = index > 0)
                        Text("${index + 1} / ${steps.size}", style = Pi.t.secondary, color = Pi.c.fg2)
                        IconAction(PiIcons.ChevronRight, stringResource(R.string.detail_next),
                            { steps.getOrNull(index + 1)?.let(onSelect) }, enabled = index < steps.lastIndex)
                    }
                }
            }
        }
    }
}

@Composable
private fun ToolLine(value: String, pan: CodePan) {
    CodeText(AnnotatedString(value), pan, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 1.dp))
}
