package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.SheetTitle

/** pi's thinking scale, as on the desktop (`THINKING_LEVELS`). Names stay English. */
val THINKING_LEVELS = listOf("off", "minimal", "low", "medium", "high", "xhigh", "max")

fun thinkingLabel(level: String?): String = when (level) {
    null, "" -> "Off"
    "xhigh" -> "XHigh"
    else -> level.replaceFirstChar { it.uppercase() }
}

@Composable
private fun thinkingDesc(level: String): String = stringResource(
    when (level) {
        "off" -> R.string.think_off
        "minimal" -> R.string.think_minimal
        "low" -> R.string.think_low
        "medium" -> R.string.think_medium
        "high" -> R.string.think_high
        "xhigh" -> R.string.think_xhigh
        "max" -> R.string.think_max
        else -> R.string.think_unsupported
    },
)

/** A stop that is disabled on this model must never silently select a different level.
 * Keep labels from newer desktops, even before this client knows their descriptions. */
internal fun thinkingChoices(available: List<String>): List<String> {
    val choices = available.filter { it.isNotBlank() }.distinct()
    if (choices.isEmpty()) return THINKING_LEVELS
    return THINKING_LEVELS.filter { it in choices } + choices.filterNot { it in THINKING_LEVELS }
}

@Composable
fun ThinkingSheet(
    current: String?, available: List<String>, canWrite: Boolean, onCommit: (String) -> Unit,
    onDismiss: () -> Unit, notice: String? = null,
) {
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SheetTitle(stringResource(R.string.thinking), Modifier.weight(1f))
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
            }
            if (notice != null) Banner(notice)
            Text(stringResource(R.string.settings_thinking_hint), style = Pi.t.secondary, color = Pi.c.fg2,
                modifier = Modifier.padding(bottom = 12.dp))
            Column(Modifier.selectableGroup()) {
                for (level in thinkingChoices(available)) {
                    val chosen = (current ?: "off") == level
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 56.dp).clip(RoundedCornerShape(12.dp))
                            .background(if (chosen) Pi.c.blue.copy(alpha = .08f) else Color.Transparent)
                            .selectable(chosen, enabled = canWrite, role = Role.RadioButton) {
                                if (chosen) onDismiss() else onCommit(level)
                            }.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(thinkingLabel(level), style = Pi.t.bodyMedium, color = if (chosen) Pi.c.blue else Pi.c.fg,
                            modifier = Modifier.weight(.4f))
                        Text(if (level in THINKING_LEVELS) thinkingDesc(level) else "",
                            style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.weight(.6f))
                        if (chosen) PiIcon(PiIcons.Check, Pi.c.blue, 18.dp)
                    }
                }
            }
        }
    }
}
