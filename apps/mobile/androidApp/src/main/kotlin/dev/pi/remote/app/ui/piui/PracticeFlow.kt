package dev.pi.remote.app.ui.piui

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class PracticeOption(val text: String, val next: String? = null, val explanation: String? = null)

internal data class PracticeQuestion(
    val id: String?, val text: String, val options: List<PracticeOption>, val next: String?,
    val solution: Set<Int>?, val explanation: String?, val image: String?,
) {
    val multi get() = (solution?.size ?: 0) > 1
    fun explanationFor(picked: Set<Int>) = picked.singleOrNull()?.let { options.getOrNull(it)?.explanation } ?: explanation
}

internal class PracticeFlow private constructor(val questions: List<PracticeQuestion>, val step: Boolean) {
    private val indices = questions.mapIndexedNotNull { i, q -> q.id?.let { it to i } }.toMap()

    fun next(current: Int, picks: Set<Int>): Int {
        val q = questions[current]
        val target = picks.singleOrNull()?.let { q.options.getOrNull(it)?.next } ?: q.next
        return when {
            target.equals("end", ignoreCase = true) -> questions.size
            else -> indices[target] ?: current + 1
        }
    }

    companion object {
        private val prefix = Regex("""^\s*\(?([A-Za-z])[).:：、．]\s*""")
        private val letter = Regex("""^\(?([A-Za-z])\)?[.:：、．]?$""")
        private fun String.optionIndex() = first().uppercaseChar() - 'A'

        private fun question(raw: JsonObject): PracticeQuestion? {
            val text = raw.str("question")?.takeUnless { it.isBlank() } ?: return null
            val entries = raw.arr("options")
            if (entries.size !in 2..10) return null
            val original = entries.map { entry ->
                when (entry) {
                    is JsonPrimitive -> entry.takeIf { it.isString }?.content
                    is JsonObject -> entry.str("text")
                    else -> null
                }?.takeIf { it.isNotBlank() } ?: return null
            }
            val prefixed = original.indices.all { prefix.find(original[it])?.groupValues?.get(1)?.optionIndex() == it }
            val choices = entries.mapIndexed { i, entry ->
                val rich = entry as? JsonObject
                PracticeOption(if (prefixed) original[i].replaceFirst(prefix, "") else original[i],
                    rich?.str("next"), rich?.str("explanation"))
            }
            fun resolve(answer: JsonElement): Int? {
                val primitive = answer as? JsonPrimitive ?: return null
                if (!primitive.isString) {
                    val number = primitive.asNumber() ?: return null
                    return number.toInt().takeIf { it.toDouble() == number && it in choices.indices }
                }
                val value = primitive.content.trim()
                val exact = original.indexOfFirst { it.trim().equals(value, true) }
                if (exact >= 0) return exact
                val stripped = choices.indexOfFirst { it.text.trim().equals(value, true) }
                if (stripped >= 0) return stripped
                val index = letter.matchEntire(value)?.groupValues?.get(1)?.optionIndex() ?: value.toIntOrNull()
                return index?.takeIf { it in choices.indices }
            }
            val answers = when (val a = raw["answer"]) {
                null, JsonNull -> emptyList()
                is JsonArray -> a
                else -> listOf(a)
            }
            val resolved = answers.mapNotNull(::resolve)
            // Never grade a partially parsed multiple answer as if it were a complete one.
            val key = resolved.toSet().takeIf { it.isNotEmpty() && resolved.size == answers.size }
            return PracticeQuestion(raw.str("id"), text, choices, raw.str("next"), key,
                raw.str("explanation"), raw.str("image"))
        }

        fun parse(props: JsonObject): PracticeFlow? {
            val raw = props.arr("questions")
            if (raw.size !in 1..50) return null
            val questions = raw.map { question(it as? JsonObject ?: return null) ?: return null }
            val ids = questions.mapNotNull { it.id }
            if (ids.distinct().size != ids.size) return null
            val branches = questions.flatMap { q -> listOfNotNull(q.next) + q.options.mapNotNull { it.next } }
            if (branches.any { !it.equals("end", true) && it !in ids }) return null
            val mode = props.str("mode") ?: if (questions.size > 3) "step" else "list"
            return PracticeFlow(questions, branches.isNotEmpty() || mode == "step")
        }
    }
}

