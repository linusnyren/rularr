package io.rularr.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.PlayCircleOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.rularr.app.data.ApiError
import io.rularr.app.data.Discovery
import io.rularr.app.data.Me
import io.rularr.app.data.PairStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Composable
fun Brand() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.PlayCircleOutline, null, Modifier.size(40.dp), tint = Theme.accent)
        Spacer(Modifier.size(10.dp))
        Text("Rularr", fontSize = 32.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun Form(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) { content() }
    }
}

/** First start: find the server (on the network or typed), then sign in */
@Composable
fun SetupScreen() {
    val app = LocalApp.current
    if (app.api != null) { SignInScreen(); return }
    val ctx = LocalContext.current
    var servers by remember { mutableStateOf(listOf<Pair<String, String>>()) }
    var address by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    DisposableEffect(Unit) {
        val d = Discovery(ctx) { servers = it }
        d.start()
        onDispose { d.stop() }
    }
    fun connect() {
        var s = address.trim()
        if (s.isEmpty()) return
        if (!s.contains("://")) s = "http://$s"
        val u = runCatching { java.net.URI(s) }.getOrNull()
        if (u?.host == null) { error = L("That doesn't look like an address"); return }
        if (u.port == -1 && u.scheme == "http") s = "${u.scheme}://${u.host}:8585${u.rawPath ?: ""}"
        app.use(s.trimEnd('/'))
    }
    Form {
        Brand()
        Text(L("Choose your Rularr server"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        if (servers.isEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp); Spacer(Modifier.size(10.dp))
            Text(L("Looking for Rularr on your network…"), color = Color.Gray)
        }
        servers.forEach { (name, url) -> RButton("$name · $url", Icons.Filled.Dns, tag = "server-$name") { app.use(url) } }
        OutlinedTextField(address, { address = it }, Modifier.fillMaxWidth().testTag("server-address"), label = { Text(L("Or type the address, e.g. 192.168.1.2:8585")) },
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { connect() }))
        RButton(L("Connect"), primary = true, tag = "server-connect") { connect() }
        if (error.isNotEmpty()) Text(error, color = Color.Red)
    }
}

/** Password on phones; on the TV a code to approve on the phone (Jellyfin Quick Connect through Rularr) */
@Composable
fun SignInScreen() {
    val app = LocalApp.current
    val scope = rememberCoroutineScope()
    var usePassword by remember { mutableStateOf(!app.isTv) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }

    if (!usePassword) LaunchedEffect(Unit) {
        val api = app.api ?: return@LaunchedEffect
        while (true) {
            val p = try { api.send<PairStart>("/api/tv/pair", buildJsonObject { put("deviceId", app.deviceId); put("deviceName", app.deviceName) }) }
                catch (e: Exception) { status = L("Couldn't reach the server: %s", e.message ?: ""); delay(5000); continue }
            code = p.code; status = ""
            while (true) {
                delay(2000)
                try { app.signedIn(api.get<Me>("/api/tv/pair/${p.pairId}")); return@LaunchedEffect }
                catch (e: ApiError) { if (e.status == 404) break }   // expired – a new code
                catch (_: Exception) {}
            }
        }
    }
    fun signIn() = scope.launch {
        status = ""
        try { app.signIn(username, password) } catch (e: Exception) { status = e.message ?: e.toString() }
    }
    Form {
        Brand()
        Text(app.api?.baseUrl ?: "", color = Color.Gray)
        if (usePassword) {
            OutlinedTextField(username, { username = it }, Modifier.fillMaxWidth().testTag("sign-in-username"), label = { Text(L("Username")) }, singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next))
            OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth().testTag("sign-in-password"), label = { Text(L("Password")) }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { signIn() }))
            RButton(L("Sign in"), primary = true, tag = "sign-in-button") { signIn() }
        } else {
            Text(L("Sign in with your phone"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text(L("Open Rularr on your phone or computer, choose “Sign in on TV” in the menu and enter this code:"), color = Color.Gray)
            Text(code.ifEmpty { "······" }, Modifier.testTag("pair-code"), fontSize = 56.sp, fontWeight = FontWeight.Black, fontFamily = FontFamily.Monospace,
                letterSpacing = 8.sp, color = Theme.accent)
        }
        if (status.isNotEmpty()) Text(status, color = Color.Gray)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RButton(if (usePassword) L("Use a code instead") else L("Use password instead"), tag = if (usePassword) "use-code" else "use-password") { usePassword = !usePassword }
            RButton(L("Other server")) { app.forgetServer() }
        }
    }
}

@Composable
fun Unreachable() {
    val app = LocalApp.current
    Form {
        Brand()
        Text(L("Can't reach Rularr"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text(app.api?.baseUrl ?: "", color = Color.Gray)
        Text(app.unreachable ?: "", color = Color.Gray)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RButton(L("Try again"), primary = true) { app.retry() }
            RButton(L("Other server")) { app.forgetServer() }
        }
    }
}
