package dev.pi.remote.app.ui.canvas

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.LruCache
import androidx.core.graphics.withSave
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasEdgeWire
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasStrokeBBox
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

private val DARK_PAPER_COLOR_FILTER = ColorMatrixColorFilter(
    ColorMatrix(
        floatArrayOf(
            -0.88f, 0f, 0f, 0f, 242f,
            0f, -0.88f, 0f, 0f, 242f,
            0f, 0f, -0.86f, 0f, 244f,
            0f, 0f, 0f, 1f, 0f,
        ),
    ),
)

private fun mapBoxWithLiveTransform(
    x: Int,
    y: Int,
    w: Int,
    h: Int,
    selected: Boolean,
    dragDelta: Pair<Double, Double>,
    resizeFrom: CanvasStrokeBBox?,
    resizeTo: CanvasStrokeBBox?,
): RectF {
    if (!selected) return RectF(x.toFloat(), y.toFloat(), (x + w).toFloat(), (y + h).toFloat())
    if (resizeFrom != null && resizeTo != null) {
        val ow = (resizeFrom.maxX - resizeFrom.minX).coerceAtLeast(8.0)
        val oh = (resizeFrom.maxY - resizeFrom.minY).coerceAtLeast(8.0)
        val sx = (resizeTo.maxX - resizeTo.minX) / ow
        val sy = (resizeTo.maxY - resizeTo.minY) / oh
        val nx = (resizeTo.minX + (x - resizeFrom.minX) * sx).toFloat()
        val ny = (resizeTo.minY + (y - resizeFrom.minY) * sy).toFloat()
        val nw = (w * sx).toFloat()
        val nh = (h * sy).toFloat()
        return RectF(nx, ny, nx + nw, ny + nh)
    }
    val dx = dragDelta.first.toFloat()
    val dy = dragDelta.second.toFloat()
    return RectF(x + dx, y + dy, x + w + dx, y + h + dy)
}

/**
 * Shared by the on-screen stage and exported crops. Cache text by actual width,
 * not zoom. A pan never reflows the note or allocates a new text layout per frame.
 */
