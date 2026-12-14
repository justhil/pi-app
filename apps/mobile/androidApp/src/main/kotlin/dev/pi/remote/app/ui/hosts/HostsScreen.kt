package dev.pi.remote.app.ui.hosts

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.Dot
import dev.pi.remote.app.ui.IncomingShare
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import kotlinx.coroutines.CancellationException
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import androidx.activity.compose.rememberLauncherForActivityResult
import dev.pi.remote.R
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.SavedHost
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.formatAgo
import dev.pi.remote.net.HostConnection
import dev.pi.remote.protocol.Pairing
import kotlinx.coroutines.launch

@Composable
private fun pairErrorText(code: String): String = when (code) {
    "pair_expired" -> stringResource(R.string.pair_err_pair_expired)
    "pair_used" -> stringResource(R.string.pair_err_pair_used)
    "revoked" -> stringResource(R.string.pair_err_revoked)
    "unpaired" -> stringResource(R.string.pair_err_unpaired)
    "camera" -> stringResource(R.string.hosts_scan_permission)
    "invalid" -> stringResource(R.string.pair_err_invalid)
    else -> stringResource(R.string.pair_err_unreachable)
}

/** The offer stays in memory only, and survives an orientation change while the handshake completes. */
internal class PairingState : ViewModel() {
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
    var connected by mutableStateOf(false)

    fun submit(repo: RemoteRepository, text: String) {
        if (busy) return
        val offer = runCatching { Pairing.decodeLink(text.trim()) }.getOrNull()
        if (offer == null) {
            error = "invalid"
            return
        }
        busy = true
        error = null
        viewModelScope.launch {
            try {
                val result = repo.pair(offer)
                if (result.isSuccess) connected = true else error = result.exceptionOrNull()?.message ?: "unreachable"
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                error = "invalid"
            } finally {
                busy = false
            }
        }
    }
}

@Composable
fun HostsScreen(
    repo: RemoteRepository, incomingLink: String?, onLinkConsumed: () -> Unit, onOpenHost: () -> Unit,
    onBack: (() -> Unit)? = null,
) {
    val hosts by repo.hosts.collectAsState()
    val active by repo.active.collectAsState()
    val connection by repo.connection.collectAsState()
    val pairing = viewModel<PairingState>()
    var pasteOpen by remember { mutableStateOf(false) }
    var help by rememberSaveable { mutableStateOf(false) }
    var manageId by rememberSaveable { mutableStateOf<String?>(null) }
    var removeId by rememberSaveable { mutableStateOf<String?>(null) }
    val scanPrompt = stringResource(R.string.hosts_scan_prompt)
    val context = LocalContext.current
    val submit = { text: String -> pairing.submit(repo, text) }
    val scanner = rememberLauncherForActivityResult(ScanContract()) { result -> result.contents?.let(submit) }
    fun scan() {
        runCatching {
            scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt(scanPrompt)
                .setBeepEnabled(false).setOrientationLocked(true))
        }.onFailure { pairing.error = "camera" }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scan() else pairing.error = "camera"
    }
    LaunchedEffect(incomingLink) {
        if (incomingLink != null) {
            pasteOpen = false
            help = false
            manageId = null
            removeId = null
            submit(incomingLink)
            onLinkConsumed()
        }
    }
    LaunchedEffect(pairing.connected) {
        if (pairing.connected) {
            pairing.connected = false
            onOpenHost()
        }
    }
    val error = pairing.error?.let { pairErrorText(it) }
    HostsContent(
        incoming = { IncomingShare(repo) },
        hosts = hosts, activeId = active?.hostId, connected = connection is HostConnection.State.Ready,
        pairing = pairing.busy, error = if (pasteOpen) null else error,
        onBack = onBack.takeIf { active != null }, onHelp = { help = true },
        onSelect = { id ->
            if (id == active?.hostId) repo.retry() else repo.select(id)
            onOpenHost()
        },
        onManage = { manageId = it },
        onScan = {
            pairing.error = null
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) scan()
            else permission.launch(Manifest.permission.CAMERA)
        },
        onPaste = { pairing.error = null; pasteOpen = true },
    )
    if (pasteOpen) PasteField(pairing.busy, error, onSubmit = submit, onDismiss = {
        pasteOpen = false
        pairing.error = null
    })
    if (help) PiSheet(onDismiss = { help = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(stringResource(R.string.hosts_help), style = Pi.t.title, color = Pi.c.fg)
            Text(stringResource(R.string.hosts_desc), style = Pi.t.body, color = Pi.c.fg2)
            Text(stringResource(R.string.hosts_retry_hint), style = Pi.t.body, color = Pi.c.fg2)
            PrimaryButton(stringResource(R.string.close), { help = false }, Modifier.fillMaxWidth())
        }
    }
    hosts.firstOrNull { it.hostId == manageId }?.let { host ->
        PiSheet({ manageId = null }) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(host.hostName, style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
                    IconAction(PiIcons.X, stringResource(R.string.close), { manageId = null })
                }
                Text(stringResource(R.string.hosts_addresses_header), style = Pi.t.bodyMedium, color = Pi.c.fg)
                AddressEditor(host, onChange = { repo.setManualEndpoints(host.hostId, it) })
                Hairline()
                QuietButton(stringResource(R.string.hosts_forget), {
                    manageId = null
                    removeId = host.hostId
                }, icon = PiIcons.Trash, color = Pi.c.bad)
            }
        }
    }
    hosts.firstOrNull { it.hostId == removeId }?.let { host ->
        val pending = if (host.hostId == active?.hostId) {
            val drafts by repo.drafts.collectAsState()
            val files by repo.attachments.files.collectAsState()
            val queue by repo.outbox.collectAsState()
            val boards by repo.canvasOutbox.collectAsState()
            val sending by repo.pendingSends.collectAsState()
            (drafts.filterValues { it.isNotBlank() }.keys + files.filterValues { it.isNotEmpty() }.keys +
                queue.map { it.sessionKey } + boards.map { it.sessionKey } + sending.keys).size
        } else androidx.compose.runtime.produceState<Int?>(null, host.hostId) {
            value = repo.pendingSessionCount(host.hostId)
        }.value
        val warning = stringResource(R.string.hosts_forget_hint)
        ConfirmActionSheet(
            stringResource(R.string.hosts_forget_title, host.hostName),
            when {
                pending == null -> stringResource(R.string.hosts_checking_work)
                pending > 0 -> stringResource(R.string.hosts_pending, pending) + "\n\n" + warning
                else -> warning
            },
            stringResource(R.string.hosts_forget),
            onConfirm = { removeId = null; repo.forget(host.hostId) },
            enabled = pending != null,
            onDismiss = { removeId = null },
        )
    }
}

