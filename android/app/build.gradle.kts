plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.walnero.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.walnero.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 17
        versionName = "0.17.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    // Google Play upload key. It's never in this repo: the store build (CI) writes it from a GitHub secret and points
    // WALNERO_KEYSTORE at it. Without it the store bundle is built unsigned.
    val uploadKey = System.getenv("WALNERO_KEYSTORE")
    signingConfigs {
        if (uploadKey != null) create("upload") {
            storeFile = file(uploadKey)
            storePassword = System.getenv("WALNERO_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("WALNERO_KEY_ALIAS") ?: "upload"
            keyPassword = System.getenv("WALNERO_KEY_PASSWORD") ?: System.getenv("WALNERO_KEYSTORE_PASSWORD")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (uploadKey != null) signingConfig = signingConfigs.getByName("upload")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.biometric:biometric:1.1.0")
    // Google's own QR scanner screen (no camera permission needed: Google Play services runs the camera).
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")

    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:rules:1.6.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
    androidTestImplementation("androidx.test.espresso:espresso-web:3.6.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}