/** Save indices only. Model text, pictures and explanations are already in the message. */
internal data class Attempt(
    val picks: Map<Int, Set<Int>> = emptyMap(), val checked: Set<Int> = emptySet(),
    val trail: List<Int> = listOf(0), val done: Boolean = false,
) {
    val current get() = trail.last()

    fun pick(flow: PracticeFlow, index: Int, choice: Int): Attempt {
        val q = flow.questions.getOrNull(index) ?: return this
        if (choice !in q.options.indices || index in checked || done) return this
        val old = picks[index].orEmpty()
        val next = when {
            !q.multi -> setOf(choice)
            choice in old -> old - choice
            else -> old + choice
        }
        return copy(picks = if (next.isEmpty()) picks - index else picks + (index to next))
    }

    fun check(index: Int): Attempt = if (picks[index].isNullOrEmpty()) this else copy(checked = checked + index)
    fun edit(index: Int) = copy(checked = checked - index, done = false)

    fun advance(flow: PracticeFlow): Attempt {
        if (current !in checked || done) return this
        val next = flow.next(current, picks[current].orEmpty())
        return when {
            next in trail -> this
            next !in flow.questions.indices -> copy(done = true)
            else -> copy(trail = trail + next)
        }
    }

    fun back() = when {
        done -> copy(done = false)
        trail.size == 1 -> this
        else -> copy(trail = trail.dropLast(1))
    }

    fun score(flow: PracticeFlow): Pair<Int, Int> {
        val visited = if (flow.step) trail else flow.questions.indices.toList()
        val graded = visited.filter { it in checked && flow.questions[it].solution != null }
        return graded.count { flow.questions[it].solution == picks[it] } to graded.size
    }

    fun save(): IntArray {
        val state = IntArray(51 + trail.size)
        state[0] = if (done) 1 else 0
        picks.forEach { (q, chosen) ->
            state[q + 1] = chosen.fold(if (q in checked) CHECKED else 0) { mask, i -> mask or (1 shl i) }
        }
        trail.forEachIndexed { i, item -> state[i + 51] = item }
        return state
    }

    companion object {
        private const val CHECKED = 1 shl 10
        fun restore(flow: PracticeFlow, saved: IntArray): Attempt {
            val trail = saved.drop(51)
            if (trail.firstOrNull() != 0 || trail.any { it !in flow.questions.indices } || trail.toSet().size != trail.size) {
                return Attempt()
            }
            val picks = mutableMapOf<Int, Set<Int>>()
            val checked = mutableSetOf<Int>()
            flow.questions.forEachIndexed { i, q ->
                val mask = saved[i + 1]
                val entries = q.options.indices.filter { mask and (1 shl it) != 0 }.toSet()
                if (entries.isNotEmpty()) {
                    picks[i] = entries
                    if (mask and CHECKED != 0) checked += i
                }
            }
            return Attempt(picks, checked, trail, saved[0] == 1)
        }
    }
}

internal data class Decision(val text: String, val detail: String?, val labels: List<String>, val links: List<Int>)
internal class Decisions(val nodes: List<Decision>, val start: Int) {
    companion object {
        fun parse(props: JsonObject): Decisions? {
            val raw = props.objs("nodes")
            if (raw.size !in 1..200 || raw.size != props.arr("nodes").size) return null
            val ids = raw.map { it.str("id")?.takeIf(String::isNotBlank) ?: return null }
            if (ids.distinct().size != ids.size) return null
            val positions = ids.withIndex().associate { it.value to it.index }
            val nodes = raw.map { node ->
                val options = node.objs("options")
                if (node.arr("options").size != options.size) return null
                Decision(node.str("text") ?: return null, node.str("detail"),
                    options.map { it.str("label") ?: return null },
                    options.map { positions[it.str("next")] ?: return null })
            }
            return Decisions(nodes, positions[props.str("start")] ?: 0)
        }
    }
}
