package dev.pi.remote.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons

@Composable
internal fun SheetTitle(title: String, modifier: Modifier = Modifier) {
    Text(title, style = Pi.t.title, color = Pi.c.fg, modifier = modifier
        .semantics { heading() }.padding(top = 8.dp, bottom = 12.dp))
}

@Composable
internal fun OptionAction(
    icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    description: String? = null, navigate: Boolean = false, enabled: Boolean = true, tint: Color = Pi.c.fg,
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(10.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PiIcon(icon, when { !enabled -> Pi.c.fg3; tint == Pi.c.fg -> Pi.c.fg2; else -> tint }, 19.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(label, color = if (enabled) tint else Pi.c.fg3, style = Pi.t.body)
            if (description != null) Text(description, color = Pi.c.fg2, style = Pi.t.secondary)
        }
        if (navigate) PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 16.dp)
    }
}

@Composable
internal fun SwitchOption(
    label: String, on: Boolean, onChange: (Boolean) -> Unit, modifier: Modifier = Modifier,
    description: String? = null, enabled: Boolean = true,
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(10.dp))
            .toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = onChange),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(label, color = if (enabled) Pi.c.fg else Pi.c.fg3, style = Pi.t.body)
            if (description != null) Text(description, color = Pi.c.fg2, style = Pi.t.secondary)
        }
        QuietSwitch(on, null, label, enabled)
    }
}
