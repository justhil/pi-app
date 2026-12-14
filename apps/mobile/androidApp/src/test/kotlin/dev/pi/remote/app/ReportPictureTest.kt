package dev.pi.remote.app

import dev.pi.remote.app.data.PictureReference
import dev.pi.remote.app.data.ReportPicture
import dev.pi.remote.app.data.ReportPictures
import java.io.ByteArrayInputStream
import java.util.Base64
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReportPictureTest {
    @Test fun onlyImageDataAndWellFormedWebAddressesAreRecognized() {
        assertNull(PictureReference.parse("content://documents/image"))
        assertNull(PictureReference.parse("data:text/plain;base64,QQ=="))
        assertNull(PictureReference.parse("data:image/png;base64,"))
        assertNull(PictureReference.parse("https:///x"))
        assertNull(PictureReference.parse("file:///photo.png"))
        assertTrue(PictureReference.parse("data:image/png;base64,QQ==") is PictureReference.Embedded)
        assertTrue(checkNotNull(PictureReference.web("https://example.org/s.png")).secure)
    }

    @Test fun noExternalLoadByDefaultAndNoAutomaticHttpFallback() = runBlocking {
        val link = checkNotNull(PictureReference.web("https://example.invalid/photo.png"))
        assertNull(ReportPictures.load(link, allowWeb = false, full = false))
        val http = checkNotNull(PictureReference.web("http://example.invalid/photo.png"))
        assertNull(ReportPictures.load(http, allowWeb = true, full = false))
    }

    @Test fun contentMustFitTheBudgetEvenWithoutLengthMetadata() = runBlocking {
        val exact = ByteArray(900) { it.toByte() }
        assertArrayEquals(exact, ReportPictures.read(ByteArrayInputStream(exact), 900))
        assertTrue(runCatching { ReportPictures.read(ByteArrayInputStream(exact), 899) }.isFailure)
        val svg = "<svg width='12' height='16'></svg>"
        val source = "data:image/svg+xml;base64," + Base64.getEncoder().encodeToString(svg.toByteArray())
        val drawing = ReportPictures.load(checkNotNull(PictureReference.parse(source)), false, false)
        assertEquals(svg, (drawing as ReportPicture.Drawing).svg)
    }
}
