package dev.pi.remote.app.data

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import dev.pi.remote.R
import dev.pi.remote.app.MainActivity
import dev.pi.remote.app.PiRemoteApp
import dev.pi.remote.app.ui.verbResource
import dev.pi.remote.app.widget.PiRemoteWidget
import dev.pi.remote.protocol.SessionSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

internal data class ActiveRunDigest(
    val hostId: String,
    val runningCount: Int,
    val needsCount: Int,
    val sessionKey: String,
    val title: String,
    val category: String?,
    val startedAt: Long,
) {
    val id by lazy { "${ActivityTarget.id(hostId, sessionKey)}/$startedAt" }
}

/** Only a status, never session text or a deep link action, belongs on the lock screen. */
private fun Context.privateCard(channel: String, status: String, live: Boolean = false): NotificationCompat.Builder {
    val generic = NotificationCompat.Builder(this, channel)
        .setSmallIcon(R.drawable.ic_stat_pi)
        .setContentTitle(getString(R.string.app_name))
        .setContentText(status)
        .setOngoing(live)
        .build()
    return NotificationCompat.Builder(this, channel)
        .setSmallIcon(R.drawable.ic_stat_pi)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(generic)
}

class RunNotifier(private val context: Context, scope: CoroutineScope, private val prefs: UiPrefs) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val widgets = Channel<Unit>(Channel.CONFLATED)
    private val run = MutableStateFlow<ActiveRunDigest?>(null)
    internal val activity: StateFlow<ActiveRunDigest?> = run

    init {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_RUNS, context.getString(R.string.notif_channel_runs), NotificationManager.IMPORTANCE_DEFAULT),
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ACTIVITY, context.getString(R.string.notif_channel_keepalive), NotificationManager.IMPORTANCE_LOW).apply {
                setShowBadge(false)
            },
        )
        scope.launch {
            for (event in widgets) {
                delay(240)
                PiRemoteWidget.refreshAll(context)
            }
        }
        scope.launch {
            prefs.outsideNames.collect { show ->
                if (!show) redactAlerts()
                refreshWidgets()
            }
        }
        scope.launch { prefs.language.drop(1).collect { refreshWidgets() } }
    }

    private fun allowed() = (Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
        manager.areNotificationsEnabled()

    @Synchronized
    fun notifySession(hostId: String?, s: SessionSummary) {
        if (hostId == null || !allowed()) return
        val c = AppLocale.wrap(context)
        val status = c.getString(when (s.status) {
            "needsInput" -> R.string.notif_needs
            "failed" -> R.string.notif_failed
            else -> R.string.notif_done
        })
        val label = if (prefs.outsideNames.value) surfaceLabel(s.title) else ""
        val pi = openIntent(c, hostId, s.sessionKey)
        val card = c.privateCard(CHANNEL_RUNS, status)
            .setContentTitle(label.ifEmpty { status })
            .setContentText(if (label.isEmpty()) c.getString(R.string.outside_notice) else status)
            .setAutoCancel(true)
            .setCategory(if (s.status == "needsInput") NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(pi)
            .addAction(0, c.getString(R.string.notif_open_session), pi)
            .build()
        runCatching { manager.notify(ActivityTarget.id(hostId, s.sessionKey), ALERT, card) }
    }

    /** Preserve tap targets and the time of delivery when names are hidden after posting. */
    @Synchronized
    private fun redactAlerts() {
        if (!allowed()) return
        val c = AppLocale.wrap(context)
        runCatching {
            manager.activeNotifications.filter { it.notification.channelId == CHANNEL_RUNS }.forEach { item ->
                val text = item.notification.publicVersion?.extras?.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString()
                    ?: c.getString(R.string.outside_notice)
                val safe = c.privateCard(CHANNEL_RUNS, text)
                    .setContentTitle(c.getString(R.string.app_name))
                    .setContentText(text).setWhen(item.postTime)
                    .setAutoCancel(true).setSilent(true).setOnlyAlertOnce(true)
                    .setContentIntent(item.notification.contentIntent)
                    .build()
                manager.notify(item.tag, item.id, safe)
            }
        }
    }

    @Synchronized
    fun clear(hostId: String?, sessionKey: String) {
        manager.cancel(ActivityTarget.id(hostId, sessionKey), ALERT)
    }

    @Synchronized
    fun clearHost(hostId: String) {
        val prefix = ActivityTarget.prefix(hostId)
        runCatching {
            manager.activeNotifications.filter { it.id == ALERT && it.tag?.startsWith(prefix) == true }
                .forEach { manager.cancel(it.tag, it.id) }
        }
    }

    /** Keep at most one service per process. StateFlow suppresses duplicate notifications on token updates. */
    internal fun keepAlive(digest: ActiveRunDigest?): Boolean {
        val start = run.value == null
        run.value = digest
        if (!start || digest == null) return digest != null
        return runCatching {
            ContextCompat.startForegroundService(context, Intent(context, KeepAliveService::class.java))
            true
        }.getOrDefault(false).also { if (!it) run.value = null }
    }

    fun refreshWidgets() {
        widgets.trySend(Unit)
    }

    companion object {
        private const val ALERT = 7302
        const val CHANNEL_RUNS = "runs"
        const val CHANNEL_ACTIVITY = "agent_activity"
        const val ACTION_OPEN = "dev.pi.remote.OPEN_SESSION"
        const val EXTRA_HOST = "host"
        const val EXTRA_SESSION = "session"
        const val EXTRA_CANVAS = "canvas"

        fun openIntent(context: Context, hostId: String?, sessionKey: String?, canvas: Boolean = false): PendingIntent {
            val i = Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN)
                .setData(Uri.parse("pi-internal://open/" + ActivityTarget.id(hostId, sessionKey, canvas)))
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra(EXTRA_HOST, hostId)
                .putExtra(EXTRA_SESSION, sessionKey)
                .putExtra(EXTRA_CANVAS, canvas)
            return PendingIntent.getActivity(context, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}

/** Holds a live connection while an observed run finishes. Promotion is per run, by
 * explicit request in the notification. Ordinary questions are never promoted. */
class KeepAliveService : Service() {
    private val graph get() = (application as PiRemoteApp).graph
    private var watch: Job? = null
    private var pinned: String? = null
    private var latestStart = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStart = startId
        val active = graph.notifier.activity
        val run = active.value
        if (run == null) {
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (intent?.getStringExtra(RUN) == run.id) {
            when (intent.action) {
                TRACK -> pinned = run.id
                UNPIN -> pinned = null
            }
        }
        if (watch == null) {
            watch = CoroutineScope(Dispatchers.Main.immediate).launch {
                active.collect { digest ->
                    if (digest == null) {
                        stopSelfResult(latestStart)
                    } else {
                        render(digest)
                        delay(420)
                    }
                }
            }
        } else render(run)
        return START_NOT_STICKY
    }

    private fun render(run: ActiveRunDigest) {
        if (pinned != run.id) pinned = null
        val c = AppLocale.wrap(this)
        val show = graph.prefs.outsideNames.value
        val status = c.getString(R.string.notif_keepalive, run.runningCount)
        val title = run.title.takeIf { it.isNotBlank() && show } ?: status
        val body = listOfNotNull(
            if (title != status) status else null,
            run.category?.takeIf { show }?.let { c.getString(verbResource(it)) },
            if (run.needsCount > 0) c.getString(R.string.inbox_sub_needs, run.needsCount) else null,
        ).joinToString("  ·  ").ifBlank { c.getString(R.string.outside_notice) }
        val pi = RunNotifier.openIntent(c, run.hostId, run.sessionKey)
        val card = c.privateCard(RunNotifier.CHANNEL_ACTIVITY, status, live = true)
            .setContentTitle(title)
            .setContentText(body)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(pi)
            .addAction(0, c.getString(R.string.notif_open_session), pi)
        if (run.startedAt in 1L..System.currentTimeMillis()) {
            card.setWhen(run.startedAt).setUsesChronometer(true).setShowWhen(true)
        }
        if (Build.VERSION.SDK_INT >= 36 && getSystemService(NotificationManager::class.java).canPostPromotedNotifications()) {
            val tracking = pinned != null
            val action = Intent(this, KeepAliveService::class.java)
                .setAction(if (tracking) UNPIN else TRACK)
                .setData(Uri.parse("pi-internal://track/" + run.id))
                .putExtra(RUN, run.id)
            val toggle = PendingIntent.getService(this, 0, action, PendingIntent.FLAG_IMMUTABLE)
            card.addAction(0, c.getString(if (tracking) R.string.outside_unpin else R.string.outside_track), toggle)
            if (tracking) card.setRequestPromotedOngoing(true).setShortCriticalText(c.getString(R.string.status_running))
        }
        val notification = card.build()
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            else startForeground(ID, notification)
        } catch (_: RuntimeException) {
            // Android can refuse a late background start even after accepting the launch request.
            graph.repository.onServiceTimeout()
            stopSelf()
        }
    }

    override fun onDestroy() {
        watch?.cancel()
        super.onDestroy()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        graph.repository.onServiceTimeout()
        stopSelf()
    }

    companion object {
        private const val ID = 7301
        private const val RUN = "run"
        private const val TRACK = "dev.pi.remote.TRACK"
        private const val UNPIN = "dev.pi.remote.UNPIN"
    }
}
