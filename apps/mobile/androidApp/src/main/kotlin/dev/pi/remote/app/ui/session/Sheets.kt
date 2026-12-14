package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.saveable.rememberSaveable
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.SwitchOption
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.RoundedCornerShape
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.protocol.CapabilityRow
import dev.pi.remote.protocol.ModelListResult
import dev.pi.remote.protocol.PurgeStateResult

@Composable
fun purgeModeLabel(mode: String?): String = stringResource(
    when (mode) {
        "append" -> R.string.purge_mode_append
        "strict" -> R.string.purge_mode_strict
        else -> R.string.purge_mode_replace
    },
)

private fun tokenLabel(tokens: Int): String = if (tokens < 1000) tokens.toString() else "%.1fk".format(tokens / 1000.0)

@Composable
fun ToolsSheet(
    caps: List<CapabilityRow>,
    cacheMode: String?,
    canWrite: Boolean,
    onCapability: (String, Boolean) -> Unit,
    onCache: (String) -> Unit,
    onDismiss: () -> Unit,
    purgeSummary: String? = null,
    onOpenPurge: (() -> Unit)? = null,
    notice: String? = null,
) {
    val browser = caps.firstOrNull { it.id == "browser" }
    val chrome = caps.firstOrNull { it.id == "chrome" }
    val active = caps.filter { it.enabled && it.available && !(it.id == "browser" && chrome?.enabled == true) }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)
            .padding(bottom = 18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SheetTitle(stringResource(R.string.chat_tools))
            if (notice != null) Banner(notice)
            Text(
                if (active.isEmpty()) stringResource(R.string.settings_tools_off)
                else stringResource(R.string.settings_tools_summary, active.size, tokenLabel(active.sumOf { it.promptTokens })),
                style = Pi.t.secondary, color = Pi.c.fg2,
            )
            Text(stringResource(R.string.tools_session), style = Pi.t.meta, color = Pi.c.fg3,
                modifier = Modifier.padding(top = 10.dp))
            for ((id, title, hint) in listOf(
                Triple("canvas", R.string.tool_canvas, R.string.tool_canvas_desc),
                Triple("pi-ui", R.string.tool_piui, R.string.tool_piui_desc),
            )) {
                val tool = caps.firstOrNull { it.id == id } ?: continue
                val detail = if (tool.available) stringResource(R.string.tool_tokens, tokenLabel(tool.promptTokens))
                    else stringResource(R.string.settings_tool_unavailable)
                SwitchOption(stringResource(title), tool.enabled, { onCapability(id, it) },
                    description = stringResource(hint) + "\n" + detail, enabled = canWrite && (tool.available || tool.enabled))
            }
            if (browser != null || chrome != null) {
                val provider = chrome?.takeIf { it.enabled } ?: browser?.takeIf { it.enabled }
                val current = provider?.id ?: "off"
                Text(stringResource(R.string.tool_browser), style = Pi.t.body, color = Pi.c.fg)
                Text(stringResource(R.string.tool_browser_desc), style = Pi.t.secondary, color = Pi.c.fg2)
                Segmented(
                    options = buildList {
                        add("off" to stringResource(R.string.tool_browser_off))
                        if (browser != null) add("browser" to stringResource(R.string.tool_browser_builtin))
                        if (chrome != null) add("chrome" to stringResource(R.string.tool_browser_chrome))
                    },
                    selected = current,
                    onSelect = { next ->
                        if (next == "off") provider?.let { onCapability(it.id, false) }
                        else onCapability(next, true)
                    },
                    fill = true, modifier = Modifier.fillMaxWidth(), enabled = canWrite,
                    disabledOptions = listOfNotNull(browser, chrome).filterNot { it.available }.mapTo(mutableSetOf()) { it.id },
                )
                if (provider != null && provider.available) {
                    val tokens = tokenLabel(provider.promptTokens)
                    val core = provider.coreTools
                    Text(if (core == null) stringResource(R.string.tool_tokens, tokens)
                        else stringResource(R.string.tool_deferred_meta, core, provider.tools, tokens),
                        style = Pi.t.meta, color = Pi.c.fg2)
                }
                for (row in listOfNotNull(browser, chrome).filterNot { it.available }) {
                    val reason = when (row.reason) {
                        "extension-disconnected" -> R.string.tool_chrome_disconnected
                        "browser-panel-off" -> R.string.tool_browser_panel_off
                        else -> R.string.settings_tool_unavailable
                    }
                    Text(stringResource(reason), style = Pi.t.meta, color = Pi.c.fg2)
                }
            }
            if (onOpenPurge != null) OptionAction(
                PiIcons.User, stringResource(R.string.chat_persona), onOpenPurge,
                description = purgeSummary ?: stringResource(R.string.purge_short_off), navigate = true,
            )
            Hairline(Modifier.padding(vertical = 8.dp))
            Text(stringResource(R.string.tools_global), style = Pi.t.meta, color = Pi.c.fg3)
            Text(stringResource(R.string.cache), style = Pi.t.body, color = Pi.c.fg)
            Text(stringResource(R.string.cache_desc), style = Pi.t.secondary, color = Pi.c.fg2)
            val mode = cacheMode ?: "streaming"
            Segmented(
                listOf("off" to stringResource(R.string.cache_off), "streaming" to stringResource(R.string.cache_streaming),
                    "idle" to stringResource(R.string.cache_idle)),
                mode, onCache, fill = true, modifier = Modifier.fillMaxWidth(), enabled = canWrite && cacheMode != null,
            )
            Text(
                stringResource(when (mode) {
                    "off" -> R.string.cache_off_hint
                    "idle" -> R.string.cache_idle_hint
                    else -> R.string.cache_streaming_hint
                }), style = Pi.t.secondary, color = Pi.c.fg2,
            )
        }
    }
}

