package io.rularr.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object Theme {
    val accent = Color(0xFFE5A00D)
    val background = Color(0xFF0C0D10)
    val card = Color(0x14FFFFFF)
}

@Composable
fun RularrTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Theme.accent, onPrimary = Color.Black, background = Theme.background, surface = Theme.background,
            surfaceVariant = Color(0xFF1C1D22), secondary = Theme.accent, secondaryContainer = Color(0xFF3A2C0A),
        ),
        content = content,
    )
}
