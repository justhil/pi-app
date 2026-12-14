package dev.pi.remote.app

import dev.pi.remote.app.ui.piui.ReportChart
import dev.pi.remote.app.ui.piui.ReportDiff
import dev.pi.remote.app.ui.piui.StatDelta
import dev.pi.remote.app.ui.piui.ReportTable
import dev.pi.remote.app.ui.piui.SeriesLayout
import dev.pi.remote.protocol.RemoteJson
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReportDataTest {
    @Test fun directionAndMeaningAreIndependent() {
        val lower = StatDelta.read(obj("""{"delta":"-12%","trend":"down","tone":"positive"}"""))
        assertEquals("↓ 12%", lower.text)
        assertEquals("positive", lower.tone)
        assertEquals(StatDelta("up", "negative", "↑ 38 ms"), StatDelta.read(obj("""{"delta":"+38 ms","trend":"down"}""")))
        assertEquals("→ 0%", StatDelta.read(obj("""{"delta":"0%","trend":"flat"}""")).text)
    }

    @Test fun diffComparesOnlyTheChangedRegionAndRetainsLineNumbers() {
        val source = (1..50_000).joinToString("\r\n") { "Line $it" }
        val newer = source.replace("Line 33333", "A\nB")
        val diff = ReportDiff.compare(source, newer)
        assertEquals(1, diff.removed)
        assertEquals(2, diff.added)
        assertEquals(33333, diff.lines.single { it.k == "del" }.o)
        assertEquals(33334, diff.lines.single { it.s == "B" }.n)
        assertEquals(2, diff.lines.count { it.k == "gap" })
        assertTrue(diff.lines.size < 12)
        assertTrue(ReportDiff.compare("a\n".repeat(65_536), "b\n".repeat(65_536)).oversized)
        assertEquals(0, ReportDiff.compare("abc\r\ndef", "abc\ndef").lines.size)
        assertEquals(1, ReportDiff.compare("", "hello").added)
        assertEquals(1, ReportDiff.compare("one", "").removed)
    }

    @Test fun stacksStayWithinTheirOwnAxisAndShape() {
        val chart = ReportChart(obj("""{"type":"bar","stacked":true,"series":[
            {"data":[400,100]},{"axis":"right","data":[1,2]},
            {"type":"area","data":[120,null]},{"data":[10,-50]}]}"""))
        val layout = SeriesLayout(chart.kind, chart.series, chart.stacked)
        assertEquals(2, layout.barGroups.size)
        assertEquals(0.0 to 1.0, layout.span(chart.series[1], 0))
        assertEquals(0.0 to 120.0, layout.span(chart.series[2], 0))
        assertNull(layout.span(chart.series[2], 1))
        assertEquals(400.0 to 410.0, layout.span(chart.series[3], 0))
        assertEquals(0.0 to -50.0, layout.span(chart.series[3], 1))
        assertTrue(checkNotNull(layout.scale(false, 4)).max >= 410)
        assertTrue(checkNotNull(layout.scale(true, 4)).max < 4)
    }

    private fun obj(raw: String) = RemoteJson.parseToJsonElement(raw).jsonObject

    @Test fun dualAxesPreserveUnitsAndLegendUsesPositionNotLabel() {
        val chart = ReportChart(obj("""{"x":["W36","W37"],"unit":"min","rightUnit":"%",
            "series":[{"name":"CI","data":[5.8,6]},{"name":"CI","axis":"right","data":[4.4,null]}]}"""))
        val table = chart.table()
        assertEquals("W36", table.cell(0, 0).text)
        assertEquals("5.8 min", table.cell(0, 1).text)
        assertEquals("4.4%", table.cell(0, 2).text)
        assertEquals("", table.cell(1, 2).text)
        val hideFirst = chart.toggle(0, 0)
        assertEquals(listOf(1), chart.visible(hideFirst).map { it.index })
        assertEquals(hideFirst, chart.toggle(hideFirst, 1))
        assertEquals(0, chart.toggle(hideFirst, 0))
        assertTrue(table.rowText(0).contains("4.4%"))
    }

    @Test fun percentagesUseTheWholePositiveStackAndKeepMissingSlots() {
        val chart = ReportChart(obj("""{"stacked":true,"percent":true,"unit":"min",
            "series":[{"data":[1,-3,null,0]},{"data":[2,4,8,0]}]}"""))
        assertEquals(listOf(33.3, 0.0, null, 0.0), chart.series[0].data)
        assertEquals(listOf(66.7, 100.0, 100.0, 0.0), chart.visible(1).single().data)
        assertEquals("33.3%", chart.table().cell(0, 1).text)
    }

    @Test fun columnsSortNumbersExactlyThenInvalidAndKeepBlanksLast() {
        val table = checkNotNull(ReportTable.from(obj("""{"columns":[{"key":"ms","type":"number"}],
          "rows":[{"ms":null},{"ms":"€1,010.12"},{"ms":"n/a"},{"ms":"12.60%"},{"ms":12.6},
          {"ms":-5},{"ms":"9007199254740993"},{"ms":"9007199254740992"}]}""")))
        assertEquals(listOf(5,3,4,1,7,6,2,0), table.matching("", 0, false))
        assertEquals(listOf(6,7,1,3,4,5,2,0), table.matching("", 0, true))
        assertEquals(listOf(2), table.matching(" N/A ", -1, false))
        assertEquals("12.60%", table.cell(3, 0).text)
    }

    @Test fun datesUseTheirZoneAndUndeclaredLateColumnsAreStillSearchable() {
        val table = checkNotNull(ReportTable.from(obj("""{"columns":[{"key":"date","type":"date"}],
          "rows":[{"date":"2025-02-02"},{"date":"2025-02-02T05:20:00+08:00"},{"date":"invalid"}]}""")))
        assertEquals(listOf(1, 0, 2), table.matching("", 0, false))
        val sparse = checkNotNull(ReportTable.from(obj("""{"rows":[{"x":"7"},{"y":"Pi"},{"x":"45"}]}""")))
        assertEquals(listOf(1), sparse.matching("pi", -1, false))
        assertEquals(listOf(2,0,1), sparse.matching("", 0, true))
        assertNull(ReportTable.from(obj("""{"rows":[],"columns":[{}]}""")))
    }
}
