package dev.pi.remote.app.ui.session

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.ImageBitmap
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.reducedMotion
import dev.pi.remote.app.ui.canvas.canvasSampleSize
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.protocol.UiAskQuestions
import dev.pi.remote.protocol.UiConfirm
import dev.pi.remote.protocol.UiEditor
import dev.pi.remote.protocol.UiImageReview
import dev.pi.remote.protocol.UiInput
import dev.pi.remote.protocol.UiRequest
import dev.pi.remote.protocol.UiResponse
import dev.pi.remote.protocol.UiSelect
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val IMAGE_CHOICES = listOf("approve", "revise", "reject", "cancel")

/**
 * Docked card that replaces the composer while pi waits for an answer. Answers use the exact
 * payloads the desktop dialogs send (extension-ui-host.tsx), so the worker cannot tell them apart.
 */
@Composable
internal fun QuestionCard(
    req: UiRequest, draft: QuestionDraft, enabled: Boolean, busy: Boolean, error: Int?,
    onAnswer: (UiResponse) -> Unit, onSkip: () -> Unit, onLater: () -> Unit,
) {
    var confirm by rememberSaveable(req.id) { mutableStateOf(false) }
    if (confirm) ConfirmActionSheet(
        stringResource(R.string.question_skip_confirm), stringResource(R.string.question_skip_body),
        stringResource(R.string.question_skip), { confirm = false; if (enabled) onSkip() }, { confirm = false },
    )
    val shape = RoundedCornerShape(20.dp)
    Column(
        Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 6.dp)
            .clip(shape).background(Pi.c.bg).border(1.dp, Pi.c.line, shape)
            .heightIn(max = 540.dp).verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val compact = maxWidth < 338.dp || androidx.compose.ui.platform.LocalDensity.current.fontScale > 1.1f
            Row(Modifier.fillMaxWidth().padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (busy) Spinner() else PiIcon(PiIcons.Question, Pi.c.blue, 18.dp)
                Spacer(Modifier.width(8.dp))
                Text(stringResource(if (busy) R.string.question_sending else R.string.question_title),
                    style = Pi.t.secondary, color = Pi.c.blue, modifier = Modifier.weight(1f))
                if (compact) IconAction(PiIcons.Pause, stringResource(R.string.thread_later), onLater, enabled = !busy)
                else QuietButton(stringResource(R.string.thread_later), onLater, enabled = !busy)
                QuietButton(stringResource(R.string.question_skip), { confirm = true }, color = Pi.c.fg3, enabled = enabled)
            }
        }
        if (error != null) Text(stringResource(error), style = Pi.t.secondary, color = Pi.c.bad,
            modifier = Modifier.padding(horizontal = 6.dp))
        if (!enabled && !busy) Text(stringResource(R.string.question_offline), style = Pi.t.secondary,
            color = Pi.c.fg2, modifier = Modifier.padding(horizontal = 6.dp))
        when (req) {
            is UiSelect -> SelectBody(req.title, req.options, draft, enabled) { onAnswer(UiResponse(req.id, value = it)) }
            is UiConfirm -> ConfirmBody(req, enabled) { onAnswer(UiResponse(req.id, confirmed = it)) }
            is UiInput -> TextBody(req.title, req.placeholder, draft, multiline = false, enabled) { onAnswer(UiResponse(req.id, value = it)) }
            is UiEditor -> TextBody(req.title, null, draft, multiline = true, enabled) { onAnswer(UiResponse(req.id, value = it)) }
            is UiAskQuestions -> AskBody(req, draft, enabled, onAnswer)
            is UiImageReview -> ImageReviewBody(req, draft, enabled, onAnswer)
            else -> Text(stringResource(R.string.question_unsupported), style = Pi.t.body.copy(color = Pi.c.fg2), modifier = Modifier.padding(horizontal = 6.dp))
        }
    }
}

@Composable
private fun Prompt(text: String) = Text(text, style = Pi.t.body.copy(color = Pi.c.fg), modifier = Modifier.padding(horizontal = 6.dp))

