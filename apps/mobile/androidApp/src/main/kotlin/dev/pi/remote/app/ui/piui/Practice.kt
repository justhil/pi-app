package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.copyText
import kotlinx.serialization.json.JsonObject

@Composable
private fun ResetPractice(reset: () -> Unit) {
    var prompt by rememberSaveable { mutableStateOf(false) }
    IconAction(PiIcons.Refresh, stringResource(R.string.piui_restart), { prompt = true }, size = 16.dp)
    if (prompt) ConfirmActionSheet(stringResource(R.string.practice_reset), stringResource(R.string.practice_reset_body),
        stringResource(R.string.piui_restart), { prompt = false; reset() }, { prompt = false })
}

@Composable
fun DecisionTree(props: JsonObject) {
    val tree = remember(props) { Decisions.parse(props) }
        ?: return Fallback(stringResource(R.string.piui_invalid), props.toString())
    var path by rememberSaveable(props) { mutableStateOf(intArrayOf(tree.start)) }
    var choices by rememberSaveable(props) { mutableStateOf(intArrayOf()) }
    val current = tree.nodes[path.last()]
    val context = LocalContext.current
    val review = choices.indices.map { i -> tree.nodes[path[i]].labels[choices[i]] }
    BlockCard {
        Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
            BlockHeader(props.str("title") ?: stringResource(R.string.practice_tree)) {
                if (path.size > 1) {
                    IconAction(PiIcons.Copy, stringResource(R.string.copy), {
                        context.copyText((review + current.text + listOfNotNull(current.detail)).joinToString("\n"))
                    }, size = 16.dp)
                    ResetPractice { path = intArrayOf(tree.start); choices = intArrayOf() }
                }
            }
            if (review.isNotEmpty()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    QuietButton(stringResource(R.string.piui_back), {
                        path = path.copyOf(path.size - 1)
                        choices = choices.copyOf(choices.size - 1)
                    }, icon = PiIcons.ChevronLeft)
                    Text(review.takeLast(3).joinToString("  ›  "), style = Pi.t.meta, color = Pi.c.fg2,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                }
            }
            Column(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(current.text, style = Pi.t.bodyMedium, color = Pi.c.fg)
                current.detail?.let { Text(it, style = Pi.t.secondary, color = Pi.c.fg2) }
            }
            current.labels.forEachIndexed { i, label ->
                val target = current.links[i]
                val previous = path.indexOf(target)
                val cycle = previous == path.lastIndex
                Hairline()
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = !cycle, role = Role.Button) {
                    if (tree.nodes[path.last()] === current) {
                        if (previous >= 0) {
                            path = path.copyOf(previous + 1)
                            choices = choices.copyOf(previous)
                        } else {
                            choices += i
                            path += target
                        }
                    }
                }.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(label, style = Pi.t.body, color = if (cycle) Pi.c.fg2 else Pi.c.fg)
                        if (cycle) Text(stringResource(R.string.practice_loop), style = Pi.t.meta, color = Pi.c.warn)
                    }
                    PiIcon(if (previous >= 0) PiIcons.Undo else PiIcons.ChevronRight, Pi.c.fg2, 17.dp)
                }
            }
        }
    }
}

