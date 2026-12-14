package dev.pi.remote.app.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import dev.pi.remote.R
import dev.pi.remote.app.PiRemoteApp
import dev.pi.remote.app.data.ActivityRow
import dev.pi.remote.app.data.ActivitySummary
import dev.pi.remote.app.data.AppLocale
import dev.pi.remote.app.data.RunNotifier
import dev.pi.remote.app.ui.verbResource
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Uses the same snapshot as the inbox, including unsaved activity and child questions.
 * Updates do not bring up a socket, reload the cache or touch the main thread. */
class PiRemoteWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) = refresh(context)

    override fun onAppWidgetOptionsChanged(
        context: Context, appWidgetManager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle,
    ) = refresh(context)

    private fun refresh(context: Context) {
        val pending = goAsync()
        val app = context.applicationContext as PiRemoteApp
        app.graph.scope.launch {
            try {
                refreshAll(app)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        // Coalesce broadcasts and repository updates without allowing an older render to finish last.
        private val renderLock = Mutex()
        internal suspend fun refreshAll(context: Context) = renderLock.withLock {
            runCatching {
                val app = context.applicationContext as PiRemoteApp
                val manager = AppWidgetManager.getInstance(app) ?: return@withLock
                val ids = manager.getAppWidgetIds(ComponentName(app, PiRemoteWidget::class.java))
                if (ids.isEmpty()) return@withLock
                val c = AppLocale.wrap(app)
                val summary = app.graph.repository.activitySummary(app.graph.prefs.outsideNames.value)
                // Header and each additional row get at least 48dp. Font scaling can raise that floor.
                val rowHeight = (c.resources.configuration.fontScale * 40).toInt().coerceIn(48, 80)
                fun render(n: Int) = layout(c, summary, n)
                if (Build.VERSION.SDK_INT >= 31) {
                    val variants = (0..3).associate { n ->
                        val height = if (n == 0) 48 else 8 + rowHeight * (n + 1).coerceAtMost(3) + if (n == 3) 24 else 0
                        SizeF(132f, height.toFloat()) to render(n)
                    }
                    manager.updateAppWidget(ids, RemoteViews(variants))
                } else {
                    val landscape = c.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
                    val key = if (landscape) AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT
                    ids.forEach { id ->
                        val height = manager.getAppWidgetOptions(id).getInt(key, 110) - 8
                        val rows = if (height >= rowHeight * 3 + 24) 3 else (height / rowHeight - 1).coerceIn(0, 2)
                        manager.updateAppWidget(id, render(rows))
                    }
                }
            }.onFailure { android.util.Log.w("PiRemote", "Widget refresh failed", it) }
            Unit
        }

        private fun layout(c: Context, s: ActivitySummary, size: Int): RemoteViews {
            val views = RemoteViews(c.packageName, R.layout.pi_widget)
            fun show(id: Int, on: Boolean) = views.setViewVisibility(id, if (on) View.VISIBLE else View.GONE)
            fun text(id: Int, text: String) = views.setTextViewText(id, text)
            views.setOnClickPendingIntent(R.id.widget_root, RunNotifier.openIntent(c, s.hostId, null))
            views.setOnClickPendingIntent(R.id.widget_canvas, RunNotifier.openIntent(c, s.hostId, null, canvas = true))
            show(R.id.widget_canvas, s.paired)
            text(R.id.widget_board_label, c.getString(R.string.workspace_name))
            views.setContentDescription(R.id.widget_canvas, c.getString(R.string.chat_open_canvas))
            text(R.id.widget_host, s.computer.ifEmpty { c.getString(R.string.app_name) })
            text(R.id.widget_badge, when {
                !s.paired -> c.getString(R.string.widget_unpaired)
                !s.ready -> c.getString(R.string.outside_cached)
                s.needs > 0 -> c.getString(R.string.inbox_sub_needs, s.needs)
                s.running > 0 -> c.getString(R.string.outside_tasks, s.running)
                s.unread > 0 -> c.getString(R.string.inbox_sub_unread, s.unread)
                else -> c.getString(R.string.hosts_connected)
            })
            show(R.id.widget_empty, s.rows.isEmpty() && size > 0)
            text(R.id.widget_empty, c.getString(when {
                !s.paired -> R.string.hosts_title
                !s.ready -> R.string.inbox_empty_offline
                else -> R.string.inbox_empty
            }))

            fun row(index: Int, root: Int, dot: Int, title: Int, sub: Int) {
                val item = s.rows.getOrNull(index)
                show(root, index < size && item != null)
                if (item == null || index >= size) return
                val (glyph, tint) = when (item.status) {
                    "needsInput" -> "?" to R.color.widget_warn
                    "failed" -> "!" to R.color.widget_bad
                    "running" -> "◉" to R.color.widget_blue
                    else -> if (item.unread) "●" to R.color.widget_blue else "○" to R.color.widget_idle
                }
                text(dot, glyph)
                views.setTextColor(dot, c.getColor(tint))
                val label = item.title.ifEmpty { c.getString(R.string.outside_task, index + 1) }
                val details = details(c, item)
                text(title, label)
                text(sub, details)
                views.setContentDescription(root, "$label, $details")
                views.setOnClickPendingIntent(root, RunNotifier.openIntent(c, s.hostId, item.sessionKey))
            }
            row(0, R.id.widget_row1, R.id.widget_row1_dot, R.id.widget_row1_title, R.id.widget_row1_sub)
            row(1, R.id.widget_row2, R.id.widget_row2_dot, R.id.widget_row2_title, R.id.widget_row2_sub)
            show(R.id.widget_footer, size == 3 && s.calls > 0)
            if (size == 3 && s.calls > 0) {
                val usage = listOfNotNull(
                    c.getString(R.string.usage_range_30d),
                    s.cost?.let { "$" + "%.2f".format(it) },
                    s.hit?.let { c.getString(R.string.outside_hit, (it * 100).toInt()) },
                    c.getString(R.string.outside_calls, s.calls),
                ).joinToString("  ·  ")
                text(R.id.widget_footer, usage)
            }
            return views
        }

        private fun details(c: Context, row: ActivityRow) = listOfNotNull(
            c.getString(when (row.status) {
                "needsInput" -> R.string.status_needs
                "failed" -> R.string.status_failed
                "running" -> R.string.status_running
                else -> if (row.unread) R.string.inbox_filter_unread else R.string.status_idle
            }),
            row.step?.let { c.getString(verbResource(it)) },
            row.project.takeIf { it.isNotEmpty() },
        ).joinToString("  ·  ")
    }
}
