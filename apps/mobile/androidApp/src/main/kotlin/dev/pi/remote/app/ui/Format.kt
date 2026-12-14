package dev.pi.remote.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalConfiguration
import dev.pi.remote.R
import dev.pi.remote.protocol.ActivityCounts
import dev.pi.remote.text.formatDuration
import java.text.SimpleDateFormat
import java.util.TimeZone
import java.util.Date
import java.util.Locale

/** "2 分钟", "3 小时", "昨天", "10月3日" — inbox / host list ages. */
@Composable
fun formatAgo(ms: Long, now: Long = System.currentTimeMillis()): String {
    if (ms <= 0) return "—"
    val d = now - ms
    val zone = TimeZone.getDefault()
    val days = Math.floorDiv(now + zone.getOffset(now), 86_400_000L) - Math.floorDiv(ms + zone.getOffset(ms), 86_400_000L)
    val locale = LocalConfiguration.current.locales[0]
    return when {
        d < 60_000 -> stringResource(R.string.ago_now)
        d < 3_600_000 -> stringResource(R.string.ago_min, (d / 60_000).toInt())
        days == 0L -> stringResource(R.string.ago_hour, (d / 3_600_000).toInt())
        days == 1L -> stringResource(R.string.ago_yesterday)
        else -> SimpleDateFormat(if (locale.language == "zh") "M月d日" else "MMM d", locale).format(Date(ms))
    }
}

@Composable
fun verbFor(category: String): String = stringResource(verbResource(category))

internal fun verbResource(category: String): Int = when (category) {
    "read" -> R.string.verb_read
    "edit" -> R.string.verb_edit
    "write" -> R.string.verb_write
    "run" -> R.string.verb_run
    "search" -> R.string.verb_search
    else -> R.string.verb_other
}

/** "读 5 · 改 3 · 运行 2" (zero categories hidden, thinking not counted as work). */
@Composable
fun countsLine(c: ActivityCounts): String {
    val parts = listOf("read" to c.read, "search" to c.search, "edit" to c.edit, "write" to c.write, "run" to c.run, "other" to c.other)
        .filter { it.second > 0 }
        .map { (k, n) -> "${verbFor(k)} $n" }
    return parts.joinToString(" · ")
}

@Composable
fun workedLine(durationMs: Long?, c: ActivityCounts): String {
    val head = durationMs?.let { stringResource(R.string.act_worked, formatDuration(it)) } ?: stringResource(R.string.act_working)
    val counts = countsLine(c)
    return if (counts.isEmpty()) head else "$head · $counts"
}

fun clockOf(ms: Long): String = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ms))

@Composable
fun dividerLabel(ms: Long, now: Long = System.currentTimeMillis()): String {
    val day = 86_400_000L
    val zone = TimeZone.getDefault()
    val locale = LocalConfiguration.current.locales[0]
    val today = Math.floorDiv(now + zone.getOffset(now), day)
    val that = Math.floorDiv(ms + zone.getOffset(ms), day)
    return when (that) {
        today -> stringResource(R.string.divider_today, clockOf(ms))
        today - 1 -> stringResource(R.string.divider_yesterday, clockOf(ms))
        else -> SimpleDateFormat(if (locale.language == "zh") "M月d日 HH:mm" else "MMM d HH:mm", locale).format(Date(ms))
    }
}
