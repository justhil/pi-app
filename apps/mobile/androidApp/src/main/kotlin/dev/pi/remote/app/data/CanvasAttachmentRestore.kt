package dev.pi.remote.app.data

import dev.pi.remote.net.HostConnection
import dev.pi.remote.protocol.CanvasPatchBody
import java.security.MessageDigest

/** A reconnect, long offline interval or saving a private recovery copy can outlive the
 * original upload. Only replay bytes that are already on this phone for the same computer
 * and session. The desktop must independently resolve them to the identical managed URI. */
private const val EXPIRED = "canvas_upload_required:"
private val managed = Regex("""canvas-asset://[a-z0-9_-]{1,64}/([a-f0-9]{16})-([^/]+)""")

internal data class RestorableFile(val path: String, val prefix: String, val name: String) {
    fun matches(bytes: ByteArray): Boolean =
        bytes.isNotEmpty() && MessageDigest.getInstance("SHA-256").digest(bytes).toHexString(0, 8) == prefix

    val mime: String get() = when (val ext = name.substringAfterLast('.').lowercase()) {
        "jpg", "jpeg" -> "image/jpeg"
        "png", "webp", "bmp", "avif", "gif" -> "image/$ext"
        "svg" -> "image/svg+xml"
        "pdf" -> "application/pdf"
        else -> "application/octet-stream"
    }
}

internal fun CanvasPatchBody.expiredFiles(message: String?): List<RestorableFile> {
    if (message == null || !message.startsWith(EXPIRED) || message.length > 24_000) return emptyList()
    val missing = message.removePrefix(EXPIRED).split(',').toSet()
    val candidates = buildSet {
        upsertNodes.orEmpty().forEach { node ->
            node.filePath?.let(::add)
            node.compareFilePath?.let(::add)
        }
        upsertPages.orEmpty().forEach { page -> page.backgroundFilePath?.let(::add) }
    }
    val files = candidates.mapNotNull { path ->
        val match = managed.matchEntire(path) ?: return@mapNotNull null
        val (prefix, name) = match.destructured
        if (prefix in missing) RestorableFile(path, prefix, name) else null
    }
    return if (files.size == missing.size && files.map { it.prefix }.toSet() == missing) files else emptyList()
}

internal suspend fun CanvasPatchBody.withRestoredFiles(
    restore: suspend (RestorableFile) -> Boolean,
    publish: suspend () -> Unit,
) {
    try {
        publish()
    } catch (error: HostConnection.CallException) {
        if (error.code != "conflict" || error.retryable) throw error
        val required = expiredFiles(error.message)
        if (required.isEmpty()) throw error
        for (file in required) if (!restore(file)) throw error
        publish() // one retry, exactly the same board and operation ids
    }
}
