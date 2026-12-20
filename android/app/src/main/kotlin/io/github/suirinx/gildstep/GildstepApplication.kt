package io.github.suirinx.gildstep

import android.app.Application
import android.content.ComponentCallbacks2
import androidx.work.Configuration
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer

/**
 * Custom Application class implementing on-demand WorkManager initialization (`Configuration.Provider`)
 * so `androidx.startup` does NOT eagerly initialize WorkManager's SQLite DB before the first frame (#372),
 * and forwards `onTrimMemory` callbacks to release native OCR handles, SQLite caches, and idle OkHttp pools.
 */
class GildstepApplication : Application(), Configuration.Provider {

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setMinimumLoggingLevel(android.util.Log.WARN)
            .build()

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            runCatching { GildstepAppContainer.getInstance(applicationContext).onTrimMemory(level) }
        }
    }
}
