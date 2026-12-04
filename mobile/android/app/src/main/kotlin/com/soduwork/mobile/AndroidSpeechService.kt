package com.soduwork.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.util.Locale

/** Owns a foreground Android recognizer for one gesture. Events carry the ID of that gesture. */
internal class AndroidSpeechService(private val activity: Activity, messenger: BinaryMessenger) {
    private class Session(val id: Int, val locale: String) {
        var ready = false
        var released = false
        var lastLevelAt = 0L
        var system: SpeechRecognizer? = null
        var offline: OfflineSpeechCapture.Recording? = null
    }

    private val channel = MethodChannel(messenger, "soduwork/speech-services")
    private val main = Handler(Looper.getMainLooper())
    private val local = OfflineSpeechCapture(activity)
    private var current: Session? = null
    private var permissionSession: Session? = null

    init {
        channel.setMethodCallHandler { call, result ->
            val id = call.argument<Int>("id")
            if (id == null) {
                result.error("invalid-session", null, null)
            } else {
                when (call.method) {
                    "start" -> {
                        if (current != null || permissionSession != null) {
                            result.error("busy", null, null)
                            return@setMethodCallHandler
                        }
                        val session = Session(id, call.argument<String>("locale") ?: Locale.getDefault().toLanguageTag())
                        current = session
                        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                            start(session)
                        } else {
                            // A permission prompt interrupts the hold. Never start recording when its dialog closes.
                            permissionSession = session
                            activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MICROPHONE)
                        }
                    }
                    "stop" -> current?.takeIf { it.id == id }?.let(::stop)
                    "cancel" -> current?.takeIf { it.id == id }?.let(::clear)
                    else -> {
                        result.notImplemented()
                        return@setMethodCallHandler
                    }
                }
                result.success(null)
            }
        }
    }

    fun permissionResult(code: Int, granted: IntArray): Boolean {
        if (code != REQUEST_MICROPHONE) return false
        val session = permissionSession
        permissionSession = null
        if (session != null && current === session) {
            if (granted.firstOrNull() == PackageManager.PERMISSION_GRANTED) finish(session, "interrupted")
            else finish(session, "error", "permission")
        }
        return true
    }

    private fun start(session: Session) {
        val language = Locale.forLanguageTag(session.locale.replace('_', '-')).language
        if (language == "zh" || language == "cmn") {
            session.offline = local.start(
                listening = { main.post { if (current === session) ready(session) } },
                level = { value -> main.post { if (current === session && !session.released) emit(session, "level", value.toString()) } },
                complete = { text -> main.post { if (current === session) finish(session, "done", text) } },
                failed = { code -> main.post { if (current === session) finish(session, "error", code) } },
            )
            return
        }
        try {
            val recognizer = when {
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(activity) ->
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
                SpeechRecognizer.isRecognitionAvailable(activity) -> SpeechRecognizer.createSpeechRecognizer(activity)
                else -> null
            }
            if (recognizer == null) {
                finish(session, "error", "no-service")
                return
            }
            session.system = recognizer
            recognizer.setRecognitionListener(object : RecognitionListener {
                private fun active() = current === session && session.system === recognizer

                override fun onReadyForSpeech(params: Bundle?) {
                    if (active()) ready(session)
                }
                override fun onBeginningOfSpeech() {
                    if (active()) ready(session)
                }
                override fun onPartialResults(partialResults: Bundle?) {
                    if (active()) words(partialResults)?.let { emit(session, "text", it) }
                }
                override fun onResults(results: Bundle?) {
                    if (active()) finish(session, "done", words(results).orEmpty())
                }
                override fun onError(code: Int) {
                    if (!active()) return
                    val failure = when (code) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
                        SpeechRecognizer.ERROR_AUDIO -> "audio-capture"
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-speech"
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network"
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "language-not-supported"
                        else -> "unavailable"
                    }
                    finish(session, "error", failure)
                }
                override fun onRmsChanged(rmsdB: Float) {
                    val now = SystemClock.elapsedRealtime()
                    if (active() && !session.released && rmsdB.isFinite() && now - session.lastLevelAt >= 90) {
                        session.lastLevelAt = now
                        emit(session, "level", ((rmsdB + 2f) / 12f).coerceIn(0f, 1f).toString())
                    }
                }
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, session.locale)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            })
        } catch (_: RuntimeException) {
            finish(session, "error", "unavailable")
        }
    }

    private fun stop(session: Session) {
        if (session.released) return
        session.released = true
        val offline = session.offline
        if (offline != null) {
            offline.releasedAtNanos = System.nanoTime()
        } else if (session.ready) {
            try {
                session.system?.stopListening()
            } catch (_: RuntimeException) {
                finish(session, "error", "stop-failed")
            }
        } else {
            finish(session, "done", "")
        }
    }

    private fun ready(session: Session) {
        if (session.ready || session.released) return
        session.ready = true
        emit(session, "started", if (session.offline != null) "offline" else "system")
    }

    private fun words(bundle: Bundle?) = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()

    private fun emit(session: Session, event: String, value: String? = null) =
        channel.invokeMethod("event", mapOf("id" to session.id, "event" to event, "value" to value))

    private fun finish(session: Session, event: String, value: String? = null) {
        clear(session)
        emit(session, event, value)
    }

    private fun destroySystem(session: Session) {
        val system = session.system ?: return
        session.system = null
        system.destroy()
    }

    private fun clear(session: Session) {
        current = null
        destroySystem(session)
        session.offline?.cancel()
        session.offline = null
    }

    fun background() {
        current?.let { finish(it, "interrupted") }
        local.releaseModel()
    }

    fun dispose() {
        current?.let(::clear)
        permissionSession = null
        local.releaseModel()
        channel.setMethodCallHandler(null)
    }

    private companion object {
        const val REQUEST_MICROPHONE = 61324
    }
}
