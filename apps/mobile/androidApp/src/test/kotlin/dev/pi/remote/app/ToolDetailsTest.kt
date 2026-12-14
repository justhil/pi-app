package dev.pi.remote.app

import dev.pi.remote.app.ui.session.ToolBody
import dev.pi.remote.app.ui.session.ToolDiff
import dev.pi.remote.app.ui.session.activitySteps
import dev.pi.remote.protocol.ToolStep
import kotlinx.serialization.json.put
import dev.pi.remote.protocol.DiffLine
import dev.pi.remote.protocol.RenderNode
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ToolDetailsTest {
    @Test fun largeRunCanBeFilteredByFailureOrPath() {
        val steps = List(400) { i ->
            val node = RenderNode("bash", "verify", status = "ok", fields = buildJsonObject {
                put("command", "check project-$i/")
                put("exitCode", if (i % 40 == 0) 1 else 0)
            }, fallbackText = "verify")
            ToolStep("id$i", "tool", "call$i", "bash", "run", node, "ok")
        }
        assertEquals(10, activitySteps(steps, "", true).size)
        assertEquals(listOf(steps[83]), activitySteps(steps, "PROJECT-83/", false))
        assertTrue(activitySteps(steps, "83/", true).isEmpty())
    }

    @Test fun editsKeepTheirPatchWhenTheRetainedOutputIsOnlyAReceipt() {
        val patch = "-old\n+new"
        val edit = RenderNode("edit", "file", status = "ok", fields = buildJsonObject { },
            preview = patch, detail = true, fallbackText = "edit")
        val body = ToolBody(edit, "done")
        assertEquals(patch, body.main)
        assertEquals("done", body.receipt)
        assertTrue(body.limited)
        val history = ToolBody(edit.copy(template = "bash"), patch)
        assertTrue(history.limited)
        val live = ToolBody(edit.copy(template = "bash"), "123456")
        assertFalse(live.limited)
        assertEquals("123456", live.copy)
    }

    @Test fun preservesPiLineNumbersAndDoesNotInventNumbersForReplacementPairs() {
        val patch = ToolDiff("  89 context\r\n-   90 old\n+123   new\n    ...\n-old\n+++value")
        assertEquals(3, patch.digits)
        assertEquals(listOf(
            DiffLine("ctx", o = 89, s = "context"),
            DiffLine("del", o = 90, s = "old"),
            DiffLine("add", n = 123, s = "  new"),
            DiffLine("gap", s = ""),
            DiffLine("del", s = "old"),
            DiffLine("add", s = "++value"),
        ), patch.lines)
    }

    @Test fun legacyHunksAndGiantInputsRemainReadable() {
        val lines = ToolDiff("--- a\n+++ b\n@@ -21,2 +60,2 @@\n-12 mm\n+13 mm\n end\n" +
            "@@ -9999999999999 +2 @@\n-a\n+" + "大".repeat(4000)).lines
        assertEquals(DiffLine("del", o = 21, s = "12 mm"), lines[3])
        assertEquals(DiffLine("add", n = 60, s = "13 mm"), lines[4])
        assertEquals(DiffLine("ctx", o = 22, n = 61, s = "end"), lines[5])
        assertTrue(lines.all { it.s.length <= 512 })
        assertEquals("大".repeat(4000), lines.drop(8).joinToString("") { it.s })
    }
}
