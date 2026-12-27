plugins {
    id("com.android.application") version "9.3.1"
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10"
}

val legacyAssets = tasks.register<Sync>("bundleLegacyBootstrap") {
    from("../legacy.js", "../../THIRD_PARTY_NOTICES.md")
    into(layout.buildDirectory.dir("generated/legacy"))
}

// The signed APK is carried forward between hub releases. A native release
// increments its own major.minor.patch in native/VERSION.
val nativeVersion = file("../VERSION").readText().trim()
val versionParts = nativeVersion.split('.').map(String::toInt)
require(versionParts.size == 3 && versionParts.all { it in 0..999 })
// Keep CI builds monotonically increasing and above every local version.
val nativeCode = providers.environmentVariable("GITHUB_RUN_NUMBER").orNull?.let {
    val run = it.toInt()
    require(run in 1..1_100_000_000)
    1_000_000_000 + run
} ?: versionParts.fold(0) { current, part -> current * 1000 + part }
require(nativeCode > 0)

android {
    namespace = "app.crosstalk.android"
    compileSdk = 37
    defaultConfig {
        applicationId = "app.crosstalk.android"
        minSdk = 26
        targetSdk = 37
        versionCode = nativeCode
        versionName = nativeVersion
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets["debug"].assets.srcDir("../protocol")
    sourceSets["main"].assets.srcDir("build/generated/legacy")
    sourceSets["test"].resources.srcDir("../protocol")
}

tasks.named("preBuild") { dependsOn(legacyAssets) }

dependencies {
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.compose.material3:material3:1.5.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.window:window:1.5.1")
    implementation("androidx.glance:glance-appwidget:1.2.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.squareup.okhttp3:okhttp:5.4.0")
    implementation("org.unifiedpush.android:connector:3.3.6")
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.12.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4-accessibility:1.12.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
