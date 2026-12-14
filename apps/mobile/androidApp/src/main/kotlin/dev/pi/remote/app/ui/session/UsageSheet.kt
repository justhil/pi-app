package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.protocol.UsageDayRow
import dev.pi.remote.protocol.UsageSummaryResult
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext
import kotlin.math.roundToInt

/** A different time range must never inherit the previous period's totals, even for one frame. */
internal class UsagePeriods(initial: UsageSummaryResult?) {
    private val periods = mutableStateMapOf<Int, UsageSummaryResult>()
    init { if (initial?.days == 30) periods[30] = initial }

    operator fun get(days: Int) = periods[days]
    suspend fun request(days: Int, load: suspend (Int) -> Result<UsageSummaryResult>): Boolean {
        val res = load(days).getOrNull()
        coroutineContext.ensureActive()
        if (res == null || res.days != days) return false
        periods[days] = res
        return true
    }
}

@Composable
fun UsageSheet(
    host: String?,
    connected: Boolean,
    load: suspend (Int) -> Result<UsageSummaryResult>,
    cached30d: UsageSummaryResult? = null,
    onDismiss: () -> Unit,
) {
    var days by rememberSaveable(host) { mutableIntStateOf(30) }
    var refresh by remember { mutableIntStateOf(0) }
    val periods = remember(host) { UsagePeriods(cached30d) }
    var loading by remember(host, days, refresh, connected) { mutableStateOf(connected) }
    var failed by remember(host, days, refresh, connected) { mutableStateOf(!connected) }
    LaunchedEffect(host, days, refresh, connected) {
        if (connected) {
            failed = !periods.request(days, load)
            loading = false
        }
    }
    PiSheet(onDismiss) {
        // Keep the range picker stationary while the next period is loading or empty.
        Column(Modifier.fillMaxWidth().fillMaxHeight().padding(bottom = 14.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 6.dp).heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.usage_sheet_title), style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
                if (loading) Spinner()
                IconAction(PiIcons.Refresh, stringResource(R.string.reader_refresh), { refresh++ },
                    enabled = connected && !loading, size = 18.dp)
            }
            Segmented(
                listOf("7" to stringResource(R.string.usage_range_7d), "30" to stringResource(R.string.usage_range_30d),
                    "0" to stringResource(R.string.usage_range_all)),
                days.toString(), { days = it.toInt() },
                Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 6.dp), fill = true,
            )
            key(days) {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    val u = periods[days]
                    if (failed) {
                        val message = when {
                            u != null -> R.string.usage_saved
                            !connected -> R.string.usage_offline
                            else -> R.string.usage_refresh_failed
                        }
                        Banner(stringResource(message), if (connected) stringResource(R.string.conn_retry) else null) { refresh++ }
                    }
                    when {
                        u == null -> Unit
                        u.calls == 0 -> Text(stringResource(R.string.usage_empty), style = Pi.t.body,
                            color = Pi.c.fg2, modifier = Modifier.padding(20.dp))
                        else -> UsageDetails(u)
                    }
                }
            }
        }
    }
}

@Composable
internal fun UsageDetails(u: UsageSummaryResult) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            @Composable
            fun Cost() {
                Text(stringResource(R.string.panel_cost), style = Pi.t.secondary, color = Pi.c.fg2)
                Text(formatCost(u.cost), style = Pi.t.title.copy(fontSize = 27.sp, lineHeight = 35.sp), color = Pi.c.fg)
                Text(stringResource(R.string.usage_summary, u.calls, u.sessions), style = Pi.t.meta, color = Pi.c.fg2)
            }
            val percent = u.cacheHitRate?.let { "${(it * 100).roundToInt()}%" } ?: "—"
            if (maxWidth.value < 270f * androidx.compose.ui.platform.LocalDensity.current.fontScale) {
                Column { Cost(); StatLine(R.string.usage_cache_hit, percent) }
            } else Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1.32f)) { Cost() }
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
                    Text(stringResource(R.string.usage_cache_hit), style = Pi.t.secondary, color = Pi.c.fg2)
                    Text(percent, style = Pi.t.title.copy(fontSize = 23.sp, lineHeight = 32.sp), color = Pi.c.fg)
                    Box(Modifier.fillMaxWidth(.7f).padding(vertical = 6.dp).height(5.dp)
                        .clip(RoundedCornerShape(4.dp)).background(Pi.c.surface)) {
                        Box(Modifier.fillMaxWidth(u.cacheHitRate?.toFloat()?.coerceIn(0f, 1f) ?: 0f)
                            .height(5.dp).background(Pi.c.blue))
                    }
                }
            }
        }
        if (u.byDay.isNotEmpty()) {
            Hairline()
            UsageDays(u.days, u.byDay)
        }
        Hairline()
        Text(stringResource(R.string.usage_performance), style = Pi.t.bodyMedium, color = Pi.c.fg)
        Column {
            StatLine(R.string.usage_tokens_in, formatTokens(u.input))
            StatLine(R.string.usage_tokens_out, formatTokens(u.output))
            StatLine(R.string.usage_reads, formatTokens(u.cacheRead))
            StatLine(R.string.usage_writes, formatTokens(u.cacheWrite))
            u.avgTtftMs?.let { StatLine(R.string.usage_first, stringResource(R.string.usage_duration, "%.2f".format(it / 1000.0))) }
            u.genTps?.let { StatLine(R.string.usage_throughput, stringResource(R.string.usage_speed, "%.1f".format(it))) }
        }
        if (u.byModel.isNotEmpty()) {
            Hairline()
            Text(stringResource(R.string.usage_by_model), style = Pi.t.bodyMedium, color = Pi.c.fg)
            var expanded by rememberSaveable { mutableStateOf(false) }
            val max = u.byModel.maxOf { it.cost }
            for (model in if (expanded) u.byModel else u.byModel.take(5)) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(model.model, style = Pi.t.secondary, color = Pi.c.fg, modifier = Modifier.weight(1f))
                        Text(formatCost(model.cost), style = Pi.t.secondary, color = Pi.c.fg)
                    }
                    Text(stringResource(R.string.usage_models, model.calls, formatTokens(model.input), formatTokens(model.output)),
                        style = Pi.t.meta, color = Pi.c.fg2)
                    if (max > 0) Box(Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(3.dp)).background(Pi.c.surface)) {
                        Box(Modifier.fillMaxWidth((model.cost / max).toFloat().coerceIn(0f, 1f)).height(4.dp)
                            .background(Pi.c.blue.copy(alpha = .78f)))
                    }
                }
            }
            if (u.byModel.size > 5) QuietButton(
                if (expanded) stringResource(R.string.usage_less_models)
                else stringResource(R.string.usage_all_models, u.byModel.size), { expanded = !expanded }, color = Pi.c.blue,
            )
        }
    }
}

