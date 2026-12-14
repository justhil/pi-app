package dev.pi.remote.app

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import dev.pi.remote.app.ui.session.SlashItem
import dev.pi.remote.app.ui.session.builtinSlash
import dev.pi.remote.app.ui.session.slashItems
import dev.pi.remote.protocol.CommandInfo
import dev.pi.remote.app.ui.session.filterSlash
import dev.pi.remote.app.ui.session.insertSlash
import dev.pi.remote.app.ui.session.slashToken
import dev.pi.remote.app.ui.session.stripSlash
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SlashTest {
    private fun v(s: String) = TextFieldValue(s, TextRange(s.length))

    @Test fun tokenOnlyAtLineStart() {
        assertEquals(0 until 4, slashToken(v("/rev")))
        assertEquals(6 until 9, slashToken(v("hello\n/sk")))
        assertNull(slashToken(v("see a/b")))
        assertNull(slashToken(v("/review now")))
        assertNull(slashToken(v("x /re")))
    }

    @Test fun insertReplacesTokenOrPrefixes() {
        assertEquals("/review ", insertSlash(v("/rev"), "/review").text)
        assertEquals("/skill:pdf fill this", insertSlash(v("fill this"), "/skill:pdf").text)
        val r = insertSlash(v(""), "/todos")
        assertEquals("/todos ", r.text)
        assertEquals(TextRange(7), r.selection)
        assertEquals("", stripSlash(v("/mod")).text)
    }

    @Test fun midTokenCompletionDoesNotDestroyAPathOrExistingDraft() {
        val middle = TextFieldValue("/review now", TextRange(3))
        assertEquals("/todos now", insertSlash(middle, "/todos").text)
        assertNull(slashToken(TextFieldValue("/home/user", TextRange(3))))
        assertEquals("/review   paragraph", insertSlash(v("  paragraph"), "/review").text)
        assertEquals("/review line 1", insertSlash(v("line 1\n/rev"), "/review").text)
        assertEquals("/skill:pdf 320", insertSlash(v("/skill:pdf 320"), "/skill:pdf").text)
        val names = listOf(SlashItem("/review", "", "prompt"))
        assertEquals("/todos 123", insertSlash(v("/review 123"), "/todos", names).text)
        assertEquals("/todos /windows 123", insertSlash(v("/windows 123"), "/todos", names).text)
        assertEquals("/canvas", builtinSlash(" /Canvas "))
        assertNull(builtinSlash("/canvas update"))
    }

    @Test fun localCommandsWinAndDuplicateNamesNeverBecomeLazyListKeys() {
        val result = slashItems(listOf(
            CommandInfo("MODEL", category = "extension"), CommandInfo("review", category = "prompt"),
            CommandInfo("/review", category = "skill"), CommandInfo("missing data", category = "prompt"),
        )) { "builtin" }
        assertEquals("builtin", result.single { it.name == "/model" }.category)
        assertEquals("prompt", result.single { it.name == "/review" }.category)
        assertEquals(1, result.count { it.category != "builtin" })
    }

    @Test fun filterRanksNameBeforeDescription() {
        val items = listOf(
            SlashItem("/review", "look at diff", "prompt"),
            SlashItem("/skill:pdf", "Read PDF forms", "skill"),
            SlashItem("/todos", "pdf exports", "extension"),
        )
        assertEquals(listOf("/skill:pdf", "/todos"), filterSlash(items, "pdf").map { it.name })
        assertEquals(listOf("/review"), filterSlash(items, "/rev").map { it.name })
        assertEquals(3, filterSlash(items, "").size)
    }
}

class MentionTest {
    private fun v(s: String, at: Int = s.length) = androidx.compose.ui.text.input.TextFieldValue(s, TextRange(at))

    @Test fun quotesPathsWithSpaces() {
        assertEquals("@src/a.ts", dev.pi.remote.app.ui.session.fileMention("src/a.ts"))
        assertEquals("@\"docs/设计 说明.md\"", dev.pi.remote.app.ui.session.fileMention("docs/设计 说明.md"))
    }

    @Test fun insertsAtCursorWithSpacing() {
        val r = dev.pi.remote.app.ui.session.insertMentions(v("看看这个"), listOf("src/a.ts", "b.md"))
        assertEquals("看看这个 @src/a.ts @b.md ", r.text)
        assertEquals(r.text.length, r.selection.end)
        assertEquals("fix @a.ts now", dev.pi.remote.app.ui.session.insertMentions(v("fix now", 4), listOf("a.ts")).text)
    }
}
