package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasStrokeBBox

/** Only collapse the exact attachment emitted by buildAiBoardContextPrompt. The conversation
 * keeps the complete original string for message detail, copy, export and model replay. */
data class CanvasQuote(
    val header: String,
    val board: String,
    val version: Int,
    val region: CanvasStrokeBBox?,
    val page: Int?,
    val cards: List<String>,
) {
    fun matches(id: String, revision: Int?): Boolean = board == id && (revision ?: 1) == version

    companion object {
        internal const val PREFIX = "[Canvas] boardId: "
        internal const val HINT = "Use canvas_read if needed. For edits use canvas_update on this board, omit new card coordinates."
        private const val COORD = "(-?\\d{1,10})"
        private const val BOX = "$COORD,$COORD\\.\\.$COORD,$COORD"
        private val box = Regex(BOX)
        private val ink = Regex("inkRegions:( ink-region-\\d{1,2}=$BOX){1,3}")
        private val selected = Regex(" \\(\\d{1,9} selected\\)")

        fun split(body: String): Pair<String, CanvasQuote?> {
            if (!body.endsWith("\n$HINT")) return body to null
            val start = body.lastIndexOf("\n\n$PREFIX")
            if (start < 0 || body.length - start > 2048) return body to null
            val lines = body.substring(start + 2).lines()
            if (lines.size != 2 && !(lines.size == 3 && ink.matches(lines[1]))) return body to null
            val quote = parse(lines.first()) ?: return body to null
            return body.substring(0, start) to quote
        }

        /** The navigation argument contains the bounded selection header, never the user's prompt. */
        fun parse(header: String): CanvasQuote? {
            if (header.length > 1536 || !header.startsWith(PREFIX) || header.any { it == '\r' || it == '\n' }) return null
            var at = PREFIX.length
            fun take(s: String): Boolean {
                if (!header.startsWith(s, at)) return false
                at += s.length
                return true
            }
            fun number(): Int? {
                val start = at
                while (at < header.length && header[at] in '0'..'9') at++
                return header.substring(start, at).toIntOrNull()?.takeIf { it > 0 }
            }
            fun quoted(): String? {
                if (!take("\"")) return null
                val value = StringBuilder()
                while (at < header.length) {
                    val char = header[at++]
                    when (char) {
                        '"' -> return value.toString().takeIf { it.isNotBlank() }
                        '\\' -> if (at < header.length && (header[at] == '"' || header[at] == '\\')) value.append(header[at++]) else return null
                        else -> value.append(char)
                    }
                }
                return null
            }
            val board = quoted() ?: return null
            val version = if (take(" v")) number() ?: return null else 1
            val page = if (take(" page=")) number() ?: return null else null
            val region = if (take(" region=")) {
                val raw = header.substring(at).substringBefore(' ')
                val match = box.matchEntire(raw) ?: return null
                val coordinates = match.groupValues.drop(1).map { it.toIntOrNull()?.toDouble() ?: return null }
                at += raw.length
                CanvasStrokeBBox(coordinates[0], coordinates[1], coordinates[2], coordinates[3])
            } else null
            val cards = mutableListOf<String>()
            if (take(" cards=")) {
                do {
                    if (cards.size >= 8) return null
                    cards.add(quoted() ?: return null)
                } while (take(","))
            }
            if (at < header.length && !selected.matches(header.substring(at))) return null
            return CanvasQuote(header, board, version, region, page, cards)
        }
    }
}
