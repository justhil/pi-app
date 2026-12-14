package dev.pi.remote.app.ui.rich

import android.annotation.SuppressLint
import android.graphics.Color as AColor
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.session.CodePreview
import dev.pi.remote.app.ui.session.ReaderDialog
import kotlinx.coroutines.delay
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.Segmented
import kotlinx.serialization.json.JsonPrimitive

/**
 * WebView-backed blocks. HTML previews run with JavaScript, network and navigation disabled;
 * KaTeX ships in the APK; mermaid comes from the desktop (hash-checked). The page reports its
 * height through a tiny JS bridge so the block sizes to its content (capped).
 */

private const val MAX_HEIGHT_DP = 480
private data class WebMeasure(val page: Int, val chars: Int, val width: Int, val density: Float)

// Remember the size, never a WebView, a rendered bitmap, or the original content.
private val measuredHeights = android.util.LruCache<WebMeasure, Int>(200)

private class HeightBridge(val onHeight: (Int) -> Unit) {
    @JavascriptInterface
    fun height(px: Int) = onHeight(px)
}

/** A page and its callbacks have one lifetime. In particular, results for a disposed
 * page must not resize its successor in a recycled timeline cell. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun SandboxWebView(
    html: String, js: Boolean, baseUrl: String?, allowFiles: Boolean, maxHeightDp: Int = MAX_HEIGHT_DP,
    expanded: Boolean = false, expand: (() -> Unit)? = null, onFailure: (() -> Unit)? = null,
) {
    if (LocalInspectionMode.current) return
    val density = LocalDensity.current.density
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val width = constraints.maxWidth
        val measure = remember(html, width, density) { WebMeasure(html.hashCode(), html.length, width, density) }
        key(html, width, density, expanded) {
            var heightPx by remember { mutableIntStateOf(measuredHeights.get(measure) ?: 0) }
            var ready by remember { mutableStateOf(!js) }
            val fail by rememberUpdatedState(onFailure)
            var disposed by remember { mutableStateOf(false) }
            val report: (Int) -> Unit = { px ->
                if (!disposed) {
                    if (px < 0) fail?.invoke() else {
                        ready = true
                        if (px > 0 && !expanded) {
                            heightPx = px
                            measuredHeights.put(measure, px)
                        }
                    }
                }
            }
            if (js && onFailure != null) LaunchedEffect(Unit) {
                delay(16_000)
                if (!ready) fail?.invoke()
            }
            val height = if (heightPx > 0) (heightPx / density).toInt() + 2 else 120
            Column(Modifier.fillMaxWidth()) {
                val bounds = if (expanded) Modifier.fillMaxSize()
                    else Modifier.fillMaxWidth().height(height.coerceIn(40, maxHeightDp).dp)
                Box(bounds, contentAlignment = Alignment.Center) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize().alpha(if (ready) 1f else 0f),
                        factory = { context ->
                            WebView(context).apply {
                                setBackgroundColor(AColor.TRANSPARENT)
                                settings.javaScriptEnabled = js
                                settings.blockNetworkLoads = true
                                settings.allowFileAccess = allowFiles
                                settings.allowContentAccess = false
                                settings.domStorageEnabled = false
                                settings.setGeolocationEnabled(false)
                                settings.setSupportZoom(expanded)
                                settings.builtInZoomControls = expanded
                                settings.displayZoomControls = false
                                webViewClient = object : WebViewClient() {
                                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                                    override fun onPageFinished(view: WebView, url: String?) {
                                        if (!js && !expanded && !disposed) {
                                            view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                                                override fun onComplete(requestId: Long) {
                                                    if (!disposed) report((view.contentHeight * density).toInt())
                                                }
                                            })
                                        }
                                    }
                                }
                                if (js) addJavascriptInterface(HeightBridge { px -> post { report(px) } }, "PiHost")
                                loadDataWithBaseURL(baseUrl, html, "text/html", "utf-8", null)
                            }
                        },
                        onRelease = { disposed = true; it.destroy() },
                    )
                    if (!ready) PreviewLoading(R.string.visual_ready)
                }
                if (!expanded && height > maxHeightDp && expand != null) QuietButton(
                    stringResource(R.string.visual_large), expand, Modifier.fillMaxWidth(), icon = PiIcons.Expand, color = Pi.c.blue,
                )
            }
        }
    }
}

private fun page(body: String, dark: Boolean, head: String = "", js: Boolean = false): String = """
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:0;background:transparent;color:${if (dark) "#d9d9d9" else "#09090b"};font-family:system-ui,sans-serif;font-size:14px;overflow-x:auto}</style>
$head</head><body>$body
${if (js) "<script>function r(){PiHost.height(Math.ceil(document.body.getBoundingClientRect().height*devicePixelRatio))}window.addEventListener('load',r);new ResizeObserver(r).observe(document.body)</script>" else ""}
</body></html>
""".trimIndent()

@Composable
private fun PreviewLoading(label: Int) {
    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Spinner(Pi.c.fg2, 16.dp)
        Text(stringResource(label), style = Pi.t.secondary, color = Pi.c.fg2)
    }
}

@Composable
private fun VisualBlock(
    code: String, language: String, caption: String, static: Boolean,
    preview: @Composable (expanded: Boolean, open: () -> Unit) -> Unit,
) {
    var view by rememberSaveable { mutableStateOf("preview") }
    var full by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    val open = { full = true }
    val copy = { context.copyText(code); Unit }
    BlockCard {
        Column(Modifier.fillMaxWidth()) {
            BoxWithConstraints(Modifier.fillMaxWidth().padding(start = 8.dp, end = 2.dp, top = 4.dp, bottom = 4.dp)) {
                val room = maxWidth >= 365.dp && LocalDensity.current.fontScale < 1.3f
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (room) Text(caption, Modifier.padding(start = 6.dp, end = 12.dp), style = Pi.t.meta, color = Pi.c.fg2)
                    Segmented(listOf("preview" to stringResource(R.string.html_preview), "source" to stringResource(R.string.html_source)),
                        view, { view = it }, Modifier.weight(1f), fill = true)
                    IconAction(PiIcons.Copy, stringResource(R.string.copy), copy, size = 16.dp)
                    IconAction(PiIcons.Expand, stringResource(R.string.fullscreen), open, size = 17.dp)
                }
            }
            Hairline()
            if (view == "preview") {
                var measured by remember { mutableIntStateOf(0) }
                if (!full) Box(Modifier.fillMaxWidth().onSizeChanged { measured = it.height }) {
                    preview(false, open)
                } else Spacer(Modifier.height(with(LocalDensity.current) { measured.toDp() }))
                if (static) {
                    Hairline()
                    Row(Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        PiIcon(PiIcons.Lock, Pi.c.fg2, 13.dp)
                        Text(stringResource(R.string.html_sandbox), style = Pi.t.small, color = Pi.c.fg2)
                    }
                }
            } else SourceExcerpt(language, code, open)
        }
    }
    if (!full) return
    if (view != "preview") CodePreview(language, code) { full = false }
    else ReaderDialog({ full = false }) {
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
                IconAction(PiIcons.X, stringResource(R.string.close), { full = false })
                Text(caption, Modifier.weight(1f), style = Pi.t.bodyMedium, color = Pi.c.fg, maxLines = 1)
                IconAction(PiIcons.Copy, stringResource(R.string.copy), copy)
                QuietButton(stringResource(R.string.html_source), { view = "source" }, color = Pi.c.blue)
            }
            Hairline()
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { preview(true, open) }
        }
    }
}

@Composable
fun HtmlCard(code: String, language: String = "html") {
    val html = remember(code, language) {
        val head = if (language == "svg") "<style>body>svg{display:block;max-width:100%;height:auto}</style>" else ""
        page(code, dark = false, head)
    }
    VisualBlock(code, language, language.uppercase(), static = true) { expanded, open ->
        Box(Modifier.fillMaxWidth().background(Color.White).padding(if (expanded) 0.dp else 10.dp)) {
            SandboxWebView(html, js = false, baseUrl = null, allowFiles = false, expanded = expanded, expand = open)
        }
    }
}

@Composable
fun MathBlock(tex: String) {
    val density = androidx.compose.ui.platform.LocalDensity.current
    val fontPx = with(density) { (Pi.t.body.fontSize * 1.12f).toPx() }
    val laid = remember(tex, fontPx) { NativeMath.layout(tex, fontPx, display = true) }
    if (laid != null) {
        // Native first: no WebView per formula; wide formulas scroll sideways like on the desktop.
        val color = Pi.c.fg
        Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 6.dp), contentAlignment = Alignment.Center) {
            androidx.compose.foundation.Canvas(
                Modifier.width(with(density) { laid.width.toDp() }).height(with(density) { (laid.ascent + laid.descent).toDp() }),
            ) { with(NativeMath) { drawMath(laid, color, baselineY = laid.ascent) } }
        }
        return
    }
    KatexBlock(tex)
}

/** KaTeX in a sandboxed WebView: the fallback for TeX AndroidMath does not cover. */
@Composable
private fun KatexBlock(tex: String) {
    val dark = Pi.c.dark
    val head = """<link rel="stylesheet" href="katex/katex.min.css"><script src="katex/katex.min.js"></script><style>.katex{font-size:1.15em}</style>"""
    val input = JsonPrimitive(tex).toString().replace("<", "\\u003c")
    val body = """<div id="m"></div><script>katex.render($input,document.getElementById('m'),{displayMode:true,throwOnError:false});</script>"""
    Box(Modifier.fillMaxWidth().heightIn(min = 40.dp)) {
        SandboxWebView(page(body, dark, head, js = true), js = true, baseUrl = "file:///android_asset/", allowFiles = true, maxHeightDp = 260)
    }
}

