package dev.pi.remote.app.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** Shared by conversation, canvas, rich content, and native Android controls. */
@Immutable
data class Tokens(
    val bg: Color,
    val surface: Color,
    val code: Color,
    val card: Color,
    val fg: Color,
    val fg2: Color,
    val fg3: Color,
    val line: Color,
    val blue: Color,
    val ok: Color,
    val bad: Color,
    val warn: Color,
    val s1: Color,
    val s2: Color,
    val addBg: Color,
    val delBg: Color,
    val scrim: Color,
    val kw: Color,
    val str: Color,
    val fn: Color,
    val com: Color,
    val dark: Boolean,
)

val LightTokens = Tokens(
    bg = Color(0xFFFFFFFF), surface = Color(0xFFF1F4F8), code = Color(0xFFF5F7FA), card = Color(0xFFFAFBFD),
    fg = Color(0xFF151922), fg2 = Color(0xFF465162), fg3 = Color(0xFF626D7C), line = Color(0xFFE1E6ED),
    blue = Color(0xFF1556D1), ok = Color(0xFF107344), bad = Color(0xFFBD322F), warn = Color(0xFF955005),
    s1 = Color(0xFF326CE7), s2 = Color(0xFFD96713), addBg = Color(0x16118550), delBg = Color(0x14D53136), scrim = Color(0x55101D31),
    kw = Color(0xFF7345AC), str = Color(0xFF09695E), fn = Color(0xFF1D4FD8), com = Color(0xFF636F7F), dark = false,
)

val DarkTokens = Tokens(
    bg = Color(0xFF13161C), surface = Color(0xFF222831), code = Color(0xFF1B2029), card = Color(0xFF191E26),
    fg = Color(0xFFEDF1F6), fg2 = Color(0xFFC0C9D6), fg3 = Color(0xFFA2ADBD), line = Color(0xFF333B48),
    blue = Color(0xFF89B6FF), ok = Color(0xFF60D69A), bad = Color(0xFFFF8A86), warn = Color(0xFFF7BB68),
    s1 = Color(0xFF76A9FF), s2 = Color(0xFFFFA24D), addBg = Color(0x213FB950), delBg = Color(0x1FF85149), scrim = Color(0x9902050C),
    kw = Color(0xFFCFB0FF), str = Color(0xFF70D8C0), fn = Color(0xFF8ABDFF), com = Color(0xFFA2ADBD), dark = true,
)

@Immutable
data class TypeScale(
    val body: TextStyle,
    val bodyMedium: TextStyle,
    val secondary: TextStyle,
    val meta: TextStyle,
    val small: TextStyle,
    val title: TextStyle,
    val heading: TextStyle,
    val mono: TextStyle,
    val monoSmall: TextStyle,
)

private val typeScale = TypeScale(
    body = TextStyle(fontSize = 15.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, fontWeight = FontWeight.Medium),
    secondary = TextStyle(fontSize = 13.sp, lineHeight = 18.sp),
    meta = TextStyle(fontSize = 12.sp, lineHeight = 16.sp),
    small = TextStyle(fontSize = 12.sp, lineHeight = 16.sp),
    title = TextStyle(fontSize = 17.sp, lineHeight = 23.sp, fontWeight = FontWeight.Medium),
    heading = TextStyle(fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.SemiBold),
    mono = TextStyle(fontSize = 13.sp, lineHeight = 20.sp, fontFamily = FontFamily.Monospace),
    monoSmall = TextStyle(fontSize = 12.sp, lineHeight = 18.sp, fontFamily = FontFamily.Monospace),
)

val LocalTokens = staticCompositionLocalOf { LightTokens }
val LocalType = staticCompositionLocalOf { typeScale }

object Pi {
    val c: Tokens @Composable get() = LocalTokens.current
    val t: TypeScale @Composable get() = LocalType.current
}

@Composable
fun PiTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val tokens = if (dark) DarkTokens else LightTokens
    val scheme = remember(tokens) {
        (if (dark) darkColorScheme() else lightColorScheme()).copy(
            primary = tokens.blue, onPrimary = tokens.bg, primaryContainer = tokens.surface, onPrimaryContainer = tokens.blue,
            secondary = tokens.fg2, onSecondary = tokens.bg, secondaryContainer = tokens.surface, onSecondaryContainer = tokens.fg,
            background = tokens.bg, onBackground = tokens.fg, surface = tokens.bg, onSurface = tokens.fg,
            onSurfaceVariant = tokens.fg2, surfaceVariant = tokens.surface, surfaceTint = tokens.bg,
            surfaceContainerLowest = tokens.bg, surfaceContainerLow = tokens.card, surfaceContainer = tokens.surface,
            surfaceContainerHigh = tokens.surface, surfaceContainerHighest = tokens.surface,
            outline = tokens.fg3, outlineVariant = tokens.line, error = tokens.bad, onError = tokens.bg, scrim = tokens.scrim,
            inverseSurface = tokens.fg, inverseOnSurface = tokens.bg,
        )
    }
    val selection = remember(tokens) { TextSelectionColors(tokens.blue, tokens.blue.copy(alpha = .24f)) }
    MaterialTheme(colorScheme = scheme) {
        CompositionLocalProvider(
            LocalTokens provides tokens, LocalType provides typeScale, LocalTextSelectionColors provides selection, content = content,
        )
    }
}