internal class BoardArtwork(private val dark: Boolean, private val ink: Int) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.2f }
    private val image = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val inverted = Paint(image).apply { colorFilter = DARK_PAPER_COLOR_FILTER }
    private val heading = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = ink; textSize = 14.6f; isFakeBoldText = true }
    private val body = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = ink; alpha = 220; textSize = 13f }
    private val label = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = ink; textSize = 11.5f }
    private val wire = Paint(border).apply { strokeWidth = 1.8f; strokeCap = Paint.Cap.ROUND }
    private val dashes = DashPathEffect(floatArrayOf(7f, 5f), 0f)
    private val path = Path()
    private val rects = hashMapOf<String, RectF>()
    private data class TextKey(val content: String, val width: Int, val lines: Int)
    private val text = LruCache<TextKey, StaticLayout>(96)
    private val headingText = LruCache<Pair<String, Int>, String>(96)

    private fun header(canvas: Canvas, title: String, bounds: RectF) {
        val width = (bounds.width() - 28).toInt()
        if (width < 1 || bounds.height() < 24f) return
        val key = title to width
        val rendered = headingText.get(key) ?: TextUtils.ellipsize(title.take(256).replace('\n', ' '), heading,
            width.toFloat(), TextUtils.TruncateAt.END).toString().also { headingText.put(key, it) }
        canvas.drawText(rendered, bounds.left + 14f, bounds.top + 24f, heading)
    }

    private fun paragraph(canvas: Canvas, raw: String, bounds: RectF) {
        val width = (bounds.width() - 28f).toInt().coerceAtMost(8192)
        val height = bounds.height() - 46f
        if (width < 8 || height < 12f || raw.isBlank()) return
        val lines = (height / (body.fontSpacing + 2f)).toInt().coerceIn(1, 40)
        val key = TextKey(raw, width, lines)
        val layout = text.get(key) ?: run {
            val plain = raw.take(4096).replace("**", "").replace("`", "").trim()
            StaticLayout.Builder.obtain(plain, 0, plain.length, body, width)
                .setAlignment(Layout.Alignment.ALIGN_NORMAL).setIncludePad(false)
                .setLineSpacing(2f, 1f).setMaxLines(lines)
                .setEllipsize(TextUtils.TruncateAt.END).build().also { text.put(key, it) }
        }
        canvas.withSave {
            translate(bounds.left + 14f, bounds.top + 34f)
            clipRect(0f, 0f, width.toFloat(), height)
            layout.draw(this)
        }
    }

    fun draw(
        nc: Canvas, board: CanvasBoardSnapshot, assetBitmaps: Map<String, Bitmap>,
        selectedNodeIds: Set<String> = emptySet(), selectedPageIds: Set<String> = emptySet(),
        dragDelta: Pair<Double, Double> = 0.0 to 0.0,
        resizeFrom: CanvasStrokeBBox? = null, resizeTo: CanvasStrokeBBox? = null,
    ) {
        val visible = RectF(nc.clipBounds)
        fill.color = if (dark) 0xff181d25.toInt() else 0xffffffff.toInt()
        border.color = if (dark) 0x665d6576 else 0x4462748a
        for (page in board.pages.orEmpty()) {
            val r = mapBoxWithLiveTransform(page.x, page.y, page.w, page.h, page.id in selectedPageIds, dragDelta, resizeFrom, resizeTo)
            if (!RectF.intersects(r, visible)) continue
            nc.drawRoundRect(r, 8f, 8f, fill)
            page.backgroundFilePath?.let { assetBitmaps[it] }?.let { bmp ->
                nc.drawBitmap(bmp, null, fitRect(bmp.width, bmp.height, r), if (dark && page.invertInDark == true) inverted else image)
            }
            nc.drawRoundRect(r, 8f, 8f, border)
        }
        if (board.nodes.isEmpty()) return
        rects.clear()
        for (n in board.nodes) {
            val r = mapBoxWithLiveTransform(n.x, n.y, n.w, n.h, n.id in selectedNodeIds, dragDelta, resizeFrom, resizeTo)
            rects[n.id] = r
            if (n.type == "group" && RectF.intersects(r, visible)) {
                val tone = toneColors(n.tone, dark, isGroup = true)
                fill.color = tone.first
                border.color = tone.second
                nc.drawRoundRect(r, 14f, 14f, fill)
                nc.drawRoundRect(r, 14f, 14f, border)
                n.title?.let { header(nc, it, r) }
            }
        }
        for (edge in board.edges) {
            val from = rects[edge.from] ?: continue
            val to = rects[edge.to] ?: continue
            if (max(from.right, to.right) < visible.left || min(from.left, to.left) > visible.right ||
                max(from.bottom, to.bottom) < visible.top || min(from.top, to.top) > visible.bottom) continue
            connection(nc, edge, from, to)
        }
        for (node in board.nodes) {
            if (node.type == "group") continue
            val rect = rects[node.id] ?: continue
            if (!RectF.intersects(rect, visible)) continue
            val colors = toneColors(node.tone, dark, false)
            fill.color = colors.first
            border.color = colors.second
            nc.drawRoundRect(rect, 13f, 13f, fill)
            nc.drawRoundRect(rect, 13f, 13f, border)
            val title = node.title?.takeIf { it.isNotBlank() } ?: node.alt ?: node.type
            header(nc, title, rect)
            val bitmap = node.filePath?.let { assetBitmaps[it] }
            if (bitmap == null) {
                val content = if (node.type == "diagram") node.caption ?: node.code
                    else node.markdown ?: node.caption ?: node.code ?: node.alt ?: node.filePath?.substringAfterLast('/')?.substringAfterLast('\\')
                paragraph(nc, content.orEmpty(), rect)
            } else {
                val dst = RectF(rect.left + 10f, rect.top + 32f, rect.right - 10f, rect.bottom - 10f)
                if (dst.width() < 10f || dst.height() < 10f) continue
                val other = if (node.imageMode == "compare") node.compareFilePath?.let { assetBitmaps[it] } else null
                if (other != null) {
                    val left = RectF(dst.left, dst.top, dst.centerX() - 2f, dst.bottom)
                    val right = RectF(dst.centerX() + 2f, dst.top, dst.right, dst.bottom)
                    nc.drawBitmap(bitmap, null, fitRect(bitmap.width, bitmap.height, left), image)
                    nc.drawBitmap(other, null, fitRect(other.width, other.height, right), image)
                } else nc.drawBitmap(bitmap, null, fitRect(bitmap.width, bitmap.height, dst), image)
            }
        }
    }

    private fun connection(nc: Canvas, edge: CanvasEdgeWire, a: RectF, b: RectF) {
        val horizontal = if (a.right < b.left || b.right < a.left) {
            a.bottom >= b.top && b.bottom >= a.top || abs(a.centerX() - b.centerX()) >= abs(a.centerY() - b.centerY())
        } else false
        val dir = if (if (horizontal) a.centerX() < b.centerX() else a.centerY() < b.centerY()) 1f else -1f
        val x1 = if (!horizontal) a.centerX() else if (dir > 0) a.right + 2 else a.left - 2
        val x2 = if (!horizontal) b.centerX() else if (dir > 0) b.left - 2 else b.right + 2
        val y1 = if (horizontal) a.centerY() else if (dir > 0) a.bottom + 2 else a.top - 2
        val y2 = if (horizontal) b.centerY() else if (dir > 0) b.top - 2 else b.bottom + 2
        val mx = (x1 + x2) * .5f
        val my = (y1 + y2) * .5f
        path.rewind()
        path.moveTo(x1, y1)
        if (horizontal) path.cubicTo(mx, y1, mx, y2, x2, y2) else path.cubicTo(x1, my, x2, my, x2, y2)
        wire.pathEffect = if (edge.style == "dashed") dashes else null
        wire.color = if (edge.tone == null || edge.tone == "neutral") {
            if (dark) 0xff9aa9c3.toInt() else 0xff73839a.toInt()
        } else toneColors(edge.tone, dark, false).second or 0xff000000.toInt()
        nc.drawPath(path, wire)
        wire.pathEffect = null
        fun arrowhead(x: Float, y: Float, sign: Float) {
            val dx = if (horizontal) 7f * sign else 0f
            val dy = if (horizontal) 0f else 7f * sign
            nc.drawLine(x, y, x - dx - dy * .6f, y - dy + dx * .6f, wire)
            nc.drawLine(x, y, x - dx + dy * .6f, y - dy - dx * .6f, wire)
        }
        if (edge.arrow != "none") arrowhead(x2, y2, dir)
        if (edge.arrow == "both") arrowhead(x1, y1, -dir)
        edge.label?.takeIf { it.isNotBlank() }?.let { title ->
            val available = (if (horizontal) abs(x2 - x1) - 32f else 144f).coerceAtMost(224f)
            if (available < 16f) return@let
            val line = TextUtils.ellipsize(title.take(160), label, available, TextUtils.TruncateAt.END).toString()
            val half = label.measureText(line) * .5f
            fill.color = if (dark) 0xff151a23.toInt() else 0xfff8fafc.toInt()
            nc.drawRoundRect(mx - half - 5f, my - 10f, mx + half + 5f, my + 10f, 5f, 5f, fill)
            nc.drawText(line, mx - half, my + 4f, label)
        }
    }
}

