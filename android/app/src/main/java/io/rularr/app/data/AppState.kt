package io.rularr.app.data

import android.content.Context
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

/** Which server, who is signed in, friends' libraries – the app's state (like the Apple TV app's AppModel) */
class AppState(private val context: Context, val isTv: Boolean) {
    private val prefs = context.getSharedPreferences("rularr", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    var api by mutableStateOf<Api?>(null); private set
    var me by mutableStateOf<Me?>(null); private set
    var peers by mutableStateOf<List<Peer>>(emptyList()); private set
    var checking by mutableStateOf(true); private set
    /** the server couldn't be reached at start (not the same as being signed out) */
    var unreachable by mutableStateOf<String?>(null); private set

    val seerr get() = me?.features?.seerr == true
    val deviceName: String get() = (if (isTv) "Android TV" else "Android") + " · " + (Build.MODEL ?: "")
    val deviceId: String
        get() = prefs.getString("deviceId", null) ?: ("rularr-android-" + UUID.randomUUID().toString().replace("-", "").take(16))
            .also { prefs.edit().putString("deviceId", it).apply() }

    init {
        val server = prefs.getString("server", null)
        if (server != null) { api = Api(context, server); scope.launch { restore() } } else checking = false
    }

    fun use(server: String) {
        api = Api(context, server)
        prefs.edit().putString("server", server).apply()
    }

    /** UI tests: start against a given server, signed out */
    fun startFresh(server: String) {
        Api(context, server).clearSession()
        me = null
        use(server)
        checking = false
    }

    suspend fun restore() {
        val a = api ?: return
        unreachable = null
        try { signedIn(a.get<Me>("/api/me")) }
        catch (e: ApiError) { if (e.status != 401 && e.status != 403) unreachable = e.message }
        catch (e: Exception) { unreachable = e.message ?: e.toString() }
        finally { checking = false }
    }

    fun retry() { checking = true; scope.launch { restore() } }

    fun signedIn(m: Me) {
        me = m
        unreachable = null
        scope.launch { loadPeers() }
    }

    suspend fun loadPeers() {
        val a = api
        peers = if (a != null && me?.features?.sharing == true) runCatching { a.get<List<Peer>>("/api/fed/peers") }.getOrDefault(emptyList()) else emptyList()
    }

    suspend fun signIn(username: String, password: String) {
        val a = api ?: return
        signedIn(a.send("/api/login", buildJsonObject {
            put("username", username); put("password", password)
            put("client", if (isTv) "Rularr Android TV" else "Rularr Android"); put("device", deviceName)
        }))
    }

    fun signOut() {
        val a = api ?: return
        scope.launch { a.fire("/api/logout") ; a.clearSession() }
        me = null
    }

    fun forgetServer() {
        signOut()
        prefs.edit().remove("server").apply()
        unreachable = null
        api = null
    }
}
