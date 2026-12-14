package dev.pi.remote.app

import dev.pi.remote.app.data.IncomingShares
import dev.pi.remote.app.data.ShareIntake
import dev.pi.remote.app.data.SharedContent
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class IncomingSharesTest {
    @Test fun aSecondIncomingShareOrARepeatedClickNeverReplacesAnother() = runBlocking {
        val queue = IncomingShares(this)
        val first = SharedContent("first")
        val second = SharedContent("next")
        queue.add(first)
        queue.add(second)
        assertNull(queue.take(second.id))
        assertEquals(first, queue.take(first.id))
        assertNull(queue.take(first.id))
        assertEquals(listOf(second), queue.waiting.value)
        assertEquals(second, queue.take(second.id))
        assertEquals(emptyList<SharedContent>(), queue.waiting.value)
    }

    @Test fun sourceLimitsDoNotDependOnReportedContentLength() {
        val out = ByteArrayOutputStream()
        assertEquals(32L, ShareIntake.copyBounded(ByteArray(32).inputStream(), out, 32))
        assertThrows(IllegalArgumentException::class.java) { ShareIntake.copyBounded(ByteArray(0).inputStream(), out, 32) }
        assertThrows(IllegalArgumentException::class.java) { ShareIntake.copyBounded(ByteArray(33).inputStream(), out, 32) }
        assertEquals(32, out.size())
    }

    @Test fun namesAreUsableAndCannotChooseTheCacheDirectory() {
        assertEquals("图集 2.pdf", ShareIntake.safeName("图集 2.pdf", "pdf"))
        assertEquals("scan.png", ShareIntake.safeName("scan", "png"))
        assertEquals("_photo.jpg", ShareIntake.safeName("../photo.jpg", "pdf"))
        assertEquals("file", ShareIntake.safeName("...", null))
        assertEquals("p".repeat(56) + ".png", ShareIntake.safeName("p".repeat(1000) + ".png", null))
    }
}
