package dev.pi.remote.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.widget.Toast
import dev.pi.remote.R

/** The platform shows its own copy confirmation from Android 13. A very large selection can
 * exceed the platform transport limit. Keep the source open and make that failure visible. */
internal fun Context.copyText(text: String, confirmation: Boolean = true): Boolean {
    val ok = runCatching {
        val manager = getSystemService(ClipboardManager::class.java) ?: return@runCatching false
        manager.setPrimaryClip(ClipData.newPlainText("Pi", text))
        true
    }.getOrDefault(false)
    if (!ok || confirmation && Build.VERSION.SDK_INT < 33) {
        Toast.makeText(this, if (ok) R.string.copied else R.string.reader_copy_failed, Toast.LENGTH_SHORT).show()
    }
    return ok
}