@Composable
private fun OptionRow(label: String, description: String?, selected: Boolean, multi: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp))
            .background(if (selected) Pi.c.blue.copy(alpha = .09f) else Pi.c.bg)
            .then(if (multi) Modifier.toggleable(value = selected, role = Role.Checkbox) { onClick() }
                else Modifier.selectable(selected, role = Role.RadioButton, onClick = onClick))
            .padding(horizontal = 12.dp, vertical = 12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        val shape = if (multi) RoundedCornerShape(4.dp) else CircleShape
        Box(
            Modifier.padding(top = 2.dp).size(16.dp).clip(shape).then(
                if (selected) Modifier.background(Pi.c.blue) else Modifier.border(1.5.dp, Pi.c.fg3, shape),
            ),
            contentAlignment = Alignment.Center,
        ) {
            if (selected && multi) PiIcon(PiIcons.Check, Pi.c.bg, 11.dp)
            else if (selected) Box(Modifier.size(6.dp).clip(CircleShape).background(Pi.c.bg))
        }
        Spacer(Modifier.width(12.dp))
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, style = Pi.t.body.copy(color = Pi.c.fg))
            description?.let { Text(it, style = Pi.t.secondary.copy(color = Pi.c.fg3)) }
        }
    }
}

@Composable
private fun InputBox(value: String, onChange: (String) -> Unit, placeholder: String, multiline: Boolean) {
    Box(Modifier.fillMaxWidth().heightIn(min = if (multiline) 96.dp else 48.dp).clip(RoundedCornerShape(12.dp)).background(Pi.c.surface).padding(horizontal = 14.dp, vertical = 11.dp)) {
        if (value.isEmpty()) Text(placeholder, style = Pi.t.body.copy(color = Pi.c.fg3))
        BasicTextField(value, onChange, textStyle = Pi.t.body.copy(color = Pi.c.fg), cursorBrush = SolidColor(Pi.c.fg), singleLine = !multiline, modifier = Modifier.fillMaxWidth().semantics { contentDescription = placeholder })
    }
}

@Composable
private fun SubmitRow(enabled: Boolean, onSubmit: () -> Unit) {
    Row(Modifier.fillMaxWidth()) {
        Spacer(Modifier.weight(1f))
        PrimaryButton(stringResource(R.string.question_submit), onSubmit, enabled = enabled)
    }
}

@Composable
private fun SelectBody(title: String, options: List<String>, draft: QuestionDraft, enabled: Boolean, onPick: (String) -> Unit) {
    val picked = draft.picked
    Prompt(title)
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) { options.forEachIndexed { i, o -> OptionRow(o, null, picked == i, false) { draft.picked = i } } }
    SubmitRow(enabled && picked != null) { picked?.let { options.getOrNull(it)?.let(onPick) } }
}

