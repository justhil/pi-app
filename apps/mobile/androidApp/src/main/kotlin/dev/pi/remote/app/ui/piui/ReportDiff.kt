package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.session.CodePreview
import dev.pi.remote.app.ui.session.DiffRow
import dev.pi.remote.app.ui.session.ReaderDialog
import dev.pi.remote.app.ui.session.ReaderTitle
import dev.pi.remote.app.ui.session.WrapAction
import dev.pi.remote.app.ui.session.codeGestures
import dev.pi.remote.app.ui.session.rememberCodePan
import dev.pi.remote.protocol.DiffLine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

/** Match common edges first. Avoid a quadratic allocation on long generated reports, and
 * never mislabel every line as changed when a comparison exceeds the work limit. */
internal class ReportDiff private constructor(val lines: List<DiffLine>, val digits: Int, val oversized: Boolean) {
    val added = lines.count { it.k == "add" }
    val removed = lines.count { it.k == "del" }

    companion object {
        fun compare(before: String, after: String): ReportDiff {
            val large = ReportDiff(emptyList(), 1, true)
            if (before == after) return ReportDiff(emptyList(), 1, false)
            fun split(text: String) = if (text.isEmpty()) emptyList() else text.lineSequence().take(100_001).toList()
            val a = split(before)
            val b = split(after)
            val longest = maxOf(a.size, b.size)
            if (longest > 100_000 || a.any { it.length > 4096 } || b.any { it.length > 4096 }) return large
            var head = 0
            val limit = minOf(a.size, b.size)
            while (head < limit && a[head] == b[head]) head++
            var tail = 0
            while (head + tail < limit && a[a.lastIndex - tail] == b[b.lastIndex - tail]) tail++
            val m = a.size - head - tail
            val n = b.size - head - tail
            if (m == 0 && n == 0) return ReportDiff(emptyList(), 1, false)
            if (m.toLong() * n > 400_000 || m + n > 8000) return large
            val lcs = Array(m + 1) { IntArray(n + 1) }
            for (i in m - 1 downTo 0) for (j in n - 1 downTo 0) {
                lcs[i][j] = if (a[head + i] == b[head + j]) lcs[i + 1][j + 1] + 1
                else maxOf(lcs[i + 1][j], lcs[i][j + 1])
            }
            val out = ArrayList<DiffLine>()
            fun context(old: Int, new: Int, count: Int, prefix: Boolean = false, suffix: Boolean = false) {
                fun same(i: Int) { out += DiffLine("ctx", old + i + 1, new + i + 1, a[old + i]) }
                if (count <= 6) {
                    for (i in 0 until count) same(i)
                } else {
                    if (!prefix) { same(0); same(1) }
                    out += DiffLine("gap", s = (count - if (prefix || suffix) 2 else 4).toString())
                    if (!suffix) { same(count - 2); same(count - 1) }
                }
            }
            context(0, 0, head, prefix = true)
            var i = 0
            var j = 0
            while (i < m || j < n) {
                val old = head + i
                val new = head + j
                when {
                    i < m && j < n && a[old] == b[new] -> {
                        var count = 1
                        while (i + count < m && j + count < n && a[old + count] == b[new + count]) count++
                        context(old, new, count)
                        i += count
                        j += count
                    }
                    j == n || i < m && lcs[i + 1][j] >= lcs[i][j + 1] -> {
                        out += DiffLine("del", o = old + 1, s = a[old])
                        i++
                    }
                    else -> {
                        out += DiffLine("add", n = new + 1, s = b[new])
                        j++
                    }
                }
            }
            context(a.size - tail, b.size - tail, tail, suffix = true)
            return ReportDiff(out, longest.toString().length, false)
        }
    }
}

@Composable
fun DiffBlock(props: JsonObject) {
    val before = props.str("before") ?: return Fallback(stringResource(R.string.piui_invalid), props.toString())
    val after = props.str("after") ?: return Fallback(stringResource(R.string.piui_invalid), props.toString())
    val title = props.str("title") ?: stringResource(R.string.report_diff)
    var diff by remember(before, after) { mutableStateOf<ReportDiff?>(null) }
    var full by rememberSaveable(props) { mutableStateOf(false) }
    var side by rememberSaveable(props) { mutableStateOf<String?>(null) }
    var wrap by rememberSaveable(props) { mutableStateOf(true) }
    LaunchedEffect(before, after) { diff = withContext(Dispatchers.Default) { ReportDiff.compare(before, after) } }
    val report = diff
    val pan = rememberCodePan(wrap, report)
    val preview = rememberCodePan(wrap = true, source = report)
    val sides = @Composable {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            QuietButton(props.str("beforeLabel") ?: stringResource(R.string.report_before), { side = "before" },
                modifier = Modifier.weight(1f), icon = PiIcons.File)
            QuietButton(props.str("afterLabel") ?: stringResource(R.string.report_after), { side = "after" },
                modifier = Modifier.weight(1f), icon = PiIcons.File)
        }
    }
    val readSource = @Composable {
        if (side != null) CodePreview(props.str("language").orEmpty(), if (side == "before") before else after) { side = null }
    }
    val show = @Composable { line: DiffLine, digits: Int, inline: Boolean ->
        if (line.k == "gap") {
            Text(stringResource(R.string.report_diff_hidden, line.s.toInt()), style = Pi.t.meta, color = Pi.c.fg2,
                modifier = Modifier.fillMaxWidth().padding(12.dp, 6.dp))
        } else DiffRow(line, digits, false, false, if (inline) preview else pan, Modifier)
    }
    BlockCard {
        Column(Modifier.fillMaxWidth()) {
            BlockHeader(title) {
                if (report == null) Spinner()
                else if (report.lines.isNotEmpty()) {
                    Text("+${report.added}", style = Pi.t.meta, color = Pi.c.ok)
                    Text("  −${report.removed}", style = Pi.t.meta, color = Pi.c.bad)
                    IconAction(PiIcons.Expand, stringResource(R.string.report_open_diff), { full = true }, size = 17.dp)
                }
            }
            if (report != null) {
                if (report.lines.isEmpty()) {
                    Text(stringResource(if (report.oversized) R.string.report_too_large else R.string.report_same),
                        color = Pi.c.fg2, style = Pi.t.secondary, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
                } else {
                    for (line in report.lines.take(10)) {
                        val text = if (line.s.length > 180) line.s.take(179).dropLastWhile { it.isHighSurrogate() } + "…" else line.s
                        show(line.copy(s = text), report.digits, true)
                    }
                    if (report.lines.size > 10) QuietButton(stringResource(R.string.report_open_diff), { full = true },
                        modifier = Modifier.padding(horizontal = 4.dp), color = Pi.c.blue)
                }
                Hairline()
                sides()
            }
        }
    }
    if (full && report != null) {
        ReaderDialog({ full = false }) {
            Column(Modifier.fillMaxSize()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), { full = false })
                    ReaderTitle(title, "+${report.added}   −${report.removed}", Modifier.weight(1f))
                    WrapAction(wrap) { wrap = it }
                }
                Hairline()
                LazyColumn(Modifier.fillMaxWidth().weight(1f).codeGestures(pan)) {
                    items(report.lines.size) { show(report.lines[it], report.digits, false) }
                }
                Hairline()
                sides()
            }
            readSource()
        }
    } else readSource()
}
