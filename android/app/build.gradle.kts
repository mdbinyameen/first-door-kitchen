plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("com.google.devtools.ksp")
}

// Firebase carries order alerts. Without its file, the app works and alerts appear only inside it.
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")

val version = providers.gradleProperty("nearmadeVersion").getOrElse("0.1.0")
val apiUrl = providers.gradleProperty("nearmadeApiUrl")
// The Google map needs this key. Without it, Nearby shows only the list.
val mapsKey = providers.gradleProperty("nearmadeMapsKey").getOrElse("")
val keystore = providers.environmentVariable("NEARMADE_KEYSTORE")

android {
    namespace = "uk.co.nearmade"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    defaultConfig {
        applicationId = "uk.co.nearmade.app"
        minSdk = 26
        targetSdk = 37
        versionName = version
        // 1.2.3 becomes 1002003, so each release has a higher code than the last.
        versionCode = version.split(".").map(String::toInt).let { (major, minor, patch) ->
            require(minor < 1000 && patch < 1000) { "Minor and patch must stay below 1000" }
            major * 1_000_000 + minor * 1_000 + patch
        }
        buildConfigField("String", "API_URL", "\"${apiUrl.getOrElse("http://localhost:8420")}\"")
        buildConfigField("boolean", "HAS_MAP", "${mapsKey.isNotEmpty()}")
        manifestPlaceholders["mapsKey"] = mapsKey
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildFeatures { compose = true; buildConfig = true }
    signingConfigs {
        if (keystore.isPresent) create("upload") {
            storeFile = file(keystore.get())
            storePassword = System.getenv("NEARMADE_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("NEARMADE_KEY_ALIAS")
            keyPassword = System.getenv("NEARMADE_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("upload")
        }
    }
}

// Without this, a release could ship pointing at a developer's own computer.
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    val url = apiUrl.orNull
    doFirst { require(url?.startsWith("https://") == true) { "Release builds need -PnearmadeApiUrl=https://..." } }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.navigation:navigation-compose:2.10.2")
    implementation("androidx.browser:browser:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("io.coil-kt.coil3:coil-compose:3.7.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.7.0")
    implementation("com.google.android.gms:play-services-mlkit-subject-segmentation:16.0.0-beta1")
    implementation("com.google.maps.android:maps-compose:10.1.0")
    implementation("com.google.firebase:firebase-messaging:26.0.3")
    implementation("androidx.appfunctions:appfunctions:1.0.0")
    ksp("androidx.appfunctions:appfunctions-compiler:1.0.0")
    testImplementation("junit:junit:4.13.2")
}
