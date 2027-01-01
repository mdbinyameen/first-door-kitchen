package uk.co.nearmade

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.LatLngBounds
import com.google.maps.android.compose.Circle
import com.google.maps.android.compose.GoogleMap
import com.google.maps.android.compose.MapUiSettings
import com.google.maps.android.compose.MarkerComposable
import com.google.maps.android.compose.rememberCameraPositionState
import com.google.maps.android.compose.rememberUpdatedMarkerState

/** Kitchens on a map, as wide circles, because a home address stays private until an order is accepted. */
@Composable fun KitchenMap(kitchens: List<Kitchen>, modifier: Modifier, onKitchen: (String) -> Unit) = Column(modifier) {
    val camera = rememberCameraPositionState()
    var ready by remember { mutableStateOf(false) }
    val places = kitchens.mapNotNull { k -> k.approximateLocation?.let { k to LatLng(it.lat, it.lng) } }
    LaunchedEffect(ready, places.map { it.first.id }) {
        if (ready && places.isNotEmpty()) camera.move(
            if (places.size == 1) CameraUpdateFactory.newLatLngZoom(places[0].second, 14f)
            else CameraUpdateFactory.newLatLngBounds(LatLngBounds.builder().apply { places.forEach { include(it.second) } }.build(), 160),
        )
    }
    val colour = MaterialTheme.colorScheme.primary
    GoogleMap(Modifier.weight(1f), cameraPositionState = camera, uiSettings = MapUiSettings(mapToolbarEnabled = false), onMapLoaded = { ready = true }) {
        places.forEach { (k, at) ->
            Circle(at, radius = 600.0, fillColor = colour.copy(alpha = .15f), strokeWidth = 0f)
            val picture = foodTypes.firstOrNull { it.first == k.dishes.firstOrNull()?.category }?.second ?: R.drawable.food_meals
            MarkerComposable(k.id, picture, state = rememberUpdatedMarkerState(at), contentDescription = k.name, onClick = { onKitchen(k.id); true }) { Image(painterResource(picture), null, Modifier.size(48.dp)) }
        }
    }
    Column(Modifier.fillMaxWidth().padding(20.dp, 8.dp)) { Quiet("Areas are approximate. You get the address once your order is accepted.") }
}