@Composable
internal fun HostsContent(
    hosts: List<SavedHost>, activeId: String?, connected: Boolean, pairing: Boolean, error: String?,
    onBack: (() -> Unit)?, onHelp: () -> Unit, onSelect: (String) -> Unit, onManage: (String) -> Unit,
    onScan: () -> Unit, onPaste: () -> Unit,
    incoming: @Composable () -> Unit = {},
) {
    val first = hosts.isEmpty()
    Column(Modifier.fillMaxSize().background(Pi.c.bg)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = if (onBack != null) 4.dp else 22.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            if (onBack != null) IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), onBack)
            else PiMark()
            Text(stringResource(if (first) R.string.app_name else R.string.hosts_saved),
                style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
            IconAction(PiIcons.Question, stringResource(R.string.hosts_help), onHelp)
        }
        incoming()
        if (!first) Hairline()
        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.TopCenter) {
            val wide = maxWidth >= 680.dp
            val height = maxHeight
            val compact = height < 580.dp || androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.2f
            val inset = if (wide) 32.dp else 24.dp
            val scroll = rememberScrollState()
            Column(
                Modifier.widthIn(max = if (wide && first) 960.dp else 620.dp).fillMaxWidth().verticalScroll(scroll)
                    .heightIn(min = height).padding(horizontal = inset, vertical = 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (!first) {
                    Text(stringResource(R.string.hosts_saved_hint), style = Pi.t.secondary, color = Pi.c.fg2,
                        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp))
                    for (host in hosts) {
                        val current = host.hostId == activeId
                        HostRow(host, current, current && connected, enabled = !pairing,
                            onClick = { onSelect(host.hostId) }, onManage = { onManage(host.hostId) })
                        Hairline()
                    }
                    Spacer(Modifier.height(24.dp))
                }
                if (wide && first) {
                    Row(Modifier.fillMaxWidth().weight(1f).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(32.dp)) {
                        PairingArt(Modifier.weight(.94f))
                        Column(Modifier.weight(1.06f)) {
                            ConnectActions(first, pairing, error, onScan, onPaste)
                        }
                    }
                } else {
                    if (first) {
                        Spacer(Modifier.weight(.52f))
                        if (height >= 400.dp) {
                            PairingArt(Modifier.widthIn(max = when {
                                compact -> 166.dp
                                height > 620.dp -> 340.dp
                                else -> 236.dp
                            }).fillMaxWidth())
                            Spacer(Modifier.height(if (compact) 12.dp else 22.dp))
                        }
                    }
                    ConnectActions(first, pairing, error, onScan, onPaste)
                }
                Spacer(Modifier.height(16.dp))
                if (first && !wide) Spacer(Modifier.weight(1f))
                Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PiIcon(PiIcons.Lock, Pi.c.fg3, 14.dp)
                    Text(stringResource(R.string.hosts_setup_trust), style = Pi.t.meta, color = Pi.c.fg3)
                }
            }
        }
    }
}

