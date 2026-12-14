package dev.pi.remote.app.theme

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The handful of Lucide icons the app uses (same set as the desktop), built from their SVG path
 * data so the APK does not carry material-icons-extended. 24-unit viewport, stroke icons.
 */
object PiIcons {
    private val cache = HashMap<String, ImageVector>()

    private fun icon(name: String, stroke: Float = 1.75f, fill: Boolean = false, vararg paths: String): ImageVector = cache.getOrPut(name) {
        val b = ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        for (p in paths) {
            b.addPath(
                pathData = PathParser().parsePathString(p).toNodes(),
                fill = if (fill) SolidColor(Color.Black) else null,
                stroke = if (fill) null else SolidColor(Color.Black),
                strokeLineWidth = stroke,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        b.build()
    }

    private fun circle(cx: Float, cy: Float, r: Float) = "M${cx - r},$cy a$r,$r 0 1,0 ${r * 2},0 a$r,$r 0 1,0 ${-r * 2},0"

    val ChevronLeft get() = icon("chevron-left", paths = arrayOf("m15 18-6-6 6-6"))
    val ChevronRight get() = icon("chevron-right", paths = arrayOf("m9 18 6-6-6-6"))
    val ChevronDown get() = icon("chevron-down", paths = arrayOf("m6 9 6 6 6-6"))
    val Plus get() = icon("plus", paths = arrayOf("M5 12h14", "M12 5v14"))
    val More get() = icon("more", paths = arrayOf(circle(12f, 12f, 1f), circle(19f, 12f, 1f), circle(5f, 12f, 1f)))
    val ArrowUp get() = icon("arrow-up", 2f, paths = arrayOf("m5 12 7-7 7 7", "M12 19V5"))
    val ArrowDown get() = icon("arrow-down", paths = arrayOf("M12 5v14", "m19 12-7 7-7-7"))
    val Stop get() = icon("stop", fill = true, paths = arrayOf("M7.5 5h9A2.5 2.5 0 0 1 19 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 16.5v-9A2.5 2.5 0 0 1 7.5 5z"))
    val Check get() = icon("check", 2f, paths = arrayOf("M20 6 9 17l-5-5"))
    val Loader get() = icon("loader", 2f, paths = arrayOf("M21 12a9 9 0 1 1-6.219-8.56"))
    val File get() = icon("file", paths = arrayOf("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4"))
    val Terminal get() = icon("terminal", paths = arrayOf("m4 17 6-6-6-6", "M12 19h8"))
    val Pencil get() = icon("pencil", paths = arrayOf("M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"))
    val Search get() = icon("search", paths = arrayOf(circle(11f, 11f, 8f), "m21 21-4.3-4.3"))
    val Eye get() = icon("eye", paths = arrayOf("M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z", circle(12f, 12f, 3f)))
    val Bulb get() = icon("bulb", paths = arrayOf("M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"))
    val Question get() = icon("question", paths = arrayOf("M7.9 20A9 9 0 1 0 4 16.1L2 22Z", "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"))
    val Alert get() = icon("alert", paths = arrayOf(circle(12f, 12f, 10f), "M12 8v4", "M12 16h.01"))
    val Monitor get() = icon("monitor", paths = arrayOf("M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M8 21h8", "M12 17v4"))
    val Queue get() = icon("queue", paths = arrayOf("m15 10 5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12"))
    val Slash get() = icon("slash", paths = arrayOf("M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M9.5 16 14.5 8"))
    val At get() = icon("at", paths = arrayOf(circle(12f, 12f, 4f), "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"))
    val Folder get() = icon("folder", paths = arrayOf("M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"))
    val Undo get() = icon("undo", paths = arrayOf("M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"))
    // Lucide git-branch
    val Branch get() = icon("git-branch", paths = arrayOf("M6 3v12", circle(18f, 6f, 3f), circle(6f, 18f, 3f), "M18 9a9 9 0 0 1-9 9"))
    // Lucide git-fork
    val Fork get() = icon("git-fork", paths = arrayOf(circle(12f, 18f, 3f), circle(6f, 6f, 3f), circle(18f, 6f, 3f), "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9", "M12 12v3"))
    val Copy get() = icon("copy", paths = arrayOf("M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"))
    val Camera get() = icon("camera", paths = arrayOf("M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z", circle(12f, 13f, 3f)))
    val Image get() = icon("image", paths = arrayOf("M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", circle(9f, 9f, 2f), "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"))
    val Paperclip get() = icon("paperclip", paths = arrayOf("m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"))
    val Share get() = icon("share", paths = arrayOf("M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8", "m16 6-4-4-4 4", "M12 2v13"))
    val TextSelect get() = icon("text-select", paths = arrayOf("M5 3a2 2 0 0 0-2 2", "M19 3a2 2 0 0 1 2 2", "M21 19a2 2 0 0 1-2 2", "M5 21a2 2 0 0 1-2-2", "M9 3h1", "M9 21h1", "M14 3h1", "M14 21h1", "M3 9v1", "M21 9v1", "M3 14v1", "M21 14v1", "M7 8h8", "M7 12h10", "M7 16h6"))
    val Lock get() = icon("lock", paths = arrayOf("M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z", "M7 11V7a5 5 0 0 1 10 0v4"))
    val Scan get() = icon("scan", paths = arrayOf("M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", "M7 12h10"))
    val Sparkles get() = icon("sparkles", paths = arrayOf("M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"))
    val Flame get() = icon("flame", paths = arrayOf("M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"))
    val Pause get() = icon("pause", paths = arrayOf("M7 5h3v14H7z", "M14 5h3v14h-3z"))
    val Expand get() = icon("expand", paths = arrayOf("M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"))
    val Wifi get() = icon("wifi", paths = arrayOf("M12 20h.01", "M2 8.82a15 15 0 0 1 20 0", "M5 12.859a10 10 0 0 1 14 0", "M8.5 16.429a5 5 0 0 1 7 0"))
    val User get() = icon("user-round", paths = arrayOf(circle(12f, 8f, 5f), "M20 21a8 8 0 0 0-16 0"))
    val Globe get() = icon("globe", paths = arrayOf(circle(12f, 12f, 10f), "M2 12h20", "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"))
    val Trash get() = icon("trash-2", paths = arrayOf("M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2", "M10 11v6", "M14 11v6"))
    val X get() = icon("x", paths = arrayOf("M18 6 6 18", "m6 6 12 12"))
    val Redo get() = icon("redo", paths = arrayOf("m15 14 5-5-5-5", "M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13"))
    val Board get() = icon("board", paths = arrayOf("M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", "M7 9h4v4H7z", "M14 9h3", "M14 13h3", "M7 16c2-1.5 4 1.5 6 0"))
    val Highlighter get() = icon("highlighter", paths = arrayOf("m9 11-6 6v3h9l3-3", "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"))
    val Eraser get() = icon("eraser", paths = arrayOf("m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21", "M22 21H7", "m5 11 9 9"))
    val Lasso get() = icon("lasso", paths = arrayOf("M7 22a5 5 0 0 1-2-4", "M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1", circle(5f, 18f, 2f)))
    val Hand get() = icon("hand", paths = arrayOf("M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2", "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2", "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"))
    val Layers get() = icon("layers", paths = arrayOf("m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z", "m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65", "m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"))
    val EyeOff get() = icon("eye-off", paths = arrayOf("M9.88 9.88a3 3 0 1 0 4.24 4.24", "M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68", "M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61", "m2 2 20 20"))
    val Shapes get() = icon("shapes", paths = arrayOf("M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z", "M3 14h7v7H3z", circle(17.5f, 17.5f, 3.5f)))
    val Pointer get() = icon("mouse-pointer-2", paths = arrayOf("M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"))
    val Note get() = icon("sticky-note", paths = arrayOf("M14 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9Z", "M14 21v-5a2 2 0 0 1 2-2h5", "M7 8h10M7 12h4"))
    val Wrap get() = icon("wrap-line", paths = arrayOf("M3 5h18", "M3 11h14a3.5 3.5 0 0 1 0 7h-4", "m15 15-3 3 3 3", "M3 18h4"))
    val Lines get() = icon("straight-lines", paths = arrayOf("M3 5h16", "M3 12h18", "M3 19h12"))
    val Refresh get() = icon("reload", paths = arrayOf("M20.5 10a8.6 8.6 0 1 0-.7 6", "M21 4v6h-6"))
    val Comment get() = icon("comment", paths = arrayOf("M3 17V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9l-6 3z", "M8 8h8", "M8 13h5"))
    val Sliders get() = icon("sliders-horizontal", paths = arrayOf("M21 4h-7", "M10 4H3", "M21 12h-9", "M8 12H3", "M21 20h-5", "M12 20H3", "M14 2v4", "M8 10v4", "M16 18v4"))
}

@Composable
fun PiIcon(icon: ImageVector, tint: Color, size: Dp = 16.dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    Icon(icon, contentDescription = contentDescription, tint = tint, modifier = modifier.size(size))
}
