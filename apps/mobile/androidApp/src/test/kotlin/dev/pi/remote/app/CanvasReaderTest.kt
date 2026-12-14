package dev.pi.remote.app

import androidx.compose.foundation.clickable
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.pi.remote.app.theme.PiTheme
import dev.pi.remote.app.ui.canvas.CanvasCardReader
import dev.pi.remote.app.ui.canvas.CardInspection
import dev.pi.remote.app.ui.rich.MermaidSource
import dev.pi.remote.protocol.CanvasNodeWire
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
@Config(sdk = [35], qualifiers = "zh-w320dp-h660dp-mdpi")
class CanvasReaderTest {
    @get:Rule val compose = createComposeRule()

    @Test fun openNeedsNoOtherRecompositionAndOnlyReadsLiveTextAfterRefresh() {
        val reader = CardInspection()
        val card = CanvasNodeWire("card", "note", 0, 0, 300, 180, title = "120 mm")
        val latest = mutableStateOf(card)
        var target: String? = null
        compose.setContent {
            PiTheme(dark = false) {
                Text("Inspect", Modifier.clickable { reader.open("board", card) })
                if (reader.reading("board")) reader.node?.let { displayed ->
                    CanvasCardReader(
                        displayed, latest.value, MermaidSource { null }, reader::close,
                        onRefresh = { reader.open("board", latest.value) }, onLocate = {}, onEdit = null,
                        onAsk = { target = displayed.title }, image = { null },
                    )
                }
            }
        }
        compose.onNodeWithText("Inspect").performClick()
        compose.onNodeWithText("120 mm").assertExists()
        compose.runOnIdle { latest.value = card.copy(title = "128 mm") }
        compose.onNodeWithText("120 mm").assertExists()
        compose.onNodeWithText("提问").assertDoesNotExist()
        compose.onNodeWithText("查看更新").performClick()
        compose.onNodeWithText("128 mm").assertExists()
        compose.onNodeWithText("提问").performClick()
        compose.runOnIdle { assertEquals("128 mm", target) }
    }
}
