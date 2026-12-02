package io.rularr.app

import android.app.Application
import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import android.content.pm.PackageManager
import io.rularr.app.data.AppState

class RularrApp : Application() {
    lateinit var state: AppState

    override fun onCreate() {
        super.onCreate()
        val ui = getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
        val tv = ui.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
        state = AppState(this, tv)
    }
}
