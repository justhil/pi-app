package dev.pi.remote.app.ui.session

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.piui.display
import dev.pi.remote.protocol.ProseStep
import dev.pi.remote.protocol.Step
import dev.pi.remote.protocol.ThinkingStep
import dev.pi.remote.protocol.ToolStep
import dev.pi.remote.protocol.Turn

internal const val INLINE_STEPS = 8

internal fun activitySteps(steps: List<Step>, query: String, failedOnly: Boolean): List<Step> {
    val term = query.trim()
    if (term.isEmpty() && !failedOnly) return steps
    return steps.filter { step ->
        if (failedOnly && (step !is ToolStep || !step.failed)) return@filter false
        when {
            term.isEmpty() -> true
            step is ToolStep -> step.toolName.contains(term, true) || step.node.title.contains(term, true) ||
                step.node.fields["command"].display().contains(term, true) ||
                step.node.fields["path"].display().contains(term, true)
            step is ProseStep -> step.text.contains(term, true)
            step is ThinkingStep -> step.text.contains(term, true)
            else -> false
        }
    }
}

/** A long run should never inflate hundreds of rows inside one reverse-layout chat item. */
@Composable
internal fun ActivityLog(
    turn: Turn, online: Boolean, loadDetail: suspend (ToolStep) -> String?, onDismiss: () -> Unit,
) {
    var detail by rememberSaveable(turn.id) { mutableStateOf<String?>(null) }
    var query by rememberSaveable(turn.id) { mutableStateOf("") }
    var failedOnly by rememberSaveable(turn.id) { mutableStateOf(false) }
    val failures = remember(turn.steps) { turn.steps.count { it is ToolStep && it.failed } }
    val filter = failedOnly && failures > 0
    val shown = remember(turn.steps, query, filter) { activitySteps(turn.steps, query, filter) }
    ReaderDialog(onDismiss) {
        val focus = LocalFocusManager.current
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
                ReaderTitle(stringResource(R.string.detail_activity, turn.steps.size), null, Modifier.weight(1f))
                if (failures > 0) QuietButton(
                    if (filter) stringResource(R.string.detail_recent) else stringResource(R.string.detail_error_only, failures),
                    { failedOnly = !filter }, color = if (filter) Pi.c.blue else Pi.c.bad,
                )
            }
            Column(Modifier.widthIn(max = 820.dp).fillMaxWidth().padding(horizontal = 16.dp)) {
                SearchInput(query, { query = it.take(512) }, stringResource(R.string.detail_filter), Modifier.padding(bottom = 8.dp))
                if (shown.isEmpty()) Text(stringResource(R.string.detail_miss), color = Pi.c.fg2,
                    style = Pi.t.body, modifier = Modifier.padding(vertical = 18.dp))
                key(query, filter) {
                    LazyColumn(Modifier.fillMaxSize()) {
                        items(shown.size, key = { i -> shown[i].id }) { i ->
                            ActivityStep(shown[i], turn.activity.live, true) {
                                focus.clearFocus()
                                detail = it.id
                            }
                            Hairline()
                        }
                    }
                }
            }
        }
    }
    detail?.let { id ->
        val tools = remember(shown) { shown.filterIsInstance<ToolStep>() }
        val index = tools.indexOfFirst { it.id == id }
        if (index >= 0) {
            ToolDetails(tools, index, online, loadDetail, onDismiss = { detail = null }, onSelect = { detail = it.id })
        } else androidx.compose.runtime.LaunchedEffect(id) { detail = null }
    }
}
