package dev.pi.remote.app.ui.canvas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.TopBar
import dev.pi.remote.canvas.CanvasQuote

internal enum class QuoteStatus { CHECKING, OFFLINE, REMOVED, FAILED }

@Composable
internal fun CanvasQuoteStatus(
    quote: CanvasQuote, status: QuoteStatus, onRetry: () -> Unit, onAvailable: () -> Unit, onBack: () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        TopBar(stringResource(R.string.quote_label, quote.version), onBack = onBack)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            Column(Modifier.widthIn(max = 400.dp).verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                if (status == QuoteStatus.CHECKING) {
                    Spinner(size = 22.dp)
                    Text(stringResource(R.string.quote_loading), style = Pi.t.body, color = Pi.c.fg2)
                } else {
                    PiIcon(PiIcons.Board, Pi.c.fg2, 34.dp)
                    val removed = status == QuoteStatus.REMOVED
                    Text(stringResource(when (status) {
                        QuoteStatus.REMOVED -> R.string.quote_missing
                        QuoteStatus.OFFLINE -> R.string.quote_offline
                        else -> R.string.quote_opening_failed
                    }), color = Pi.c.fg, style = Pi.t.title, textAlign = TextAlign.Center)
                    Text(stringResource(if (removed) R.string.quote_missing_body else R.string.quote_retry),
                        color = Pi.c.fg2, style = Pi.t.body, textAlign = TextAlign.Center)
                    if (!removed) PrimaryButton(stringResource(R.string.conn_retry), onRetry)
                    QuietButton(stringResource(R.string.quote_open_available), onAvailable, color = Pi.c.blue)
                }
            }
        }
    }
}
