package uk.co.nearmade

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.LatLng
import com.google.maps.android.compose.Circle
import com.google.maps.android.compose.GoogleMap
import com.google.maps.android.compose.MapUiSettings
import com.google.maps.android.compose.MarkerComposable
import com.google.maps.android.compose.rememberCameraPositionState
import com.google.maps.android.compose.rememberUpdatedMarkerState

/** Show a search area even when there are no kitchens. Never enable Google's precise location layer. */
@Composable fun KitchenMap(
    kitchens: List<Kitchen>?, center: Point?, nearMe: Boolean, modifier: Modifier,
    locate: () -> Unit, onKitchen: (String) -> Unit,
) = Column(modifier) {
    val label = if (nearMe) "Your approximate location" else "Approximate postcode centre"
    val colour = MaterialTheme.colorScheme.primary
    val ink = MaterialTheme.colorScheme.onPrimary
    val places = kitchens.orEmpty().mapNotNull { k -> k.approximateLocation?.approximate()?.let { k to LatLng(it.lat, it.lng) } }
    if (kitchens == null) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (center == null) {
        Column(Modifier.weight(1f).padding(20.dp)) {
            Quiet(if (kitchens == null) "Finding your search area…" else "Map centre unavailable. Choose another area above or use your location.")
        }
        TextButton(locate, Modifier.padding(horizontal = 12.dp)) { Text("Use my location") }
    } else key(center, nearMe) {
        val origin = LatLng(center.lat, center.lng)
        val start = CameraPosition.fromLatLngZoom(origin, 11f)
        // Initialise the camera before the map's first frame, including for an empty result.
        val camera = rememberCameraPositionState { position = start }
        var ready by remember { mutableStateOf(false) }
        GoogleMap(Modifier.weight(1f), cameraPositionState = camera, uiSettings = MapUiSettings(mapToolbarEnabled = false), onMapLoaded = { ready = true }) {
            MarkerComposable(label, colour, state = rememberUpdatedMarkerState(origin), title = label, contentDescription = label, zIndex = 1f) {
                Icon(painterResource(R.drawable.ic_location_on), null, Modifier.size(32.dp).background(colour, CircleShape).padding(5.dp), tint = ink)
            }
            places.forEach { (k, at) ->
                Circle(at, radius = 600.0, fillColor = colour.copy(alpha = .15f), strokeWidth = 0f)
                val picture = foodTypes.firstOrNull { it.first == k.dishes.firstOrNull()?.category }?.second ?: R.drawable.food_meals
                MarkerComposable(k.id, picture, state = rememberUpdatedMarkerState(at), contentDescription = k.name, onClick = { onKitchen(k.id); true }) { Image(painterResource(picture), null, Modifier.size(48.dp)) }
            }
        }
        Column(Modifier.fillMaxWidth().padding(16.dp, 6.dp)) {
            Row {
                Icon(painterResource(R.drawable.ic_location_on), null, tint = colour)
                Text(label)
            }
            if (kitchens?.isEmpty() == true) Quiet("No kitchens match here.")
            else Quiet("Kitchen areas are approximate until an order is accepted.")
            Row {
                TextButton({ camera.move(CameraUpdateFactory.newCameraPosition(start)) }, enabled = ready) { Text("Re-centre") }
                TextButton(locate) { Text(if (nearMe) "Refresh my location" else "Use my location") }
            }
        }
    }
}
