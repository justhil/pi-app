package dev.pi.remote.app

import dev.pi.remote.app.ui.session.TodoProgress
import dev.pi.remote.protocol.TodoItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TodoProgressTest {
    @Test fun separatesCancelledWorkAndPrefersTheActiveStep() {
        val p = TodoProgress(listOf(
            TodoItem("1", "a", "cancelled"), TodoItem("2", "b", "pending"),
            TodoItem("3", "c", "in_progress"), TodoItem("4", "d", "completed"),
        ))
        assertEquals(3, p.total)
        assertEquals(1, p.done)
        assertEquals(1, p.cancelled)
        assertEquals(listOf("b", "c"), p.active.map { it.text })
        assertEquals("c", p.current?.text)
        assertEquals("T\n- ~~a~~\n- [ ] b\n- [ ] c\n- [x] d", p.text("T"))
        val cancelled = TodoProgress(p.items.take(1))
        assertEquals(0, cancelled.total)
        assertNull(cancelled.current)
    }
}