@Composable
private fun StatLine(title: Int, value: String) {
    Row(Modifier.fillMaxWidth().heightIn(min = 32.dp).padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(title), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.weight(1f))
        Text(value, style = Pi.t.secondary, color = Pi.c.fg, textAlign = TextAlign.End)
    }
}

@Composable
private fun UsageDays(period: Int, rows: List<UsageDayRow>) {
    val bars = remember(rows) { rows.sortedBy { it.day }.takeLast(31) }
    var chosen by rememberSaveable(period) { mutableStateOf<String?>(null) }
    val index = bars.indexOfFirst { it.day == chosen }.takeIf { it >= 0 } ?: bars.lastIndex
    val current = bars[index]
    val label = stringResource(R.string.usage_meter, current.day, formatCost(current.cost), current.calls)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.usage_daily), style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = Modifier.weight(1f))
            if ((period == 0 || period > bars.size) && bars.size > 1) {
                Text(stringResource(R.string.usage_latest_days, bars.size), style = Pi.t.meta, color = Pi.c.fg2)
            }
        }
        if (bars.size > 1) {
            val max = bars.maxOf { it.cost }.coerceAtLeast(.000001)
            Row(
                Modifier.fillMaxWidth().height(72.dp).semantics { contentDescription = label }.pointerInput(bars) {
                    detectTapGestures { tap ->
                        val i = (tap.x / size.width.coerceAtLeast(1) * bars.size).toInt().coerceIn(bars.indices)
                        chosen = bars[i].day
                    }
                }, verticalAlignment = Alignment.Bottom,
            ) {
                for ((i, day) in bars.withIndex()) {
                    val ratio = (day.cost / max).coerceIn(0.0, 1.0).toFloat()
                    val fill = if (i == index) Pi.c.blue else Pi.c.blue.copy(alpha = .31f)
                    val h = (68f * ratio).coerceAtLeast(if (i == index) 4f else if (day.cost > 0) 2f else 1f)
                    Box(Modifier.weight(1f).padding(horizontal = if (bars.size > 14) 1.dp else 3.dp).height(h.dp)
                        .clip(RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp)).background(fill))
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(bars.first().day.takeLast(5), style = Pi.t.meta, color = Pi.c.fg2)
                Text(bars.last().day.takeLast(5), style = Pi.t.meta, color = Pi.c.fg2)
            }
        }
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Pi.c.surface).padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (bars.size > 1) IconAction(PiIcons.ChevronLeft, stringResource(R.string.usage_previous),
                { bars.getOrNull(index - 1)?.let { chosen = it.day } }, enabled = index > 0)
            Column(Modifier.weight(1f).padding(horizontal = 10.dp, vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("${current.day}   ${formatCost(current.cost)}", textAlign = TextAlign.Center, style = Pi.t.secondary, color = Pi.c.fg)
                Text(stringResource(R.string.usage_calls, current.calls, formatTokens(current.tokens)),
                    textAlign = TextAlign.Center,
                    style = Pi.t.meta, color = Pi.c.fg2)
            }
            if (bars.size > 1) IconAction(PiIcons.ChevronRight, stringResource(R.string.usage_next),
                { bars.getOrNull(index + 1)?.let { chosen = it.day } }, enabled = index < bars.lastIndex)
        }
    }
}
