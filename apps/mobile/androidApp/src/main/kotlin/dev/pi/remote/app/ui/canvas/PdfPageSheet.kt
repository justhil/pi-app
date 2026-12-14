package dev.pi.remote.app.ui.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton

@Composable
internal fun PdfPageSheet(total: Int, onImport: (IntRange) -> Unit, onDismiss: () -> Unit) {
    val step = PdfPageImporter.LIMIT
    var start by rememberSaveable(total) { mutableStateOf("1") }
    var end by rememberSaveable(total) { mutableStateOf(minOf(total, step).toString()) }
    val range = PdfPageImporter.range(start.toIntOrNull() ?: 0, end.toIntOrNull() ?: 0, total)
    PiSheet(onDismiss) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.canvas_pdf_pages), style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
                QuietButton(stringResource(R.string.cancel), onDismiss)
            }
            Text(stringResource(R.string.canvas_pdf_limit, total, step), style = Pi.t.secondary, color = Pi.c.fg2)
            if (total > step) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items((total - 1) / step + 1) { index ->
                        val first = index * step + 1
                        val last = minOf(total, first + step - 1)
                        val active = range == first..last
                        Row(
                            Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp))
                                .background(if (active) Pi.c.blue.copy(alpha = .12f) else Pi.c.surface)
                                .semantics { selected = active }
                                .clickable { start = first.toString(); end = last.toString() }
                                .padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(if (first == last) first.toString() else "$first–$last",
                                color = if (active) Pi.c.blue else Pi.c.fg, style = Pi.t.body)
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PageNumber(start, stringResource(R.string.canvas_pdf_from), Modifier.weight(1f), ImeAction.Next) { start = it }
                PageNumber(end, stringResource(R.string.canvas_pdf_to), Modifier.weight(1f), ImeAction.Done) { end = it }
            }
            if (range == null) Text(stringResource(R.string.canvas_pdf_invalid, step), color = Pi.c.bad, style = Pi.t.secondary)
            val count = range?.count() ?: 0
            PrimaryButton(
                when (count) {
                    0 -> stringResource(R.string.canvas_pdf_pages)
                    1 -> stringResource(R.string.canvas_pdf_one, range!!.first)
                    else -> stringResource(R.string.canvas_pdf_action, count)
                },
                { if (range != null) onImport(range) }, Modifier.fillMaxWidth(), enabled = range != null,
            )
        }
    }
}

@Composable
private fun PageNumber(value: String, label: String, modifier: Modifier, action: ImeAction, onEdit: (String) -> Unit) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = Pi.t.meta, color = Pi.c.fg2)
        BasicTextField(
            value, { onEdit(it.filter(Char::isDigit).take(8)) },
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Pi.c.surface)
                .semantics { contentDescription = label }.heightIn(min = 48.dp).padding(14.dp),
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = action),
            cursorBrush = SolidColor(Pi.c.blue), textStyle = Pi.t.body.copy(color = Pi.c.fg),
        )
    }
}
