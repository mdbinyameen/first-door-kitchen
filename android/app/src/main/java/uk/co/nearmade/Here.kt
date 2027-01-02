package uk.co.nearmade

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.CancellationSignal
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

fun Context.mayLocate() = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

/** Where the buyer is, rounded on the phone so the server never gets the exact place. */
suspend fun Context.findHere(refresh: Boolean = false): Pair<Double, Double> {
    val manager = getSystemService(LocationManager::class.java)
    // "fused" is LocationManager.FUSED_PROVIDER, which older phones may not have.
    val source = listOf("fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).firstOrNull { it in manager.allProviders && manager.isProviderEnabled(it) }
        ?: throw ApiException("Location is off on this phone. Turn it on, or enter a postcode.")
    // An approximate request does not switch GPS on, so a place the phone already knows can be the only answer.
    fun known(minutes: Int) = manager.allProviders.mapNotNull(manager::getLastKnownLocation).maxByOrNull { it.elapsedRealtimeNanos }
        ?.takeIf { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos < minutes * 60_000_000_000L }
    val place = try {
        (if (refresh) null else known(10)) ?: withTimeoutOrNull(10_000) {
            suspendCancellableCoroutine<Location?> { waiting ->
                val stop = CancellationSignal()
                waiting.invokeOnCancellation { stop.cancel() }
                LocationManagerCompat.getCurrentLocation(manager, source, stop, ContextCompat.getMainExecutor(this@findHere)) { if (waiting.isActive) waiting.resume(it) }
            }
        } ?: known(if (refresh) 2 else 60)
    } catch (e: SecurityException) { null }
    return rounded((place ?: throw ApiException("Your phone couldn't find where you are. Enter a postcode instead.")).latitude, place.longitude)
}

/** Two decimals is about 1 km. */
fun rounded(lat: Double, lng: Double) = (lat * 100).roundToInt() / 100.0 to (lng * 100).roundToInt() / 100.0

/** Keep both map layers at the same precision as the search. Never centre on an unrelated kitchen. */
internal fun Point.approximate(): Point? {
    if (lat !in -90.0..90.0 || lng !in -180.0..180.0) return null
    val (north, east) = rounded(lat, lng)
    return Point(north, east).takeUnless { north == 0.0 && east == 0.0 }
}

internal fun mapCenter(nearMe: Boolean, here: Pair<Double, Double>?, postcodeCenter: Point?): Point? =
    (if (nearMe) here?.let { Point(it.first, it.second) } else postcodeCenter)?.approximate()