@Composable
private fun ConfirmBody(req: UiConfirm, enabled: Boolean, onDecide: (Boolean) -> Unit) {
    Prompt(req.title)
    Text(req.message, style = Pi.t.secondary.copy(color = Pi.c.fg2), modifier = Modifier.padding(horizontal = 6.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        QuietButton(stringResource(R.string.confirm_no), { onDecide(false) }, enabled = enabled)
        Spacer(Modifier.width(6.dp))
        PrimaryButton(stringResource(R.string.confirm_yes), { onDecide(true) }, enabled = enabled)
    }
}

@Composable
private fun TextBody(title: String, placeholder: String?, draft: QuestionDraft, multiline: Boolean, enabled: Boolean, onSubmit: (String) -> Unit) {
    val text = draft.text
    Prompt(title)
    InputBox(text, { draft.text = it }, placeholder ?: stringResource(R.string.question_input_hint), multiline)
    SubmitRow(enabled && (multiline || text.isNotBlank())) { onSubmit(text) }
}

private const val AUTO_ADVANCE_MS = 240L

/**
 * Multi-page questionnaire, same behaviour as the desktop's questionnaire-dialog: step tabs with
 * answered marks (tap to jump), opens on the first unanswered question, single-choice answers
 * advance on their own, submit sends you to anything still open, drafts outlive "later". Swipe
 * sideways to change question.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AskBody(req: UiAskQuestions, draft: QuestionDraft, enabled: Boolean, onAnswer: (UiResponse) -> Unit) {
    val qs = req.questions
    if (qs.isEmpty()) {
        Prompt(stringResource(R.string.question_unsupported))
        return
    }
    val drafts = draft.answers
    val tab = draft.tab
    val still = reducedMotion()
    var forward by remember { mutableStateOf(true) }
    var notice by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    var advance by remember { mutableStateOf<Job?>(null) }
    val many = qs.size > 1
    val unansweredText = stringResource(R.string.question_unanswered)

    fun goTo(i: Int) {
        advance?.cancel()
        if (i == tab || i !in qs.indices) return
        forward = i > tab
        draft.tab = i
        notice = null
    }
    fun update(index: Int, d: AnswerDraft) {
        if (index != draft.tab) return
        advance?.cancel()
        draft.answers = draft.answers.toMutableList().also { it[index] = d }
        notice = null
    }
    fun submit() {
        advance?.cancel()
        val open = drafts.indices.filter { !drafts[it].answered }
        if (open.isNotEmpty()) {
            if (open[0] != tab) goTo(open[0])
            notice = unansweredText.format(open.size)
            return
        }
        val answers = JsonArray(qs.mapIndexed { i, q ->
            val d = drafts[i]
            buildJsonObject {
                put("questionIndex", i)
                put("question", q.question)
                when {
                    d.useCustom && d.custom.isNotBlank() -> {
                        put("kind", "custom")
                        put("answer", d.custom.trim())
                    }
                    q.multiSelect == true -> {
                        put("kind", "multi")
                        put("answer", JsonNull)
                        // Keep the extension's option order, not the tap order.
                        put("selected", JsonArray(q.options.map { it.label }.filter { it in d.selected }.map { JsonPrimitive(it) }))
                    }
                    else -> {
                        put("kind", "option")
                        d.selected.firstOrNull()?.let { put("answer", it) } ?: put("answer", JsonNull)
                    }
                }
            }
        })
        onAnswer(UiResponse(req.id, result = buildJsonObject { put("cancelled", false); put("answers", answers) }))
    }

    if (many) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                qs.forEachIndexed { i, q ->
                    val current = i == tab
                    val answered = drafts[i].answered
                    Column(
                        Modifier.widthIn(min = 48.dp, max = 140.dp).heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp))
                            .selectable(current, role = Role.Tab) { goTo(i) }.padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (answered) {
                                PiIcon(PiIcons.Check, if (current) Pi.c.fg else Pi.c.fg3, 11.dp)
                                Spacer(Modifier.width(3.dp))
                            }
                            Text(
                                q.header?.takeIf { it.isNotBlank() } ?: "${i + 1}",
                                style = Pi.t.meta.copy(color = if (current) Pi.c.fg else if (answered) Pi.c.fg2 else Pi.c.fg3),
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Box(Modifier.padding(top = 4.dp).fillMaxWidth().height(1.5.dp).background(if (current) Pi.c.blue else Color.Transparent))
                    }
                }
            }
            Text("${tab + 1} / ${qs.size}", style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(start = 6.dp, end = 6.dp))
        }
    }

    AnimatedContent(
        targetState = tab,
        transitionSpec = {
            val dir = if (forward) 1 else -1
            if (still) androidx.compose.animation.EnterTransition.None togetherWith androidx.compose.animation.ExitTransition.None
            else (slideInHorizontally(tween(200)) { it / 6 * dir } + fadeIn(tween(160))) togetherWith fadeOut(tween(100))
        },
        label = "question",
        modifier = Modifier.pointerInput(qs.size) {
            var dx = 0f
            detectHorizontalDragGestures(onDragStart = { dx = 0f }, onDragEnd = {
                if (dx < -60.dp.toPx()) goTo(draft.tab + 1) else if (dx > 60.dp.toPx()) goTo(draft.tab - 1)
            }) { _, d -> dx += d }
        },
    ) { i ->
        val q = qs[i]
        val d = drafts[i]
        val multi = q.multiSelect == true
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!many) q.header?.takeIf { it.isNotBlank() }?.let { Text(it, style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(horizontal = 6.dp)) }
            Prompt(q.question)
            if (multi) Text(stringResource(R.string.question_multi_hint), style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(horizontal = 6.dp))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for (o in q.options) {
                    OptionRow(o.label, o.description, o.label in d.selected && !d.useCustom, multi) {
                        val next = if (multi) {
                            d.copy(selected = if (o.label in d.selected) d.selected - o.label else d.selected + o.label, useCustom = false)
                        } else {
                            d.copy(selected = listOf(o.label), useCustom = false)
                        }
                        update(i, next)
                        if (!multi && i < qs.lastIndex && i == draft.tab) {
                            advance?.cancel()
                            advance = scope.launch {
                                delay(AUTO_ADVANCE_MS)
                                goTo(i + 1)
                            }
                        }
                    }
                }
                OptionRow(stringResource(R.string.question_other), stringResource(R.string.question_other_desc), d.useCustom, false) {
                    update(i, d.copy(useCustom = true, selected = if (multi) emptyList() else d.selected))
                }
            }
            if (d.useCustom) InputBox(d.custom, { update(i, d.copy(custom = it, useCustom = true)) }, stringResource(R.string.question_input_hint), false)
            // Option previews (desktop shows them beside the list; here below it).
            val preview = if (d.useCustom) null else q.options.firstOrNull { it.label == d.selected.firstOrNull() && !it.preview.isNullOrEmpty() }?.preview
            if (!multi && preview != null) {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Pi.c.surface).padding(10.dp)) {
                    Text(stringResource(R.string.question_preview), style = Pi.t.small.copy(color = Pi.c.fg3))
                    Spacer(Modifier.height(4.dp))
                    Text(preview, style = Pi.t.monoSmall.copy(color = Pi.c.fg), modifier = Modifier.heightIn(max = 220.dp).verticalScroll(rememberScrollState()))
                }
            }
        }
    }

    notice?.let { Text(it, style = Pi.t.meta.copy(color = Pi.c.warn), textAlign = TextAlign.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp)) }
    val last = tab == qs.lastIndex
    Row(Modifier.fillMaxWidth()) {
        if (tab > 0) QuietButton(stringResource(R.string.detail_prev), { goTo(tab - 1) })
        Spacer(Modifier.weight(1f))
        PrimaryButton(if (last) stringResource(R.string.question_submit) else stringResource(R.string.detail_next), { if (last) submit() else goTo(tab + 1) }, enabled = !last || enabled)
    }
}

@Composable
private fun ImageReviewBody(req: UiImageReview, draft: QuestionDraft, enabled: Boolean, onAnswer: (UiResponse) -> Unit) {
    val picked = draft.picked
    val feedback = draft.text
    var bitmap by remember(req.id) { mutableStateOf<ImageBitmap?>(null) }
    var loading by remember(req.id) { mutableStateOf(true) }
    var expanded by rememberSaveable(req.id) { mutableStateOf(false) }
    LaunchedEffect(req.image) {
        bitmap = withContext(Dispatchers.Default) {
            runCatching {
                val b64 = req.image.substringAfter("base64,", req.image)
                require(b64.length <= 24 * 1024 * 1024)
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                opts.inSampleSize = canvasSampleSize(opts.outWidth, opts.outHeight, 4_000_000)
                require(opts.inSampleSize > 0)
                opts.inJustDecodeBounds = false
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)?.asImageBitmap()
            }.getOrNull()
        }
        loading = false
    }
    Prompt(req.title)
    if (loading) Spinner()
    if (!loading && bitmap == null) Text(stringResource(R.string.question_image_error), style = Pi.t.secondary, color = Pi.c.warn)
    bitmap?.let { image ->
        Image(image, contentDescription = req.title, contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxWidth().heightIn(max = 240.dp).clip(RoundedCornerShape(10.dp))
                .clickable(role = Role.Button, onClickLabel = stringResource(R.string.question_preview_image)) { expanded = true })
        if (expanded) PicturePreview(image, req.title, { expanded = false })
    }
    Text(req.question, style = Pi.t.secondary.copy(color = Pi.c.fg2), modifier = Modifier.padding(horizontal = 6.dp))
    req.context?.let { Text(it, style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(horizontal = 6.dp)) }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) { req.options.forEachIndexed { i, o -> OptionRow(o, null, picked == i, false) { draft.picked = i } } }
    if (req.allowFeedback) InputBox(feedback, { draft.text = it }, stringResource(R.string.question_feedback), multiline = false)
    if (req.options.size > IMAGE_CHOICES.size) Prompt(stringResource(R.string.question_unsupported))
    SubmitRow(enabled && bitmap != null && picked != null && picked in IMAGE_CHOICES.indices) {
        val i = picked?.takeIf { it in IMAGE_CHOICES.indices && it in req.options.indices } ?: return@SubmitRow
        onAnswer(UiResponse(req.id, result = buildJsonObject {
            put("choice", IMAGE_CHOICES[i])
            put("label", req.options[i])
            if (req.allowFeedback && feedback.isNotBlank()) put("feedback", feedback)
        }))
    }
}