internal fun mermaidBody(code: String, script: String, dark: Boolean): String {
    val escaped = code.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return """
<pre class="mermaid" style="margin:0;text-align:center">$escaped</pre>
<script src="$script"></script>
<script>
(async function(){
    try {
        mermaid.initialize({startOnLoad:false,theme:'${if (dark) "dark" else "neutral"}',securityLevel:'strict'});
        await mermaid.run();
        const graph = document.querySelector('.mermaid svg');
        if (!graph) throw new Error();
        await document.fonts.ready;
        requestAnimationFrame(function(){
            PiHost.height(Math.ceil(document.body.getBoundingClientRect().height * devicePixelRatio))
        });
    } catch(e) { PiHost.height(-1) }
})();
</script>
""".trimIndent()
}

@Composable
fun MermaidBlock(code: String, source: MermaidSource?) {
    val dark = Pi.c.dark
    var attempt by remember(code) { mutableIntStateOf(0) }
    var script by remember(source, attempt) { mutableStateOf<java.io.File?>(null) }
    var failed by remember(code, source, attempt) { mutableStateOf(false) }
    LaunchedEffect(source, attempt) {
        script = source?.script()
        if (script == null) failed = true
    }
    VisualBlock(code, "mermaid", stringResource(R.string.visual_mermaid), static = false) { expanded, open ->
        val file = script
        when {
            failed -> Column(Modifier.fillMaxWidth().padding(14.dp)) {
                Text(stringResource(R.string.visual_unavailable), color = Pi.c.fg2, style = Pi.t.secondary)
                QuietButton(stringResource(R.string.visual_retry), { attempt++ }, color = Pi.c.blue, icon = PiIcons.Refresh)
            }
            file == null -> PreviewLoading(R.string.mermaid_loading)
            else -> {
                val html = remember(code, file, dark, expanded) {
                    val src = android.net.Uri.fromFile(file).toString()
                    val head = if (expanded) "<style>.mermaid svg{max-width:none!important;width:auto!important}</style>" else ""
                    page(mermaidBody(code, src, dark), dark, head)
                }
                Box(Modifier.fillMaxWidth().padding(12.dp)) {
                    SandboxWebView(html, js = true, baseUrl = "file:///", allowFiles = true,
                        expanded = expanded, expand = open, onFailure = { failed = true })
                }
            }
        }
    }
}
