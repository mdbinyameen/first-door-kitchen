package uk.co.nearmade

import android.app.Application
import android.content.Context
import androidx.core.content.edit
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive

class NearmadeApp : Application() {
    override fun onCreate() { super.onCreate(); Session.start(this) }
}

class ApiException(message: String, val status: Int = 0) : Exception(message)

object Session {
    private lateinit var app: Application
    private val prefs by lazy { app.getSharedPreferences("session", Context.MODE_PRIVATE) }
    private val stored = SessionToken(SessionKey::get, SessionKey::clear) { encrypted ->
        prefs.edit {
            remove("token")
            if (encrypted == null) remove("encryptedToken") else putString("encryptedToken", encrypted)
        }
    }
    val json = Json { ignoreUnknownKeys = true }
    val token = MutableStateFlow<String?>(null)
    val updates = MutableStateFlow<List<Update>?>(null)
    suspend fun loadUpdates() { updates.value = call<UpdateList>("get_updates").updates }

    fun start(context: Application) {
        app = context
        token.value = stored.restore(prefs.getString("encryptedToken", null), prefs.getString("token", null))
        Basket.start()
    }

    var postcode: String
        get() = prefs.getString("postcode", "")!!
        set(value) = prefs.edit { putString("postcode", value) }

    /** Browse around the phone instead of a postcode. The place itself is never saved. */
    var nearMe: Boolean
        get() = prefs.getBoolean("nearMe", false)
        set(value) = prefs.edit { putBoolean("nearMe", value) }

    /** A basket saved by an older version of the app may not be readable, and is then dropped. */
    var basket: Basket?
        get() = prefs.getString("basket", null)?.let { runCatching { json.decodeFromString<Basket>(it) }.getOrNull() }
        set(value) = prefs.edit { putString("basket", value?.let { json.encodeToString(it) }) }

    suspend fun signIn(email: String, password: String, name: String?, otp: String = "") {
        val fields = listOfNotNull("email" to email, "password" to password, name?.let { "name" to it }, "otp" to otp.takeIf { name == null && it.isNotBlank() }).toTypedArray()
        val result = Json.parseToJsonElement(send(if (name == null) "auth/sign-in" else "auth/sign-up", *fields)) as JsonObject
        keep(result.getValue("token").jsonPrimitive.content)
    }
    suspend fun forgotPassword(email: String) { send("auth/forgot", "email" to email) }
    suspend fun deleteAccount(email: String, password: String, otp: String) { send("auth/delete-account", "email" to email, "password" to password, "otp" to otp.ifBlank { null }); signOut() }
    suspend fun setupMfa(password: String): String {
        val response = send("auth/setup-mfa", "password" to password)
        return (Json.parseToJsonElement(response) as JsonObject).getValue("secret").jsonPrimitive.content
    }
    suspend fun enableMfa(otp: String) { send("auth/enable-mfa", "otp" to otp); Alerts.start(app) }
    suspend fun disableMfa(password: String, otp: String) { send("auth/disable-mfa", "password" to password, "otp" to otp); Alerts.start(app) }

    fun signOut() { keep(null); prefs.edit { remove("device") }; DeliveryService.stop(app); Alerts.stop(app) }
    private fun keep(value: String?) { stored.save(value); token.value = value }

    suspend inline fun <reified T> call(action: String, vararg input: Pair<String, Any?>): T = json.decodeFromString(send("api/$action", *input))
    suspend fun run(action: String, vararg input: Pair<String, Any?>) { send("api/$action", *input) }

    suspend fun saveDevice(device: String) {
        prefs.edit { putString("device", device) }
        send("auth/device", "device" to device)
    }

    suspend fun signOutHere() {
        try { send("auth/sign-out", "device" to prefs.getString("device", null)) }
        catch (_: ApiException) { /* Still let someone sign out on this phone offline. */ }
        signOut()
    }

    @PublishedApi internal suspend fun send(path: String, vararg input: Pair<String, Any?>): String = withContext(Dispatchers.IO) {
        val needsSession = path.startsWith("api/") || path == "auth/device" || path == "auth/sign-out"
        val signedIn = needsSession || path.endsWith("-mfa")
        val current = token.value.takeIf { signedIn }
        val connection = URL("${BuildConfig.API_URL}/$path").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = if (path.startsWith("api/draft_") || path == "api/read_bill") 100_000 else 20_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            current?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            connection.outputStream.use { it.write(input.toMap().filterValues { v -> v != null }.toJson().toString().toByteArray()) }
            val status = connection.responseCode
            if (status == 200) return@withContext connection.inputStream.bufferedReader().readText()
            if (status == 401 && needsSession && current != null && current == token.value) signOut()
            val error = runCatching { (Json.parseToJsonElement(connection.errorStream.bufferedReader().readText()) as JsonObject)["error"]!!.jsonPrimitive.content }
            throw ApiException(error.getOrDefault("Something went wrong. Try again."), status)
        } catch (e: IOException) {
            throw ApiException("Can't reach Nearmade. Check your connection and try again.")
        } finally { connection.disconnect() }
    }

    private fun Any?.toJson(): JsonElement = when (this) {
        null -> JsonNull
        is Boolean -> JsonPrimitive(this)
        is Number -> JsonPrimitive(this)
        is Map<*, *> -> JsonObject(entries.associate { (k, v) -> k.toString() to v.toJson() })
        is Iterable<*> -> JsonArray(map { it.toJson() })
        else -> JsonPrimitive(toString())
    }
}
