package dev.pi.remote.app.ui.inbox

import android.Manifest
import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import dev.pi.remote.R
import dev.pi.remote.app.data.RunNotifier
import dev.pi.remote.app.data.UiPrefs
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.SwitchOption
import dev.pi.remote.app.widget.PiRemoteWidget

@Composable
internal fun ActivityOptions(prefs: UiPrefs, onDismiss: () -> Unit) {
    val c = LocalContext.current
    val manager = remember(c) { c.getSystemService(NotificationManager::class.java) }
    val widgets = remember(c) { AppWidgetManager.getInstance(c) }
    val names by prefs.outsideNames.collectAsState()
    var enabled by remember { mutableStateOf(false) }
    var channel by remember { mutableStateOf(false) }
    var promotable by remember { mutableStateOf(false) }
    var request by remember { mutableStateOf(false) }
    var pin by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun refresh() {
        enabled = manager.areNotificationsEnabled()
        channel = manager.getNotificationChannel(RunNotifier.CHANNEL_RUNS)?.importance != NotificationManager.IMPORTANCE_NONE
        promotable = enabled && Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications() &&
            manager.getNotificationChannel(RunNotifier.CHANNEL_ACTIVITY)?.importance != NotificationManager.IMPORTANCE_NONE
        request = !enabled && Build.VERSION.SDK_INT >= 33 && !prefs.askedNotifications
        pin = widgets?.isRequestPinAppWidgetSupported == true
    }
    LifecycleResumeEffect(c) {
        refresh()
        onPauseOrDispose { }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { refresh() }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, bottom = 20.dp)) {
            SheetTitle(stringResource(R.string.outside_title))
            OptionAction(PiIcons.Comment, stringResource(R.string.outside_notices), onClick = {
                failed = false
                if (request && Build.VERSION.SDK_INT >= 33) {
                    prefs.askedNotifications = true
                    permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    val settings = if (enabled && !channel) Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_CHANNEL_ID, RunNotifier.CHANNEL_RUNS)
                    else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    failed = runCatching { c.startActivity(settings.putExtra(Settings.EXTRA_APP_PACKAGE, c.packageName)) }.isFailure
                }
            }, navigate = true, description = stringResource(when {
                request -> R.string.outside_allow
                !enabled -> R.string.outside_disabled
                !channel -> R.string.outside_quiet
                else -> R.string.outside_enabled
            }))
            if (failed || promotable) {
                Text(stringResource(if (failed) R.string.outside_unavailable else R.string.outside_hint),
                    color = if (failed) Pi.c.bad else Pi.c.fg2, style = Pi.t.secondary,
                    modifier = Modifier.padding(start = 33.dp, bottom = 10.dp))
            }
            OptionAction(PiIcons.Board, stringResource(R.string.outside_pin), onClick = {
                val name = ComponentName(c, PiRemoteWidget::class.java)
                pin = runCatching { widgets?.requestPinAppWidget(name, null, null) == true }.getOrDefault(false)
            }, navigate = pin, enabled = pin, description = stringResource(
                if (pin) R.string.outside_pin_hint else R.string.outside_manual,
            ))
            Hairline(Modifier.padding(vertical = 8.dp))
            SwitchOption(stringResource(R.string.outside_privacy), names, prefs::setOutsideNames,
                description = stringResource(R.string.outside_privacy_hint))
        }
    }
}