@Composable
private fun ConnectActions(first: Boolean, pairing: Boolean, error: String?, onScan: () -> Unit, onPaste: () -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(if (first) R.string.hosts_setup_heading else R.string.hosts_new),
            style = if (first) Pi.t.heading else Pi.t.title, color = Pi.c.fg)
        Text(stringResource(R.string.hosts_setup_body), style = Pi.t.body, color = Pi.c.fg2)
        Text(stringResource(R.string.hosts_setup_network), style = Pi.t.secondary, color = Pi.c.fg3)
        Spacer(Modifier.height(6.dp))
        if (error != null) Text(error, style = Pi.t.secondary, color = Pi.c.bad)
        if (pairing) {
            Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally)) {
                Spinner()
                Text(stringResource(R.string.hosts_linking), style = Pi.t.body, color = Pi.c.fg)
            }
        } else {
            PrimaryButton(stringResource(R.string.hosts_scan), onScan, Modifier.fillMaxWidth().heightIn(min = 52.dp), icon = PiIcons.Scan)
        }
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Pi.c.surface)
                .clickable(enabled = !pairing, role = Role.Button, onClick = onPaste).heightIn(min = 50.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp, Alignment.CenterHorizontally),
        ) {
            PiIcon(PiIcons.Copy, Pi.c.fg2, 17.dp)
            Text(stringResource(R.string.hosts_paste), style = Pi.t.bodyMedium, color = Pi.c.fg)
        }
    }
}

@Composable
private fun PasteField(busy: Boolean, error: String?, onSubmit: (String) -> Unit, onDismiss: () -> Unit) {
    // No automatic clipboard reads and no pairing link in saved instance state.
    var text by remember { mutableStateOf("") }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(stringResource(R.string.hosts_paste), style = Pi.t.title, color = Pi.c.fg)
            Text(stringResource(R.string.hosts_paste_note), style = Pi.t.secondary, color = Pi.c.fg2)
            val hint = stringResource(R.string.hosts_paste_hint)
            val label = stringResource(R.string.hosts_paste)
            fun confirm() {
                if (text.isBlank() || busy) return
                onSubmit(text)
                text = ""
            }
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Pi.c.surface).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                BasicTextField(
                    text, { text = it }, singleLine = true, enabled = !busy,
                    textStyle = Pi.t.body.copy(color = Pi.c.fg), cursorBrush = SolidColor(Pi.c.blue),
                    modifier = Modifier.weight(1f).semantics { contentDescription = label }.padding(vertical = 15.dp),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { confirm() }),
                    decorationBox = { input ->
                        Box {
                            if (text.isEmpty()) Text(hint, style = Pi.t.mono, color = Pi.c.fg3)
                            input()
                        }
                    },
                )
                if (text.isNotEmpty()) IconAction(PiIcons.X, stringResource(R.string.hosts_clear), { text = "" })
            }
            if (error != null) Text(error, style = Pi.t.secondary, color = Pi.c.bad)
            PrimaryButton(stringResource(if (busy) R.string.hosts_pairing else R.string.hosts_paste_confirm),
                ::confirm, Modifier.fillMaxWidth(), enabled = !busy && text.isNotBlank())
        }
    }
}

