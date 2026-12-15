# Keep rule baseline for R8 release shrinking.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Preserve kotlinx.serialization generated serializers for wire, vault & widget models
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
-keep,includedescriptorclasses class io.github.suirinx.gildstep.storage.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.storage.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.storage.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.gildstep.widget.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.gildstep.widget.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.gildstep.widget.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# Preserve Glance AppWidget receiver, widget class & ActionCallback instantiated via reflection
-keep class io.github.suirinx.gildstep.widget.GildstepWidgetReceiver { *; }
-keep class io.github.suirinx.gildstep.widget.GildstepGlanceWidget { *; }
-keep class io.github.suirinx.gildstep.widget.ToggleWidgetPrivacyAction { *; }
-keep class * extends androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}

# Preserve WorkManager CoroutineWorker, Room WorkDatabase & App Startup initializers under R8 full mode
-keep class io.github.suirinx.gildstep.worker.SyncReminderWorker {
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

# BouncyCastle lightweight crypto (SCrypt)
-keep class org.bouncycastle.crypto.generators.SCrypt { *; }
-keep class org.bouncycastle.crypto.digests.SHA256Digest { *; }
-keep class org.bouncycastle.crypto.macs.HMac { *; }
-dontwarn org.bouncycastle.**

# OkHttp optional platform integrations
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
-dontwarn org.bouncycastle.jsse.**
