package uk.co.nearmade

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** Order alerts while the app is closed. They do nothing in a build without a Firebase file. */
object Alerts {
    const val OPEN = "uk.co.nearmade.OPEN_ALERT"
    private fun ready(context: Context) = FirebaseApp.getApps(context).isNotEmpty()

    /** Tells the server where to send this person's alerts. False if this build has none. */
    fun start(context: Context): Boolean {
        if (!ready(context)) return false
        FirebaseMessaging.getInstance().token.addOnSuccessListener(::save)
        return true
    }

    fun save(device: String) {
        if (Session.token.value == null) return
        // The next time the app opens tries again.
        CoroutineScope(Dispatchers.Main).launch { try { Session.saveDevice(device) } catch (e: ApiException) { Log.w("Alerts", "This phone was not saved for alerts", e) } }
    }

    /** The server forgets this phone when Firebase says that it is gone. */
    fun stop(context: Context) {
        if (ready(context)) FirebaseMessaging.getInstance().deleteToken()
        context.getSystemService(NotificationManager::class.java).cancelAll()
    }
}

class AlertService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = Alerts.save(token)

    override fun onMessageReceived(message: RemoteMessage) {
        // Signing out without a connection leaves the phone registered for a while.
        if (Session.token.value == null) return
        val title = message.data["title"] ?: return
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("alerts", "Orders and messages", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java).setAction(Alerts.OPEN).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val body = message.data["body"].orEmpty()
        manager.notify(message.messageId, 2, NotificationCompat.Builder(this, "alerts").setSmallIcon(R.drawable.ic_food).setContentIntent(open).setAutoCancel(true)
            .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body)).build())
    }
}
