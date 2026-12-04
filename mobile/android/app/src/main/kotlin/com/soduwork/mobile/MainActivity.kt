package com.soduwork.mobile

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.FlutterShellArgs
import io.flutter.plugin.common.MethodChannel
import android.os.Build
import android.view.MotionEvent

class MainActivity : FlutterActivity() {
    private val refreshRate by lazy { InteractiveRefreshRate(window) }

    override fun getFlutterShellArgs(): FlutterShellArgs {
        val args = super.getFlutterShellArgs()
        // In LDPlayer, an ARM Flutter engine translated on x86 can stall before its first frame.
        val hostAbi = Build.SUPPORTED_ABIS.firstOrNull()
        val libraryAbi = applicationInfo.nativeLibraryDir.substringAfterLast('/')
        if ((hostAbi == "x86_64" || hostAbi == "x86") &&
            (libraryAbi == "arm64" || libraryAbi == "arm")) {
            args.remove(FlutterShellArgs.ARG_ENABLE_IMPELLER)
            args.add(FlutterShellArgs.ARG_DISABLE_IMPELLER)
        }
        return args
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        refreshRate.onTouch(event.actionMasked)
        return super.dispatchTouchEvent(event)
    }

    override fun onPause() {
        refreshRate.reset()
        super.onPause()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) refreshRate.reset()
    }

    private var photos: RecentPhotos? = null
    private var choices: NativeFormChoice? = null
    private var navigation: MethodChannel? = null
    private var speech: AndroidSpeechService? = null
    private var launchTheme: MethodChannel? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        launchTheme = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "soduwork/launch-theme").apply {
            setMethodCallHandler { call, result ->
                if (call.method != "setAppearance") {
                    result.notImplemented()
                } else if (setAndroidLaunchAppearance(this@MainActivity, call.arguments)) {
                    result.success(null)
                } else {
                    result.error("appearance", "Unknown appearance mode", null)
                }
            }
        }
        photos = RecentPhotos(this, flutterEngine.dartExecutor.binaryMessenger)
        choices = NativeFormChoice(this, flutterEngine.dartExecutor.binaryMessenger)
        navigation = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "soduwork/navigation").apply {
            setMethodCallHandler { call, result ->
                if (call.method == "background") result.success(moveTaskToBack(true))
                else result.notImplemented()
            }
        }
        speech = AndroidSpeechService(this, flutterEngine.dartExecutor.binaryMessenger)
    }

    override fun onStop() {
        speech?.background()
        super.onStop()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (speech?.permissionResult(requestCode, grantResults) == true) return
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        photos?.onPermissionResult(requestCode)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        launchTheme?.setMethodCallHandler(null)
        launchTheme = null
        navigation?.setMethodCallHandler(null)
        navigation = null
        photos?.dispose()
        photos = null
        choices?.dispose()
        choices = null
        speech?.dispose()
        speech = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
}
