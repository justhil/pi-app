package dev.pi.remote.app

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntSize
import dev.pi.remote.app.data.AttachmentCache
import dev.pi.remote.app.data.imageDecodeSize
import dev.pi.remote.app.ui.session.ImagePose
import dev.pi.remote.app.ui.session.ImageCamera
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachmentCacheTest {
    @get:Rule val temp = TemporaryFolder()
    private val path = "C:\\Clips\\pi-clipboard-f0caff01-sheet.JPG"
    private var host: String? = "studio"

    @Test fun eachComputerOwnsItsClipboardEvenWhenPathsMatch() = runBlocking {
        val store = AttachmentCache(temp.root, { host })
        val a = requireNotNull(store.file("studio", path) { byteArrayOf(1) })
        host = "lab"
        assertNull(store.file("studio", path) { error("wrong computer") })
        val b = requireNotNull(store.file("lab", path) { byteArrayOf(2) })
        assertFalse(a.name.contains("sheet"))
        assertTrue(a.name.endsWith(".jpg"))
        assertEquals(1, a.readBytes().single().toInt())
        assertEquals(2, b.readBytes().single().toInt())
        store.clear("studio")
        assertFalse(a.exists())
        assertTrue(b.isFile)
    }

    @Test fun clearOrSwitchDuringDownloadDoesNotResurrectThePhoto() = runBlocking {
        val store = AttachmentCache(temp.root, { host })
        val fetch = CompletableDeferred<ByteArray>()
        val started = CompletableDeferred<Unit>()
        val reading = async { store.file("studio", path) { started.complete(Unit); fetch.await() } }
        started.await()
        store.clear(null)
        fetch.complete(byteArrayOf(3))
        assertNull(reading.await())
        assertNull(store.file("studio", path) { host = "lab"; byteArrayOf(4) })
        assertTrue(temp.root.listFiles().orEmpty().isEmpty())
    }

    @Test fun repeatedOpenDownloadsOnceAndUploadsAlsoRespectTheLimit() = runBlocking {
        val store = AttachmentCache(temp.root, { host }, limit = 6)
        var requests = 0
        val files = List(8) { async { store.file("studio", path) { requests++; yield(); ByteArray(4) } } }.awaitAll()
        assertEquals(1, requests)
        assertTrue(files.all { it?.isFile == true })
        val next = requireNotNull(store.put("studio", "other", ByteArray(5)))
        assertTrue(next.exists())
        assertEquals(1, temp.root.listFiles()?.size)
        assertNull(store.put("studio", "oversized", ByteArray(7)))
        assertNull(store.put("studio", "empty", ByteArray(0)))
    }

    @Test fun targetSizeAccountsForAreaVeryLongImagesAndSmallHeap() {
        val heap = 128L * 1024 * 1024
        assertEquals(320 to 160, imageDecodeSize(4000, 2000, heap, true))
        assertEquals(10 to 15, imageDecodeSize(10, 15, heap, false))
        assertEquals(1 to 4096, imageDecodeSize(1, 128000, heap, false))
        val (w, h) = imageDecodeSize(8192, 8192, heap, false)
        assertTrue(w in 1447..1449 && w == h)
    }

    @Test fun zoomedImageRetainsItsCentreWhenTheAvailableWidthChanges() {
        val camera = ImageCamera()
        val pixels = IntSize(1600, 900)
        camera.resize(IntSize(400, 800), pixels)
        camera.pose = ImagePose(2f, Offset(-120f, 0f))
        camera.resize(IntSize(800, 600), pixels)
        assertEquals(ImagePose(2f, Offset(-240f, 0f)), camera.pose)
        camera.resize(IntSize.Zero, pixels)
        camera.resize(IntSize(400, 800), pixels)
        assertEquals(ImagePose(2f, Offset(-120f, 0f)), camera.pose)
        val long = ImagePose().moved(IntSize(360, 640), IntSize(500, 4096), Offset.Zero, Offset.Zero, 10f)
        assertEquals(6.4f, long.scale, .01f)
    }

    @Test fun fingersStayOnTheSamePointAndLetterboxesCannotBePannedOffScreen() {
        val screen = IntSize(400, 800)
        val landscape = IntSize(1600, 900)
        val pivot = Offset(320f, 400f)
        val start = ImagePose().moved(screen, landscape, pivot, Offset.Zero, 2f)
        assertEquals(Offset(-120f, 0f), start.offset)
        val again = start.moved(screen, landscape, pivot, Offset(-10f, 130f), 1.25f)
        assertEquals(Offset(-190f, 0f), again.offset)
        val limit = again.moved(screen, landscape, pivot, Offset(900f, 200f), 1f)
        assertEquals(Offset(300f, 0f), limit.offset)
        assertEquals(ImagePose(), limit.moved(screen, landscape, pivot, Offset.Zero, .2f))
    }
}
