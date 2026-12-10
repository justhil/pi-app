package dev.pi.remote.app.ui.canvas

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import dev.pi.remote.app.data.AttachmentPrep
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Native Android PDF & camera/photo problem sheet importer using OS `PdfRenderer` and `ImageDecoder`
 * (zero third-party PDF libraries; persists pages into `<workspace>/.pi-canvas/assets/` so they never expire).
 */
object PdfPageImporter {

    private const val PAGE_WORLD_WIDTH = 840
    private const val PAGE_GAP_Y = 72
    private const val PDF_RASTER_LONG_EDGE = 1680 // Crisp 2x DPI on 840pt A4 sheet
    private const val MAX_PDF_PAGES_PER_IMPORT = 16

    data class ImportedBoardSheets(
        val title: String,
        val pages: List<CanvasPageFrame>,
    )

    data class ImportedImageCard(
        val title: String,
        val node: CanvasNodeWire,
    )

    @Suppress("DEPRECATION")
    private fun webpLossyFormat(): Bitmap.CompressFormat =
        if (android.os.Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP

    /** Render pages from a picked PDF URI into persistent `.pi-canvas/assets/` WebP sheets (adaptive to link tier) and return structured `CanvasPageFrame`s. */
    suspend fun importPdfPages(
        context: Context,
        uri: Uri,
        sessionKey: String,
        repo: RemoteRepository,
        startIndex: Int = 0,
        startY: Int = 48,
        onProgress: (current: Int, total: Int) -> Unit = { _, _ -> },
    ): Result<ImportedBoardSheets> = withContext(Dispatchers.IO) {
        runCatching {
            val rawName = AttachmentPrep.displayName(context, uri).removeSuffix(".pdf").removeSuffix(".PDF").ifBlank { "PDF" }
            val pfd = context.contentResolver.openFileDescriptor(uri, "r")
                ?: error("Cannot open PDF file")
            val tier = repo.linkQuality.value.tier
            val rasterEdge = tier.imageMaxEdgePx.coerceIn(1080, PDF_RASTER_LONG_EDGE)
            val webpQuality = tier.imageQuality.coerceIn(72, 92)

            pfd.use { descriptor ->
                PdfRenderer(descriptor).use { renderer ->
                    val totalPages = renderer.pageCount.coerceAtMost(MAX_PDF_PAGES_PER_IMPORT)
                    if (totalPages <= 0) error("PDF contains no pages")

                    val frames = ArrayList<CanvasPageFrame>(totalPages)
                    var cursorY = startY

                    for (pageIdx in 0 until totalPages) {
                        onProgress(pageIdx + 1, totalPages)
                        val (webpBytes, aspectH) = renderer.openPage(pageIdx).use { page ->
                            val pw = page.width.coerceAtLeast(1)
                            val ph = page.height.coerceAtLeast(1)
                            val scale = rasterEdge.toFloat() / max(pw, ph).toFloat()
                            val bmpW = (pw * scale).roundToInt().coerceAtLeast(320)
                            val bmpH = (ph * scale).roundToInt().coerceAtLeast(320)

                            val bitmap = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
                            Canvas(bitmap).drawColor(Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

                            val out = ByteArrayOutputStream()
                            bitmap.compress(webpLossyFormat(), webpQuality, out)
                            val worldH = (PAGE_WORLD_WIDTH.toFloat() * ph.toFloat() / pw.toFloat()).roundToInt().coerceIn(360, 2400)
                            bitmap.recycle()
                            out.toByteArray() to worldH
                        }

                        val uploaded = repo.canvasUploadAsset(
                            sessionKey = sessionKey,
                            name = "$rawName-p${pageIdx + 1}.webp",
                            mime = "image/webp",
                            bytes = webpBytes,
                        ).getOrThrow()

                        val logicalIdx = startIndex + pageIdx
                        frames.add(
                            CanvasPageFrame(
                                id = "page-${UUID.randomUUID().toString().take(8)}",
                                index = logicalIdx,
                                title = "$rawName · P${pageIdx + 1}",
                                preset = if (aspectH >= PAGE_WORLD_WIDTH) "a4-portrait" else "a4-landscape",
                                x = 48,
                                y = cursorY,
                                w = PAGE_WORLD_WIDTH,
                                h = aspectH,
                                backgroundFilePath = uploaded.assetPath,
                                invertInDark = true,
                            ),
                        )
                        cursorY += aspectH + PAGE_GAP_Y
                    }

                    ImportedBoardSheets(title = rawName, pages = frames)
                }
            }
        }
    }

    /**
     * Import a camera photo or gallery image as a first-class selectable, draggable, resizable
     * `CanvasNodeWire(type = "image")` card placed at `(centerX, centerY)` on the infinite canvas.
     */
    suspend fun importPhotoAsCardNode(
        context: Context,
        uri: Uri,
        sessionKey: String,
        repo: RemoteRepository,
        centerX: Int = 360,
        centerY: Int = 300,
    ): Result<ImportedImageCard> = withContext(Dispatchers.IO) {
        runCatching {
            val tier = repo.linkQuality.value.tier
            val prep = AttachmentPrep.prepare(context, uri, maxEdge = tier.imageMaxEdgePx, quality = tier.imageQuality)
            val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeByteArray(prep.bytes, 0, prep.bytes.size, opts)
            val imgW = opts.outWidth.coerceAtLeast(240)
            val imgH = opts.outHeight.coerceAtLeast(180)

            val uploaded = repo.canvasUploadAsset(
                sessionKey = sessionKey,
                name = prep.name,
                mime = prep.mime,
                bytes = prep.bytes,
            ).getOrThrow()

            val cardW = 540
            val cardH = (cardW.toFloat() * imgH.toFloat() / imgW.toFloat() + 36f).roundToInt().coerceIn(220, 1280)
            val stem = prep.name.substringBeforeLast('.').ifBlank { "图片" }
            val node = CanvasNodeWire(
                id = "img-${UUID.randomUUID().toString().take(8)}",
                type = "image",
                x = centerX - cardW / 2,
                y = centerY - cardH / 2,
                w = cardW,
                h = cardH,
                title = stem,
                filePath = uploaded.assetPath,
            )
            ImportedImageCard(title = stem, node = node)
        }
    }
}