@Composable
private fun HostRow(host: SavedHost, active: Boolean, online: Boolean, enabled: Boolean, onClick: () -> Unit, onManage: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 78.dp).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(42.dp).background(if (active) Pi.c.blue.copy(alpha = .1f) else Pi.c.surface,
            RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
            PiIcon(PiIcons.Monitor, if (active) Pi.c.blue else Pi.c.fg2, 21.dp)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(host.hostName, style = Pi.t.bodyMedium, color = Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Dot(if (online) Pi.c.ok else Pi.c.fg3)
                val state = when {
                    online -> stringResource(R.string.hosts_connected)
                    active -> stringResource(R.string.hosts_current)
                    host.lastConnectedAt > 0 -> stringResource(R.string.hosts_last_online, formatAgo(host.lastConnectedAt))
                    else -> stringResource(R.string.hosts_paired)
                }
                Text(state, style = Pi.t.meta, color = if (online) Pi.c.ok else Pi.c.fg2)
            }
        }
        IconAction(PiIcons.Sliders, stringResource(R.string.hosts_edit, host.hostName), onManage, enabled = enabled)
    }
}

/**
 * `host:port` typed by the user → `ws://host:port`, or null when it is not a private / overlay address.
 * With [allowPublic] (the user's explicit opt-in, for frp or port forwarding) any IP or DNS name is accepted.
 */
internal fun manualEndpoint(text: String, allowPublic: Boolean = false): String? {
    val t = text.trim().removePrefix("ws://").removeSuffix("/")
    if (t.isEmpty()) return null
    val ep = "ws://$t"
    return ep.takeIf { Pairing.isAllowedEndpoint(it) || (allowPublic && Pairing.isPublicEndpoint(it)) }
}

/** The host's known addresses, plus the user's own (overlay VPN) ones, which can be added and removed. */
@Composable
private fun AddressEditor(h: SavedHost, onChange: (List<String>) -> Unit) {
    var text by remember { mutableStateOf("") }
    var invalid by remember { mutableStateOf(false) }
    var duplicate by remember { mutableStateOf(false) }
    var allowPublic by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(10.dp)
    Column(Modifier.fillMaxWidth().padding(bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.hosts_addresses_desc), style = Pi.t.meta.copy(color = Pi.c.fg3))
        for (ep in h.endpoints.filter { it !in h.manualEndpoints }) AddressLine(ep, stringResource(R.string.hosts_address_auto), null)
        for (ep in h.manualEndpoints) {
            val label = if (Pairing.isAllowedEndpoint(ep)) R.string.hosts_address_mine else R.string.hosts_address_public
            AddressLine(ep, stringResource(label)) { onChange(h.manualEndpoints - ep) }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(shape).background(Pi.c.surface).padding(horizontal = 12.dp, vertical = 10.dp)) {
                if (text.isEmpty()) Text(stringResource(R.string.hosts_address_hint), style = Pi.t.secondary.copy(color = Pi.c.fg3, fontFamily = FontFamily.Monospace))
                BasicTextField(text, { text = it; invalid = false; duplicate = false }, singleLine = true, textStyle = Pi.t.secondary.copy(color = Pi.c.fg, fontFamily = FontFamily.Monospace), cursorBrush = SolidColor(Pi.c.fg), modifier = Modifier.fillMaxWidth())
            }
            QuietButton(stringResource(R.string.hosts_address_add), enabled = text.isNotBlank(), color = Pi.c.fg, onClick = {
                val ep = manualEndpoint(text, allowPublic)
                if (ep == null) invalid = true else if (ep in h.allEndpoints) duplicate = true else {
                    onChange(h.manualEndpoints + ep)
                    text = ""
                }
            })
        }
        Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.hosts_address_allow_public), style = Pi.t.secondary.copy(color = Pi.c.fg2), modifier = Modifier.weight(1f))
            QuietSwitch(allowPublic, { allowPublic = it; invalid = false }, stringResource(R.string.hosts_address_allow_public))
        }
        if (allowPublic) Text(stringResource(R.string.hosts_address_public_note), style = Pi.t.meta.copy(color = Pi.c.fg3))
        if (duplicate) Text(stringResource(R.string.hosts_duplicate), style = Pi.t.meta, color = Pi.c.fg2)
        if (invalid) Text(stringResource(if (allowPublic) R.string.hosts_address_invalid_public else R.string.hosts_address_invalid), style = Pi.t.meta.copy(color = Pi.c.bad))
    }
}

@Composable
private fun AddressLine(ep: String, label: String, onRemove: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(ep.removePrefix("ws://"), style = Pi.t.secondary.copy(color = Pi.c.fg2, fontFamily = FontFamily.Monospace), modifier = Modifier.weight(1f))
        Text(label, style = Pi.t.meta.copy(color = Pi.c.fg3))
        if (onRemove != null) IconAction(PiIcons.X, stringResource(R.string.hosts_forget), onRemove, size = 16.dp)
    }
}
