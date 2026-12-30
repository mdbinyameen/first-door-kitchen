package com.firstdoorkitchen

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

private val hallLight = Color(0xFFFFCC5C)
private val paints = listOf(0xFF0B5D8A, 0xFF1F5B45, 0xFFA32A22, 0xFFC2820A, 0xFF5B2A4E, 0xFF2B6F77).map(::Color)

@Composable fun FirstDoorTheme(content: @Composable () -> Unit) = MaterialTheme(
    colorScheme = if (isSystemInDarkTheme()) darkColorScheme(
        primary = Color(0xFF6BB8E0), onPrimary = Color(0xFF00344F), secondaryContainer = Color(0xFF26343F), onSecondaryContainer = Color(0xFFDCE6EC),
        background = Color(0xFF101A21), surface = Color(0xFF101A21), surfaceContainer = Color(0xFF1A262F),
    ) else lightColorScheme(
        primary = Color(0xFF0B5D8A), secondaryContainer = Color(0xFFDCE6EC), onSecondaryContainer = Color(0xFF17324D),
        background = Color.White, surface = Color.White, surfaceContainer = Color(0xFFEEF3F6), onSurface = Color(0xFF17324D), onBackground = Color(0xFF17324D),
    ),
    content = content,
)

/** A kitchen's front door. [open] swings it from shut (0) to wide open (1). */
@Composable fun Door(kitchenId: String, modifier: Modifier = Modifier, open: Float = 0f) {
    val swing by animateFloatAsState(open, tween(600), label = "door")
    val paint = paints[kitchenId.fold(0) { sum, c -> (sum + c.code) % paints.size }]
    Canvas(modifier.aspectRatio(.56f)) {
        val w = size.width
        val h = size.height
        drawRect(hallLight)
        scale(1 - .72f * swing, 1f, Offset.Zero) {
            drawRect(paint)
            val arch = Path().apply { addRoundRect(RoundRect(Rect(w * .13f, h * .07f, w * .87f, h * .27f), CornerRadius(w * .3f), CornerRadius(w * .3f), CornerRadius.Zero, CornerRadius.Zero)) }
            drawPath(arch, hallLight.copy(alpha = .85f))
            for (row in 0..1) for (column in 0..1) drawRect(
                Color.Black.copy(alpha = .22f), Offset(w * (.13f + column * .42f), h * (.33f + row * .31f)), Size(w * .32f, h * .26f), style = Stroke(maxOf(1f, w * .025f)),
            )
            drawCircle(hallLight, w * .045f, Offset(w * .9f, h * .56f))
        }
    }
}

@Composable fun Title(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.semantics { heading() }, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)

@Composable fun Heading(text: String) =
    Text(text, Modifier.padding(top = 20.dp, bottom = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)

@Composable fun Quiet(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable fun Line(label: String, value: String) = Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
    Text(label, Modifier.weight(1f)); Text(value, fontWeight = FontWeight.Medium)
}

@Composable fun Field(
    label: String, value: String, modifier: Modifier = Modifier, lines: Int = 1, keyboard: KeyboardType = KeyboardType.Text, onChange: (String) -> Unit,
) = OutlinedTextField(
    value, onChange, modifier.fillMaxWidth().padding(vertical = 4.dp), label = { Text(label) }, singleLine = lines == 1, minLines = lines,
    keyboardOptions = KeyboardOptions(keyboardType = keyboard),
    visualTransformation = if (keyboard == KeyboardType.Password) PasswordVisualTransformation() else VisualTransformation.None,
)

@Composable fun Toggle(label: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(on, role = Role.Switch, onValueChange = onChange), verticalAlignment = Alignment.CenterVertically,
) { Text(label, Modifier.weight(1f).padding(end = 12.dp)); Switch(on, null) }

@Composable fun Counter(label: String, value: Int, range: IntRange, step: Int = 1, onChange: (Int) -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(label, Modifier.weight(1f))
    TextButton({ onChange((value - step).coerceIn(range)) }, enabled = value > range.first) { Text("Less") }
    TextButton({ onChange((value + step).coerceIn(range)) }, enabled = value < range.last) { Text("More") }
}

@Composable fun Problem(message: String?, onClose: () -> Unit) {
    if (message != null) AlertDialog(onClose, { TextButton(onClose) { Text("OK") } }, title = { Text("That didn't work") }, text = { Text(message) })
}

/** Runs [work] once per tap, shows progress, and explains a failure. */
@Composable fun Act(label: String, modifier: Modifier = Modifier, enabled: Boolean = true, quiet: Boolean = false, work: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val press: () -> Unit = {
        busy = true
        scope.launch { try { work() } catch (e: ApiException) { problem = e.message } finally { busy = false } }
    }
    val content: @Composable () -> Unit = { if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) else Text(label) }
    val sized = modifier.fillMaxWidth().heightIn(min = 48.dp)
    if (quiet) OutlinedButton(press, sized, enabled && !busy) { content() } else Button(press, sized, enabled && !busy) { content() }
    Problem(problem) { problem = null }
}

@Composable fun Waiting() = Column(Modifier.fillMaxWidth().padding(48.dp), horizontalAlignment = Alignment.CenterHorizontally) { CircularProgressIndicator() }
