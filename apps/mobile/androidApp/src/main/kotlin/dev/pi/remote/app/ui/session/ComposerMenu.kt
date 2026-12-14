package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.SheetTitle

@Composable
internal fun ComposerMenu(
    online: Boolean, model: String?, thinking: String?, tools: Int, persona: String?,
    onCamera: () -> Unit, onPhotos: () -> Unit, onFiles: () -> Unit, onProject: () -> Unit,
    onCommands: () -> Unit, onModel: () -> Unit, onThinking: () -> Unit, onTools: () -> Unit,
    onPersona: (() -> Unit)?, onCanvas: (() -> Unit)?, onDismiss: () -> Unit,
) {
    fun pick(action: () -> Unit): () -> Unit = { onDismiss(); action() }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 16.dp)) {
            SheetTitle(stringResource(R.string.chat_more))
            Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                AddSource(PiIcons.Camera, stringResource(R.string.attach_camera), pick(onCamera))
                AddSource(PiIcons.Image, stringResource(R.string.attach_photos), pick(onPhotos))
                AddSource(PiIcons.Paperclip, stringResource(R.string.attach_files), pick(onFiles))
            }
            OptionAction(PiIcons.At, stringResource(R.string.chat_project_file), pick(onProject),
                navigate = true, enabled = online)
            if (onCanvas != null) OptionAction(PiIcons.Board, stringResource(R.string.chat_open_canvas), pick(onCanvas), navigate = true)
            OptionAction(PiIcons.Slash, stringResource(R.string.slash_open), pick(onCommands), navigate = true)
            Hairline(Modifier.padding(vertical = 5.dp))
            ComposerOption(PiIcons.Sparkles, stringResource(R.string.model), model, pick(onModel))
            if (!thinking.isNullOrBlank()) ComposerOption(PiIcons.Bulb, stringResource(R.string.thinking), thinking, pick(onThinking))
            ComposerOption(PiIcons.Sliders, stringResource(R.string.chat_tools), tools.toString(), pick(onTools))
            if (onPersona != null) ComposerOption(PiIcons.User, stringResource(R.string.chat_persona), persona, pick(onPersona))
        }
    }
}

@Composable
private fun RowScope.AddSource(icon: ImageVector, label: String, action: () -> Unit) {
    Column(Modifier.weight(1f).heightIn(min = 78.dp).clip(RoundedCornerShape(14.dp))
        .background(Pi.c.surface).clickable(role = Role.Button, onClick = action).padding(vertical = 12.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically)) {
        PiIcon(icon, Pi.c.fg, 22.dp)
        Text(label, color = Pi.c.fg, style = Pi.t.secondary, textAlign = TextAlign.Center)
    }
}

@Composable
private fun ComposerOption(icon: ImageVector, label: String, value: String?, action: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(10.dp))
        .clickable(role = Role.Button, onClick = action).padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        PiIcon(icon, Pi.c.fg2, 19.dp)
        Text(label, style = Pi.t.body, color = Pi.c.fg)
        Text(value.orEmpty(), style = Pi.t.secondary, color = Pi.c.fg2, textAlign = TextAlign.End,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 16.dp)
    }
}