internal fun toneColors(tone: String?, isDark: Boolean, isGroup: Boolean): Pair<Int, Int> {
    val alphaFill = if (isGroup) 24 else if (isDark) 236 else 246
    return when (tone) {
        "emerald" -> (if (isDark) android.graphics.Color.argb(alphaFill, 14, 42, 32) else android.graphics.Color.argb(alphaFill, 236, 253, 245)) to android.graphics.Color.argb(140, 16, 185, 129)
        "rose" -> (if (isDark) android.graphics.Color.argb(alphaFill, 48, 18, 26) else android.graphics.Color.argb(alphaFill, 255, 241, 242)) to android.graphics.Color.argb(145, 244, 63, 94)
        "amber" -> (if (isDark) android.graphics.Color.argb(alphaFill, 46, 33, 14) else android.graphics.Color.argb(alphaFill, 255, 251, 235)) to android.graphics.Color.argb(140, 245, 158, 11)
        "blue" -> (if (isDark) android.graphics.Color.argb(alphaFill, 16, 32, 54) else android.graphics.Color.argb(alphaFill, 239, 246, 255)) to android.graphics.Color.argb(140, 59, 130, 246)
        "violet" -> (if (isDark) android.graphics.Color.argb(alphaFill, 34, 20, 54) else android.graphics.Color.argb(alphaFill, 245, 243, 255)) to android.graphics.Color.argb(140, 139, 92, 246)
        else -> (if (isDark) android.graphics.Color.argb(alphaFill, 28, 30, 36) else android.graphics.Color.argb(alphaFill, 255, 255, 255)) to
            (if (isDark) android.graphics.Color.argb(95, 190, 195, 210) else android.graphics.Color.argb(90, 115, 115, 128))
    }
}

private fun fitRect(srcW: Int, srcH: Int, dst: RectF): RectF {
    if (srcW <= 0 || srcH <= 0) return dst
    val scale = min(dst.width() / srcW.toFloat(), dst.height() / srcH.toFloat())
    val w = srcW * scale
    val h = srcH * scale
    val cx = dst.centerX()
    val cy = dst.centerY()
    return RectF(cx - w / 2f, cy - h / 2f, cx + w / 2f, cy + h / 2f)
}
