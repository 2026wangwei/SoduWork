package com.soduwork.mobile

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterActivity() {
    private var photos: RecentPhotos? = null
    private var choices: NativeFormChoice? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        photos = RecentPhotos(this, flutterEngine.dartExecutor.binaryMessenger)
        choices = NativeFormChoice(this, flutterEngine.dartExecutor.binaryMessenger)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        photos?.onPermissionResult(requestCode)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        photos?.dispose()
        photos = null
        choices?.dispose()
        choices = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
}
