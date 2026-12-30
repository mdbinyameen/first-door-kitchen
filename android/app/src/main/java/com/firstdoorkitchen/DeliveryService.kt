package com.firstdoorkitchen

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** Shares the seller's position while they deliver, even when they switch to a navigation app. */
class DeliveryService : Service(), LocationListener {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var orderId = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        orderId = intent?.getStringExtra("orderId") ?: return START_NOT_STICKY.also { stopSelf() }
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("delivery", "Deliveries", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        startForeground(1, NotificationCompat.Builder(this, "delivery").setSmallIcon(R.drawable.ic_door).setContentIntent(open).setOngoing(true)
            .setContentTitle("Sharing your location").setContentText("Your buyer can follow this delivery until you mark it as delivered.").build())
        val locations = getSystemService(LocationManager::class.java)
        try {
            val source = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).firstOrNull(locations::isProviderEnabled)
            if (source == null) stopSelf() else { locations.removeUpdates(this); locations.requestLocationUpdates(source, 8000, 0f, this) }
        } catch (e: SecurityException) { stopSelf() }
        return START_NOT_STICKY
    }

    override fun onLocationChanged(location: Location) {
        scope.launch {
            try { Session.run("share_delivery_location", "orderId" to orderId, "lat" to location.latitude, "lng" to location.longitude) }
            // A lost connection is retried by the next update. A refusal means the delivery has ended.
            catch (e: ApiException) { if (e.status in 400..499) stopSelf() }
        }
    }
    override fun onProviderDisabled(provider: String) = stopSelf()
    override fun onDestroy() { getSystemService(LocationManager::class.java).removeUpdates(this); scope.cancel(); super.onDestroy() }

    companion object {
        fun start(context: Context, orderId: String) = ContextCompat.startForegroundService(context, Intent(context, DeliveryService::class.java).putExtra("orderId", orderId))
        fun stop(context: Context) { context.stopService(Intent(context, DeliveryService::class.java)) }
    }
}
