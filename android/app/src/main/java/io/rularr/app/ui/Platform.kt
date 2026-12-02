package io.rularr.app.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.rularr.app.data.AppState

// One code base for phones, tablets and Android TV. Sizes in dp already follow the screen's density; a few differ
// on the TV (bigger cards, wider margins) and the remote needs to see where focus is.

val LocalApp = staticCompositionLocalOf<AppState> { error("no app state") }

object Sizes {
    fun poster(tv: Boolean): Dp = if (tv) 140.dp else 110.dp
    fun wide(tv: Boolean): Dp = if (tv) 260.dp else 220.dp
    fun margin(tv: Boolean): Dp = if (tv) 48.dp else 16.dp
}

/** On the TV: what has focus grows a little and gets a white edge (the remote has no pointer) */
fun Modifier.tvFocus(tv: Boolean, shape: RoundedCornerShape = RoundedCornerShape(8.dp), grow: Float = 1.06f): Modifier = composed {
    if (!tv) return@composed this
    var focused by remember { mutableStateOf(false) }
    val s by animateFloatAsState(if (focused) grow else 1f, label = "focus")
    this.onFocusChanged { focused = it.isFocused || it.hasFocus }
        .scale(s)
        .border(if (focused) 3.dp else 0.dp, if (focused) Color.White else Color.Transparent, shape)
}

@Composable fun isTv(): Boolean = LocalApp.current.isTv
