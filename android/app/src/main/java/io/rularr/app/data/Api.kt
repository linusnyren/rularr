package io.rularr.app.data

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.TimeUnit

class ApiError(val status: Int, message: String) : Exception(message)

val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false }

/**
 * Talks to Rularr exactly like the web app does: the session cookie (mh_sid) and the same endpoints. Jellyfin is
 * reached through Rularr – /jf for our own library, /peer/<id>/jf for a friend's. The cookie is kept in the app's
 * settings, so you stay signed in.
 */
class Api(context: Context, val baseUrl: String) {
    private val jar = SessionJar(context)

    val http: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(jar)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            // the phone's languages: Rularr picks Swedish or English texts from Seerr/TMDb by them
            chain.proceed(chain.request().newBuilder().header("Accept-Language", acceptLanguage()).build())
        }
        .build()

    fun url(path: String): String = baseUrl.trimEnd('/') + path

    suspend fun raw(path: String, method: String = "GET", body: JsonElement? = null): String = withContext(Dispatchers.IO) {
        val rb = when {
            body != null -> body.toString().toRequestBody("application/json".toMediaType())
            method == "POST" || method == "PUT" -> "".toRequestBody(null)
            else -> null
        }
        http.newCall(Request.Builder().url(url(path)).method(method, rb).build()).execute().use { r ->
            val text = r.body?.string() ?: ""
            if (r.code >= 400) {
                val msg = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                throw ApiError(r.code, msg ?: "HTTP ${r.code}")
            }
            text
        }
    }

    suspend inline fun <reified T> get(path: String): T = json.decodeFromString(raw(path))
    suspend inline fun <reified T> send(path: String, body: JsonElement, method: String = "POST"): T = json.decodeFromString(raw(path, method, body))
    suspend fun obj(path: String): JsonObject = json.parseToJsonElement(raw(path)).jsonObject
    suspend fun fire(path: String, method: String = "POST", body: JsonElement? = null) { runCatching { raw(path, method, body) } }

    // Jellyfin through Rularr
    suspend fun items(query: Map<String, String>, peer: String?): List<Item> =
        get<ItemList>(jf(peer) + "/Items?" + qs(query)).Items.map { it.copy(peer = peer) }

    suspend fun page(query: Map<String, String>, peer: String?): ItemList =
        get<ItemList>(jf(peer) + "/Items?" + qs(query)).let { l -> l.copy(Items = l.Items.map { it.copy(peer = peer) }) }

    suspend fun item(id: String, userId: String, peer: String?): Item = get<Item>(jf(peer) + "/Items/$id?userId=$userId").copy(peer = peer)

    suspend fun list(path: String, peer: String?): List<Item> = get<ItemList>(jf(peer) + path).Items.map { it.copy(peer = peer) }

    fun image(id: String, type: String = "Primary", width: Int = 400, tag: String? = null, peer: String?): String =
        url(jf(peer) + "/Items/$id/Images/$type?fillWidth=$width&quality=90" + (tag?.let { "&tag=$it" } ?: ""))

    fun poster(i: Item, width: Int = 400): String? {
        i.ImageTags?.get("Primary")?.takeIf { !i.isEpisode }?.let { return image(i.Id, tag = it, width = width, peer = i.peer) }
        if (i.SeriesId != null && i.SeriesPrimaryImageTag != null) return image(i.SeriesId, tag = i.SeriesPrimaryImageTag, width = width, peer = i.peer)
        return i.ImageTags?.get("Primary")?.let { image(i.Id, width = width, tag = it, peer = i.peer) }
    }

    fun backdrop(i: Item, width: Int = 1280): String? {
        i.BackdropImageTags?.firstOrNull()?.let { return image(i.Id, "Backdrop", width, it, i.peer) }
        val p = i.ParentBackdropItemId; val t = i.ParentBackdropImageTags?.firstOrNull()
        return if (p != null && t != null) image(p, "Backdrop", width, t, i.peer) else null
    }

    fun thumb(i: Item): String? =
        if (i.isEpisode && i.ImageTags?.get("Primary") != null) image(i.Id, width = 600, tag = i.ImageTags["Primary"], peer = i.peer)
        else backdrop(i, 600) ?: poster(i)

    companion object {
        fun jf(peer: String?) = peer?.let { "/peer/$it/jf" } ?: "/jf"
        fun tmdb(path: String?, size: String = "w500") = path?.takeIf { it.isNotEmpty() }?.let { "https://image.tmdb.org/t/p/$size$it" }
        fun qs(q: Map<String, String>) = q.entries.sortedBy { it.key }.joinToString("&") { "${it.key}=${enc(it.value)}" }
        fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
        private fun acceptLanguage(): String {
            val l = Locale.getDefault()
            return if (l.language == "en") "en" else "${l.toLanguageTag()}, ${l.language};q=0.8, en;q=0.5"
        }
    }

    fun cookieHeader(): String = jar.loadForRequest(baseUrl.toHttpUrl()).joinToString("; ") { "${it.name}=${it.value}" }
    fun clearSession() = jar.clear()
}

/** Keeps Rularr's session cookie across restarts (one cookie per server) */
private class SessionJar(context: Context) : CookieJar {
    private val prefs = context.getSharedPreferences("rularr.session", Context.MODE_PRIVATE)
    private fun key(url: HttpUrl) = url.host + ":" + url.port

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        cookies.firstOrNull { it.name == "mh_sid" }?.let { c ->
            if (c.expiresAt < System.currentTimeMillis()) prefs.edit().remove(key(url)).apply()
            else prefs.edit().putString(key(url), c.value).apply()
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val v = prefs.getString(key(url), null) ?: return emptyList()
        return listOf(Cookie.Builder().name("mh_sid").value(v).hostOnlyDomain(url.host).path("/").build())
    }

    fun clear() = prefs.edit().clear().apply()
}
