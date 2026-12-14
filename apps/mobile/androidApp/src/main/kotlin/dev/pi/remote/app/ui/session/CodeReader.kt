package dev.pi.remote.app.ui.session

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.rememberScrollableState
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Constraints
import kotlin.math.roundToInt
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.DialogBars
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner

@Composable
internal fun ReaderDialog(back: () -> Unit, content: @Composable () -> Unit) {
    Dialog(onDismissRequest = back, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DialogBars()
        BackHandler(onBack = back)
        Box(Modifier.fillMaxSize().background(Pi.c.bg).safeDrawingPadding()) { content() }
    }
}

@Composable
internal fun ReaderTitle(primary: String, secondary: String?, modifier: Modifier) {
    Column(modifier.padding(vertical = 6.dp)) {
        Text(primary, color = Pi.c.fg, style = Pi.t.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!secondary.isNullOrBlank()) {
            Text(secondary, color = Pi.c.fg2, style = Pi.t.meta, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
internal fun ReaderState(message: Int?, retry: (() -> Unit)? = null) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (message == null) Spinner()
        else Column(
            Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(stringResource(message), style = Pi.t.secondary, color = Pi.c.fg2)
            if (retry != null) QuietButton(stringResource(R.string.conn_retry), retry, color = Pi.c.blue)
        }
    }
}

@Composable
internal fun WrapAction(wrap: Boolean, set: (Boolean) -> Unit) {
    IconAction(
        if (wrap) PiIcons.Wrap else PiIcons.Lines,
        stringResource(if (wrap) R.string.reader_lines else R.string.reader_wrap),
        { set(!wrap) }, tint = if (wrap) Pi.c.blue else Pi.c.fg2,
    )
}

/** One horizontal offset per document, including lines newly brought on screen.
 * Only code moves. Pinned line numbers, comments and controls keep their positions.
 * Measure lazily with the real font, density, tab stops and fallback fonts. */
internal class CodePan(val wrap: Boolean) {
    private var furthest = 0f
    var offset by androidx.compose.runtime.mutableFloatStateOf(0f)
        private set

    fun include(extra: Int) { furthest = maxOf(furthest, extra.toFloat()) }

    fun scroll(delta: Float): Float {
        if (wrap || !delta.isFinite()) return 0f
        val before = offset
        offset = (before - delta).coerceIn(0f, furthest)
        return before - offset
    }

    fun reset() { offset = 0f }
}

@Composable
internal fun rememberCodePan(wrap: Boolean, source: Any?): CodePan =
    remember(wrap, source, LocalDensity.current) { CodePan(wrap) }

@Composable
internal fun Modifier.codeGestures(pan: CodePan): Modifier {
    if (pan.wrap) return this
    val state = rememberScrollableState { delta -> pan.scroll(delta) }
    return scrollable(state, Orientation.Horizontal)
}

@Composable
internal fun CodeText(content: AnnotatedString, pan: CodePan, modifier: Modifier) {
    val style = Pi.t.mono.copy(color = Pi.c.fg, fontSize = 13.sp, lineHeight = 20.sp)
    val bounds = if (pan.wrap) modifier else modifier.clipToBounds().layout { child, constraints ->
        val line = child.measure(constraints.copy(minWidth = 0, maxWidth = Constraints.Infinity))
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else line.width
        pan.include(line.width - width)
        layout(width, line.height) { line.place(-pan.offset.roundToInt(), 0) }
    }
    Text(content, style = style, softWrap = pan.wrap, modifier = bounds)
}

@Composable
internal fun ReaderSelectionBar(
    label: String,
    clear: () -> Unit,
    comment: (() -> Unit)?,
    cite: (() -> Unit)? = null,
    copy: (() -> Unit)? = null,
) {
    Row(Modifier.fillMaxWidth().background(Pi.c.surface).padding(start = 4.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        IconAction(PiIcons.X, stringResource(R.string.cancel), clear)
        ReaderTitle(label, stringResource(R.string.review_extend_hint), Modifier.weight(1f))
        if (copy != null) IconAction(PiIcons.Copy, stringResource(R.string.reader_copy_selection), copy, size = 18.dp)
        if (cite != null) QuietButton(stringResource(R.string.file_preview_cite), cite, color = Pi.c.fg)
        if (comment != null) IconAction(PiIcons.Comment, stringResource(R.string.review_comment), comment, Pi.c.blue)
    }
}

@Composable
internal fun LineNoteEditor(
    title: String, quote: List<String>, original: String, draft: String, onDraft: (String) -> Unit,
    onCancel: () -> Unit, onSave: () -> Unit, submit: Int, enabled: Boolean,
) {
    var discard by rememberSaveable { mutableStateOf(false) }
    fun back() {
        if (draft != original && (draft.isNotBlank() || original.isNotEmpty())) discard = true else onCancel()
    }
    ReaderDialog(::back) {
        val hint = stringResource(R.string.review_comment_hint)
        val focus = remember { FocusRequester() }
        var cursor by rememberSaveable { mutableStateOf(draft.length) }
        var end by rememberSaveable { mutableStateOf(draft.length) }
        var editing by remember { mutableStateOf(TextFieldValue(draft, TextRange(cursor, end))) }
        BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            val short = maxHeight < 216.dp
            Column(Modifier.widthIn(max = 720.dp).fillMaxSize()) {
                Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    IconAction(PiIcons.X, stringResource(R.string.cancel), ::back)
                    ReaderTitle(title, null, Modifier.weight(1f))
                    QuietButton(stringResource(submit), onSave, enabled = enabled && draft.isNotBlank(), color = Pi.c.blue)
                }
                if (!short) {
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)
                        .fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Pi.c.surface).padding(12.dp)) {
                        Text(quote.take(3).joinToString("\n") { it.take(250) }, style = Pi.t.monoSmall, color = Pi.c.fg2,
                            maxLines = if (this@BoxWithConstraints.maxHeight < 350.dp) 1 else 3, overflow = TextOverflow.Ellipsis)
                        if (quote.size > QUOTE_LINES || quote.sumOf { it.length } > 2048) {
                            Text(stringResource(R.string.reader_excerpt), style = Pi.t.meta, color = Pi.c.fg2)
                        }
                    }
                }
                BasicTextField(
                    editing, { next ->
                        editing = next
                        cursor = next.selection.start
                        end = next.selection.end
                        onDraft(next.text)
                    }, Modifier.weight(1f).fillMaxWidth().padding(horizontal = 18.dp, vertical = if (short) 2.dp else 14.dp)
                        .focusRequester(focus).semantics { contentDescription = hint },
                    textStyle = Pi.t.body.copy(color = Pi.c.fg), cursorBrush = SolidColor(Pi.c.blue),
                    decorationBox = { field ->
                        Box {
                            if (draft.isEmpty()) Text(hint, style = Pi.t.body, color = Pi.c.fg3)
                            field()
                        }
                    },
                )
            }
        }
        LaunchedEffect(Unit) { if (!discard) focus.requestFocus() }
        if (discard) ConfirmActionSheet(stringResource(R.string.reader_discard_title), stringResource(R.string.reader_discard),
            stringResource(R.string.share_discard), onCancel, { discard = false })
    }
}
