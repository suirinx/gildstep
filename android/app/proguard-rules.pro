# Keep rule baseline for R8 release shrinking.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Preserve kotlinx.serialization generated serializers for models, security, importer, sync, market & widget
-keepattributes *Annotation*, InnerClasses, Signature
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.model.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.model.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.model.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.domain.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.domain.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.domain.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.security.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.security.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.security.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.sync.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.sync.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.sync.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.market.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.market.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.market.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.viewmodel.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.viewmodel.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.viewmodel.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.widget.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.widget.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.widget.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.ai.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.ai.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.ai.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.broker.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.broker.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.broker.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep class io.github.suirinx.gildstep.GildstepApplication { *; }

# Preserve Glance AppWidget receiver & widget class
-keep class io.github.suirinx.gildstep.widget.GildstepWidgetReceiver { *; }
-keep class io.github.suirinx.gildstep.widget.GildstepGlanceWidget { *; }

# Preserve WorkManager CoroutineWorker, Room WorkDatabase & App Startup initializers under R8 full mode
-keep class io.github.suirinx.gildstep.worker.SyncWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep class * extends androidx.work.ListenableWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep class * extends androidx.room.RoomDatabase {
    public <init>();
}
-keep class androidx.work.impl.WorkDatabase_Impl { *; }
-keep class * implements androidx.startup.Initializer {
    public <init>();
}
-keep class androidx.camera.camera2.Camera2Config$DefaultProvider { *; }

# BouncyCastle lightweight crypto (SCrypt, HKDF, Ed25519, X25519)
-keep class org.bouncycastle.crypto.generators.SCrypt { *; }
-keep class org.bouncycastle.crypto.generators.HKDFBytesGenerator { *; }
-keep class org.bouncycastle.crypto.digests.SHA256Digest { *; }
-keep class org.bouncycastle.crypto.macs.HMac { *; }
-keep class org.bouncycastle.math.ec.rfc7748.X25519 { *; }
-keep class org.bouncycastle.math.ec.rfc8032.Ed25519 { *; }
-dontwarn org.bouncycastle.**

# ML Kit bundled zero-GMS offline Chinese+English text recognition (targeted R8 keep rules;
# AAR consumer rules preserve ComponentRegistrar, @UsedBy*, zbuf proto fields, and JNI natives)
-keep class com.google.mlkit.vision.text.TextRecognition { *; }
-keep class com.google.mlkit.vision.text.chinese.** { *; }
-keep class com.google.mlkit.vision.text.bundled.** { *; }
-keep class com.google.mlkit.vision.text.pipeline.** { *; }
-keep class com.google.mlkit.vision.common.InputImage { *; }
-keep class com.google.mlkit.common.internal.MlKitInitProvider { *; }
-keep class com.google.android.gms.dynamite.descriptors.com.google.mlkit.dynamite.text.** { *; }
-keep class * implements com.google.firebase.components.ComponentRegistrar {
    public <init>();
}
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.**

# OkHttp optional platform integrations
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
-dontwarn org.bouncycastle.jsse.**