@Composable
fun PurgeSheet(
    state: PurgeStateResult?,
    draftEnabled: Boolean,
    draftPersonaId: String,
    draftMode: String,
    canWrite: Boolean,
    onToggle: (Boolean) -> Unit,
    onSelectPersona: (String) -> Unit,
    onSelectMode: (String) -> Unit,
    onDismiss: () -> Unit,
    midSession: Boolean = false,
    notice: String? = null,
) {
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().heightIn(max = 680.dp).verticalScroll(rememberScrollState()).padding(bottom = 18.dp)) {
            SheetTitle(stringResource(R.string.chat_persona), Modifier.padding(horizontal = 20.dp))
            if (notice != null) Banner(notice)
            if (state == null || state.personas.isEmpty()) {
                Text(stringResource(R.string.settings_persona_none), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.padding(20.dp))
                return@Column
            }
            if (midSession) {
                Text(
                    stringResource(R.string.purge_cache_break_warn),
                    style = Pi.t.small.copy(color = Pi.c.warn),
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
                )
            }

            SwitchOption(stringResource(R.string.purge_enable), draftEnabled, onToggle,
                Modifier.padding(horizontal = 20.dp), stringResource(R.string.purge_enable_desc), enabled = canWrite)

            Text(stringResource(R.string.purge_mode), style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(start = 20.dp, top = 8.dp, bottom = 6.dp))
            Column(Modifier.padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Segmented(
                    options = listOf(
                        "replace" to stringResource(R.string.purge_mode_replace),
                        "append" to stringResource(R.string.purge_mode_append),
                        "strict" to stringResource(R.string.purge_mode_strict),
                    ),
                    selected = draftMode,
                    onSelect = onSelectMode, enabled = canWrite,
                    fill = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    stringResource(
                        when (draftMode) {
                            "append" -> R.string.purge_mode_append_hint
                            "strict" -> R.string.purge_mode_strict_hint
                            else -> R.string.purge_mode_replace_hint
                        },
                    ),
                    style = Pi.t.meta.copy(color = Pi.c.fg3),
                )
            }

            if (state.personas.isNotEmpty()) {
                Hairline(Modifier.padding(horizontal = 20.dp, vertical = 12.dp))
                Text(stringResource(R.string.purge_preset), style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(start = 20.dp, bottom = 4.dp))
                val chosenId = state.personas.firstOrNull { it.id == draftPersonaId }?.id ?: state.defaultPersonaId
                for (p in state.personas) {
                    val on = p.id == chosenId
                    Row(
                        Modifier.fillMaxWidth().background(if (on && draftEnabled) Pi.c.surface else Color.Transparent)
                            .selectable(on, enabled = canWrite, role = Role.RadioButton) { onSelectPersona(p.id) }
                            .heightIn(min = 48.dp).padding(horizontal = 20.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(p.name, style = Pi.t.body, color = if (on && draftEnabled) Pi.c.blue else Pi.c.fg)
                            p.description?.takeIf { it.isNotBlank() }?.let {
                                Text(it, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        if (on) PiIcon(PiIcons.Check, if (draftEnabled) Pi.c.fg else Pi.c.fg3, 14.dp)
                    }
                }
            }
        }
    }
}

/**
 * Model list grouped like the desktop picker sorts it: custom (models.json) first, then API-key
 * providers, then models from an OAuth sign-in. Thinking has its own sheet ([ThinkingSheet]).
 */
@Composable
fun ModelSheet(
    models: ModelListResult?, canWrite: Boolean, onModel: (String) -> Unit, onDismiss: () -> Unit,
    loading: Boolean = false, notice: String? = null, onRetry: (() -> Unit)? = null,
) {
    var query by rememberSaveable { mutableStateOf("") }
    val all = models?.models.orEmpty()
    val found = remember(all, query) {
        val term = query.trim()
        all.filter { row -> listOfNotNull(row.id, row.name, row.provider).any { it.contains(term, ignoreCase = true) } }
            .distinctBy { it.id }.groupBy { it.group ?: "apiKey" }
    }
    val groups = listOf("custom", "apiKey", "login")
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().heightIn(max = 660.dp).padding(horizontal = 18.dp).padding(bottom = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SheetTitle(stringResource(R.string.model), Modifier.weight(1f))
                if (loading) Spinner()
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
            }
            if (notice != null) Banner(notice)
            if (all.size > 6 || query.isNotEmpty()) SearchInput(query, { query = it }, stringResource(R.string.settings_model_search))
            if (found.isEmpty()) {
                Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(stringResource(when {
                        loading -> R.string.settings_model_loading
                        models == null -> R.string.settings_model_issue
                        all.isEmpty() -> R.string.settings_model_empty
                        else -> R.string.settings_model_no_matches
                    }), style = Pi.t.body, color = Pi.c.fg2)
                    if (models == null && !loading && onRetry != null && canWrite)
                        QuietButton(stringResource(R.string.conn_retry), onRetry, color = Pi.c.blue)
                }
            } else LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false).selectableGroup()) {
                for (group in groups + (found.keys - groups.toSet())) {
                    val entries = found[group] ?: continue
                    item {
                        Text(stringResource(when (group) {
                            "custom" -> R.string.model_group_custom
                            "apiKey" -> R.string.model_group_key
                            "login" -> R.string.model_group_login
                            else -> R.string.settings_model_unknown
                        }), style = Pi.t.meta, color = Pi.c.fg3, modifier = Modifier.padding(start = 10.dp, top = 16.dp, bottom = 4.dp))
                    }
                    items(entries, key = { it.id }) { m ->
                        val chosen = m.id == models?.current
                        Row(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                .background(if (chosen) Pi.c.blue.copy(alpha = .08f) else Color.Transparent)
                                .selectable(chosen, enabled = canWrite, role = Role.RadioButton) {
                                    if (chosen) onDismiss() else onModel(m.id)
                                }.heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(m.name?.takeIf { it.isNotBlank() } ?: m.id.substringAfter('/'), style = Pi.t.bodyMedium,
                                    color = if (chosen) Pi.c.blue else Pi.c.fg)
                                val provider = m.provider ?: m.id.substringBefore('/', "")
                                if (provider.isNotBlank()) Text(provider, style = Pi.t.secondary, color = Pi.c.fg2)
                            }
                            if (chosen) PiIcon(PiIcons.Check, Pi.c.blue, 18.dp)
                        }
                    }
                }
            }
        }
    }
}