@Composable
fun Quiz(props: JsonObject) {
    val flow = remember(props) { PracticeFlow.parse(props) }
        ?: return Fallback(stringResource(R.string.piui_invalid), props.toString())
    var state by rememberSaveable(props, stateSaver = Saver<Attempt, IntArray>(
        save = { it.save() }, restore = { Attempt.restore(flow, it) },
    )) { mutableStateOf(Attempt()) }
    var page by rememberSaveable(props) { mutableIntStateOf(0) }
    val total = flow.questions.size
    val done = if (flow.step) state.done else state.checked.size == total
    val answered = if (flow.step) state.trail.count { it in state.checked } else state.checked.size
    val (score, graded) = state.score(flow)
    val current = state.current
    val start = if (flow.step) current else page * 3
    val end = if (flow.step) current + 1 else minOf(start + 3, total)
    BlockCard {
        Column(Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
            BlockHeader(props.str("title") ?: stringResource(R.string.practice_title)) {
                if (!done) Text(if (flow.step) stringResource(R.string.practice_step, state.trail.size)
                    else "$answered / $total", style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.padding(end = 6.dp))
                if (state.picks.isNotEmpty()) ResetPractice { state = Attempt(); page = 0 }
            }
            if (done) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.practice_finished, answered), color = Pi.c.fg2, style = Pi.t.secondary)
                    if (graded > 0) Text(stringResource(R.string.practice_score, score, graded), style = Pi.t.title, color = Pi.c.fg)
                }
            }
            if (flow.step && done) {
                QuietButton(stringResource(R.string.practice_review), { state = state.back() }, icon = PiIcons.ChevronLeft, color = Pi.c.blue)
            } else {
                for (i in start until end) {
                    if (i != start) Hairline()
                    PracticeItem(flow.questions[i], state.picks[i].orEmpty(), i in state.checked, { state = state.pick(flow, i, it) },
                        { state = state.check(i) }, { state = state.edit(i) })
                }
                if (flow.step) {
                    val next = flow.next(current, state.picks[current].orEmpty())
                    val cycle = next in state.trail && current in state.checked
                    if (cycle) Text(stringResource(R.string.practice_loop), style = Pi.t.meta, color = Pi.c.warn, modifier = Modifier.padding(12.dp))
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (state.trail.size > 1) QuietButton(stringResource(R.string.practice_previous),
                            { state = state.back() }, icon = PiIcons.ChevronLeft)
                        Spacer(Modifier.weight(1f))
                        if (current in state.checked && !cycle) {
                            QuietButton(stringResource(if (next == total) R.string.practice_finish else R.string.practice_next),
                                { if (state.current == current) state = state.advance(flow) }, color = Pi.c.blue)
                        }
                    }
                } else if (total > 3) Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconAction(PiIcons.ChevronLeft, stringResource(R.string.practice_prev_page), { page-- }, enabled = page > 0)
                    Spacer(Modifier.weight(1f))
                    Text("${start + 1}–$end / $total", style = Pi.t.meta, color = Pi.c.fg2)
                    Spacer(Modifier.weight(1f))
                    IconAction(PiIcons.ChevronRight, stringResource(R.string.practice_next_page), { page++ }, enabled = end < total)
                }
            }
        }
    }
}

@Composable
private fun PracticeItem(
    q: PracticeQuestion, picked: Set<Int>, checked: Boolean, choose: (Int) -> Unit, check: () -> Unit, edit: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
        if (q.multi) Text(stringResource(R.string.practice_multi), style = Pi.t.meta, color = Pi.c.blue)
        Text(q.text, style = Pi.t.bodyMedium, color = Pi.c.fg)
        q.image?.let { image -> PictureSlot(image, q.text) }
        q.options.forEachIndexed { i, item ->
            val selected = i in picked
            val correct = checked && q.solution?.contains(i) == true
            val incorrect = checked && selected && q.solution != null && !correct
            val tone = when {
                correct -> Pi.c.addBg
                incorrect -> Pi.c.delBg
                selected -> Pi.c.blue.copy(alpha = .08f)
                else -> Color.Transparent
            }
            val shape = RoundedCornerShape(10.dp)
            val feedback = when {
                correct -> stringResource(R.string.practice_correct)
                incorrect -> stringResource(R.string.piui_wrong)
                selected -> stringResource(R.string.practice_selected)
                else -> null
            }
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(shape).background(tone)
                .border(1.dp, if (selected && !checked) Pi.c.blue else Pi.c.line, shape)
                .toggleable(selected, enabled = !checked, role = if (q.multi) Role.Checkbox else Role.RadioButton) { choose(i) }
                .semantics { if (feedback != null) stateDescription = feedback }.padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(('A' + i).toString(), style = Pi.t.meta, color = if (selected) Pi.c.blue else Pi.c.fg2)
                Text(item.text, style = Pi.t.body, color = Pi.c.fg, modifier = Modifier.weight(1f))
                if (correct || selected) PiIcon(if (incorrect) PiIcons.X else PiIcons.Check,
                    when { incorrect -> Pi.c.bad; correct -> Pi.c.ok; else -> Pi.c.blue }, 17.dp)
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (!checked) {
                Spacer(Modifier.weight(1f))
                QuietButton(stringResource(if (q.solution != null) R.string.piui_check else R.string.practice_submit),
                    check, color = Pi.c.blue, enabled = picked.isNotEmpty())
            } else {
                val right = q.solution == picked
                Text(stringResource(when { q.solution == null -> R.string.practice_selected; right -> R.string.piui_correct
                    else -> R.string.piui_wrong }), style = Pi.t.secondary, modifier = Modifier.weight(1f),
                    color = when { q.solution == null -> Pi.c.fg2; right -> Pi.c.ok; else -> Pi.c.bad })
                QuietButton(stringResource(R.string.report_change), edit, icon = PiIcons.Pencil)
            }
        }
        if (checked) q.explanationFor(picked)?.let { Text(it, color = Pi.c.fg2, style = Pi.t.secondary) }
    }
}
