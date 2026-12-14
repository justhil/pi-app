package dev.pi.remote.sync

// Mirrors packages/shared/session-file-key.ts. Preserve the desktop's identifier for RPCs and
// cache keys. Turn patches and UI events can arrive with normalized separators instead.
private val slashes = Regex("/+")

fun sessionFileKey(raw: String): String {
    val path = raw.trim().replace('\\', '/')
    if (path.startsWith("//")) return "//" + path.drop(2).replace(slashes, "/")
    val key = path.replace(slashes, "/")
    return if (key.length >= 3 && key[1] == ':' && key[2] == '/' && key[0] in 'a'..'z') {
        key[0].uppercaseChar() + key.drop(1)
    } else key
}

fun sameSession(a: String, b: String): Boolean =
    a.isNotBlank() && (a == b || sessionFileKey(a) == sessionFileKey(b))
