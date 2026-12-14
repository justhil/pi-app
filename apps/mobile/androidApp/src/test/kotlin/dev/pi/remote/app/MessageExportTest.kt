package dev.pi.remote.app

import dev.pi.remote.app.data.MessageExport
import dev.pi.remote.app.ui.session.MessagePart
import dev.pi.remote.app.ui.session.messageBody
import dev.pi.remote.protocol.TurnUser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MessageExportTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun bodyOmitsLocalAttachmentPathsAndCanvasMetadataButSourceKeepsBoth() {
        val text = "尺寸是多少？\n\n[Canvas] boardId: \"plan\" v4 page=3\n" +
            "Use canvas_read if needed. For edits use canvas_update on this board, omit new card coordinates.\n" +
            "\"D:/private/pi-clipboard-a4bb53e9-parts drawing.png\""
        val turn = Samples.timeline.turns.first().copy(user = TurnUser(text), answer = text)
        val msg = turn.messageBody(MessagePart.User)
        assertEquals(text, msg.original)
        assertEquals(3, msg.quote?.page)
        assertEquals("尺寸是多少？", msg.display)
        assertEquals(listOf("parts drawing.png"), msg.files)
        assertEquals(text, turn.messageBody(MessagePart.Answer).display)
    }

    @Test fun aFilesOnlyPromptOffersFilenamesInsteadOfAnEmptyShare() {
        val turn = Samples.timeline.turns.first().copy(user = TurnUser("/private/pi-clipboard-a4bb53e9-文档.pdf"))
        val msg = turn.messageBody(MessagePart.User)
        assertTrue(msg.text.isEmpty())
        assertEquals("文档.pdf", msg.display)
    }

    @Test fun longMessageExportsVerbatimAndExpiresOnlyItsOwnCopies() {
        val text = "绘图\n\n🤝".repeat(12_000)
        assertTrue(MessageExport.asFile(text))
        assertFalse(MessageExport.asFile(text.take(MessageExport.INLINE_CHARS)))
        val folder = temp.newFolder()
        val other = folder.resolve("keep.txt").apply { writeText("old"); setLastModified(1L) }
        val now = System.currentTimeMillis()
        val file = MessageExport.save(folder, text, now)
        assertEquals(text, file.readText())
        assertTrue(file.name.endsWith(".txt"))
        MessageExport.save(folder, "latest", now + 25 * 3600_000L)
        assertFalse(file.exists())
        assertTrue(other.exists())
    }
}
