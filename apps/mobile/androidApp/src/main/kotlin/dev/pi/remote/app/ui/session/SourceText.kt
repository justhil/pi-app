package dev.pi.remote.app.ui.session

import dev.pi.remote.app.ui.rich.FileTarget

internal data class SourceRow(val number: Int, val continuation: Boolean, val text: String)

/**
 * The host may send 8 MiB. Avoid String.lines() creating millions of Strings, or passing a
 * whole minified document as one Compose paragraph. Keep a checkpoint every 64 visual rows.
 * Line numbers, selections, search and quotes always refer to the original file.
 */
internal class SourceText(private val body: String) {
    private data class Mark(val offset: Int, val row: Int, val number: Int)
    private val marks = mutableListOf<Mark>()
    val rowCount: Int
    val lineCount: Int

    init {
        var offset = 0
        var row = 0
        var number = 0
        var startsLine = true
        while (offset < body.length) {
            if (startsLine) number++
            if (row % STEP == 0) marks.add(Mark(offset, row, number))
            val end = stop(offset)
            startsLine = end < body.length && isBreak(end)
            offset = after(end)
            row++
        }
        lineCount = number
        rowCount = row
    }

    private fun isBreak(i: Int) = body[i] == '\n' || body[i] == '\r'

    private fun stop(start: Int): Int {
        val limit = minOf(body.length, start + CHUNK)
        var i = start
        while (i < limit && !isBreak(i)) i++
        if (i < body.length && i == limit && body[i - 1].isHighSurrogate() && body[i].isLowSurrogate()) i--
        return i
    }

    private fun after(end: Int): Int = when {
        end == body.length || !isBreak(end) -> end
        body[end] == '\r' && body.getOrNull(end + 1) == '\n' -> end + 2
        else -> end + 1
    }

    fun row(index: Int): SourceRow {
        require(index in 0 until rowCount)
        var (offset, row, number) = marks[index / STEP]
        while (row++ < index) {
            val end = stop(offset)
            offset = after(end)
            if (offset != end) number++
        }
        return SourceRow(number, offset > 0 && !isBreak(offset - 1), body.substring(offset, stop(offset)))
    }

    private fun first(number: Int): Mark {
        require(number in 1..lineCount)
        var left = 0
        var right = marks.size
        while (left < right) {
            val mid = (left + right) ushr 1
            if (marks[mid].number < number) left = mid + 1 else right = mid
        }
        var (offset, row, current) = marks[(left - 1).coerceAtLeast(0)]
        while (current < number) {
            val end = stop(offset)
            offset = after(end)
            if (offset != end) current++
            row++
        }
        return Mark(offset, row, number)
    }

    fun rowFor(number: Int): Int = first(number).row

    /** A missing range (including a server-truncated file) must never silently cite its last line. */
    fun selection(target: FileTarget): ReviewSelection? {
        val start = target.lineStart ?: return null
        val end = target.lineEnd ?: start
        if (start !in 1..lineCount || end !in start..lineCount) return null
        return ReviewSelection(start, end)
    }

    /** One hit per matching line. #42 and #L42 jump directly. Return row indices for LazyColumn. */
    fun search(input: String): List<Int> {
        val q = input.trim()
        if (q.isEmpty()) return emptyList()
        if (q.startsWith('#')) {
            val line = q.substring(1).removePrefix("L").removePrefix("l").toIntOrNull()
            if (line != null) return if (line in 1..lineCount) listOf(rowFor(line)) else emptyList()
        }
        val matches = mutableListOf<Int>()
        var offset = 0
        var row = 0
        var match = body.indexOf(q, ignoreCase = true)
        var matched = false
        while (match >= 0 && offset < body.length && matches.size <= MAX_HITS) {
            val end = stop(offset)
            val next = after(end)
            if (!matched && match < end) {
                matches.add(row)
                matched = true
            }
            if (next != end) {
                if (matched) match = body.indexOf(q, startIndex = next, ignoreCase = true)
                matched = false
            }
            offset = next
            row++
        }
        return matches
    }

    fun text(lines: IntRange): String {
        val start = first(lines.first).offset
        var end = if (lines.last == lineCount) body.length else first(lines.last + 1).offset
        if (end > start && body[end - 1] == '\n') end--
        if (end > start && body[end - 1] == '\r') end--
        return body.substring(start, end)
    }

    fun quote(lines: IntRange): List<String> {
        val out = mutableListOf<String>()
        var offset = first(lines.first).offset
        repeat(minOf(QUOTE_LINES + 1, lines.last - lines.first + 1)) {
            val start = offset
            while (offset < body.length && offset - start < 2049 && !isBreak(offset)) offset++
            out.add(body.substring(start, offset))
            if (offset - start > 2048) return out
            offset = after(offset)
        }
        return out
    }

    companion object {
        private const val STEP = 64
        private const val CHUNK = 512
        const val MAX_HITS = 10_000
    }
}
