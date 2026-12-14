package dev.pi.remote.app

import dev.pi.remote.app.ui.rich.codeExcerpt
import dev.pi.remote.app.ui.rich.mermaidBody
import dev.pi.remote.app.data.DiagramAsset
import dev.pi.remote.protocol.AssetInfo
import java.security.MessageDigest
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import dev.pi.remote.app.ui.session.SourceText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class CodeExcerptTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun diagramBlocksShareOnlyCompleteMatchingFiles() = runBlocking {
        val bytes = "diagram library".toByteArray()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val info = AssetInfo("mermaid.min.js", digest, bytes.size.toLong())
        val cache = DiagramAsset(temp.root)
        assertEquals(null, cache.resolve(info) { bytes.copyOf(4).inputStream() })
        assertEquals(null, cache.resolve(info) { (bytes + 0).inputStream() })
        assertEquals(0, temp.root.listFiles()!!.size)
        var requests = 0
        val reads = List(5) { async { cache.resolve(info) { requests++; bytes.inputStream() } } }.awaitAll()
        assertTrue(reads.all { it?.readBytes()?.contentEquals(bytes) == true })
        assertEquals(1, requests)
        val file = checkNotNull(reads.first())
        file.writeBytes(ByteArray(bytes.size))
        val fresh = DiagramAsset(temp.root)
        assertEquals(null, fresh.resolve(info) { null })
        assertTrue(fresh.resolve(info) { bytes.inputStream() }!!.readBytes().contentEquals(bytes))
        val contents = mermaidBody("A & B < X", "diagram.js", true)
        assertTrue(contents.contains("A &amp; B &lt; X"))
    }

    @Test fun boundsBothAxesAndKeepsTheOriginalSearchable() {
        val rows = (1..4_000).map { "line $it" }
        for (ending in listOf("\n", "\r\n", "\r")) {
            val code = rows.joinToString(ending)
            assertEquals(rows.take(12), codeExcerpt(code).lines())
            assertEquals(listOf(3_999), SourceText(code).search("#4000"))
        }
        val line = "a".repeat(3599) + "🖼" + "end"
        assertFalse(codeExcerpt(line).last().isHighSurrogate())
        assertEquals("a".repeat(3599), codeExcerpt(line))
        assertEquals(line, SourceText(line).text(1..1))
        assertEquals("short", codeExcerpt("short"))
    }
}
