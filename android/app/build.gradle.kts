import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.kotlin.serialization)
}

// Read optional local release keystore configuration strictly from environment variables
// or untracked local keystore.properties. NEVER commit *.keystore, *.jks, or keystore.properties to Git.
val keystoreProps = Properties().apply {
    val propFile = rootProject.file("keystore.properties")
    if (propFile.isFile) {
        propFile.inputStream().use { load(it) }
    }
}

fun keystoreValue(envKey: String, propKey: String): String? =
    System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty(propKey)?.takeIf { it.isNotBlank() }

val releaseStorePath = keystoreValue("ANDROID_KEYSTORE_PATH", "storeFile")
val releaseStorePassword = keystoreValue("ANDROID_KEYSTORE_PASSWORD", "storePassword")
val releaseKeyAlias = keystoreValue("ANDROID_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = keystoreValue("ANDROID_KEY_PASSWORD", "keyPassword")
val hasReleaseKeystore = !releaseStorePath.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyAlias.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank()

val labBuild = providers.gradleProperty("gildstepLab").orNull == "true"

android {
    namespace = "io.github.suirinx.gildstep"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.suirinx.gildstep"
        minSdk = 26
        targetSdk = 35
        versionCode = 10400
        versionName = "1.4.0"
        if (labBuild) applicationIdSuffix = ".lab"
        buildConfigField("boolean", "LAB_BUILD", labBuild.toString())
        manifestPlaceholders["deepLinkScheme"] = if (labBuild) "gildstep-lab" else "gildstep"
        manifestPlaceholders["appLabel"] = if (labBuild) "@string/app_name_lab" else "@string/app_name"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // Optional build-time Google Drive Android OAuth Client ID (NEVER embeds a secret or Desktop Client ID).
        val gdriveClientIdAndroid = (
            System.getenv("GDRIVE_OAUTH_CLIENT_ID_ANDROID")
                ?: project.findProperty("GDRIVE_OAUTH_CLIENT_ID_ANDROID")?.toString()
                ?: ""
            ).trim().replace("\"", "")
        buildConfigField("String", "GDRIVE_OAUTH_CLIENT_ID_ANDROID", "\"$gdriveClientIdAndroid\"")
    }

    signingConfigs {
        if (hasReleaseKeystore && !labBuild) {
            create("release") {
                storeFile = file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a")
            isUniversalApk = true
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            // Use debug keystore fallback when no local release keystore is configured so
            // community Release APKs remain R8-minified and sideloadable with zero keystores in Git.
            signingConfig = if (hasReleaseKeystore && !labBuild) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        aidl = false
        buildConfig = true
        shaders = false
    }

    bundle {
        language {
            // In-app dynamic locale switching (zh-CN / en) is bundled directly in the APK/AAB.
            enableSplit = false
        }
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = false
    }

    androidResources {
        localeFilters += listOf("zh", "zh-rCN", "en")
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
            excludes += "/META-INF/versions/9/OSGI-INF/MANIFEST.MF"
            excludes += "/META-INF/*.version"
            excludes += "/META-INF/androidx/**/LICENSE.txt"
            excludes += "DebugProbesKt.bin"
            excludes += "kotlin/*.kotlin_builtins"
            excludes += "kotlin/**/*.kotlin_builtins"
            excludes += "play-services-*.properties"
            excludes += "firebase-*.properties"
            excludes += "transport-*.properties"
            excludes += "vision-*.properties"
            excludes += "text-recognition-*.properties"
            excludes += "image.properties"
            excludes += "common.properties"
            excludes += "/org/bouncycastle/x509/CertPathReviewerMessages*.properties"
            excludes += "/org/bouncycastle/pqc/crypto/picnic/lowmcL1.bin.properties"
            excludes += "/org/bouncycastle/pqc/crypto/picnic/lowmcL3.bin.properties"
            excludes += "/org/bouncycastle/pqc/crypto/picnic/lowmcL5.bin.properties"
        }
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
        managedDevices {
            localDevices {
                create("pixel6Api35") {
                    device = "Pixel 6"
                    apiLevel = 35
                    systemImageSource = "aosp-atd"
                }
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

androidComponents {
    onVariants(selector().withBuildType("release")) { variant ->
        // Keep debug APKs emulator-friendly (x86_64), while excluding x86/x86_64 native libs
        // from release universal APK so ARM fallback stays compact (~25 MB instead of ~48 MB).
        variant.packaging.jniLibs.excludes.addAll("lib/x86/**", "lib/x86_64/**")
    }
}

dependencies {
    val composeBom = platform(libs.androidx.compose.bom)
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)

    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)

    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.bouncycastle.bcprov)
    implementation(libs.okhttp)
    implementation(libs.androidx.documentfile)
    implementation(libs.androidx.biometric)

    // Zero-GMS CameraX + ZXing QR scanner + bundled zero-GMS Chinese/English OCR
    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.zxing.core)
    implementation(libs.mlkit.text.recognition.chinese)

    // Jetpack Glance App Widgets + WorkManager background sync/reminders
    implementation(libs.androidx.glance.appwidget)
    implementation(libs.androidx.glance.material3)
    implementation(libs.androidx.work.runtime.ktx)

    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)

    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.espresso.core)
}
