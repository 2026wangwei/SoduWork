package com.soduwork.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineZipformerCtcModelConfig
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import kotlin.math.log10
import kotlin.math.sqrt

/** Records from touch-down while the local recognizer warms on a separate thread. */
internal class OfflineSpeechCapture(context: Context) {
    private val app = context.applicationContext
    private var model: OfflineRecognizer? = null

    internal class Recording {
        @Volatile var releasedAtNanos: Long? = null
        @Volatile var cancelled = false
        val frames = LinkedBlockingQueue<ShortArray>()

        fun cancel() {
            cancelled = true
            frames.clear()
            frames.offer(END)
        }
    }

    fun start(
        listening: () -> Unit,
        level: (Float) -> Unit,
        complete: (String) -> Unit,
        failed: (String) -> Unit,
    ): Recording {
        val session = Recording()
        audioWorker.execute {
            try {
                record(session, listening, level)
            } catch (_: Exception) {
                if (!session.cancelled) failed("audio-capture")
                session.cancel()
            } finally {
                session.frames.offer(END)
            }
        }
        decoderWorker.execute {
            if (session.cancelled) return@execute
            try {
                val recognizer = model ?: createModel().also { model = it }
                val frames = mutableListOf<ShortArray>()
                var size = 0
                while (!session.cancelled) {
                    val pcm = session.frames.take()
                    if (pcm === END) break
                    frames.add(pcm)
                    size += pcm.size
                }
                if (session.cancelled) return@execute
                if (size < SAMPLE_RATE / 10) {
                    complete("")
                    return@execute
                }
                val samples = FloatArray(size)
                var offset = 0
                for (frame in frames) {
                    for (sample in frame) samples[offset++] = sample / 32768f
                }
                recognizer.createStream().use { stream ->
                    stream.acceptWaveform(samples, SAMPLE_RATE)
                    if (!session.cancelled) recognizer.decode(stream)
                    if (!session.cancelled) complete(recognizer.getResult(stream).text.trim())
                }
            } catch (_: Exception) {
                if (!session.cancelled) failed("unavailable")
                session.cancel()
            } catch (_: LinkageError) {
                if (!session.cancelled) failed("unavailable")
                session.cancel()
            }
        }
        return session
    }

    private fun createModel() = OfflineRecognizer(
        assetManager = app.assets,
        config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
            modelConfig = OfflineModelConfig(
                zipformerCtc = OfflineZipformerCtcModelConfig(model = "$MODEL_ASSET/model.int8.onnx"),
                tokens = "$MODEL_ASSET/tokens.txt",
                numThreads = 2,
                provider = "cpu",
            ),
        ),
    )

    @SuppressLint("MissingPermission") // The activity checks RECORD_AUDIO before starting a session.
    private fun record(session: Recording, listening: () -> Unit, level: (Float) -> Unit) {
        if (session.releasedAtNanos != null || session.cancelled) return
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, format)
        if (minBuffer <= 0) throw IOException("Unsupported recording format")
        val input = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, channel, format, maxOf(minBuffer, SAMPLE_RATE / 2))
        try {
            if (input.state != AudioRecord.STATE_INITIALIZED) throw IOException("Microphone initialization failed")
            if (session.releasedAtNanos != null || session.cancelled) return
            input.startRecording()
            if (input.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw IOException("Microphone did not start")
            listening()
            val pcm = ShortArray(SAMPLE_RATE / 20)
            val deadline = SystemClock.elapsedRealtime() + 60_000
            var meterSamples = 0
            var meterEnergy = 0.0
            var framesRead = 0L
            var firstDeliveryNanos: Long? = null
            var firstDeliveryFrames = 0L
            var boundary: SpeechReleaseBoundary? = null
            while (!session.cancelled && SystemClock.elapsedRealtime() < deadline) {
                val count = input.read(pcm, 0, pcm.size, AudioRecord.READ_NON_BLOCKING)
                if (count < 0) throw IOException("Microphone read failed")
                val now = System.nanoTime()
                val release = session.releasedAtNanos
                if (release != null && boundary == null) {
                    val timestamp = AudioTimestamp()
                    val hasTimestamp = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N &&
                        input.getTimestamp(timestamp, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS &&
                        timestamp.nanoTime > 0
                    boundary = SpeechReleaseBoundary(
                        release,
                        if (hasTimestamp) timestamp.nanoTime else firstDeliveryNanos,
                        if (hasTimestamp) timestamp.framePosition else firstDeliveryFrames,
                        SAMPLE_RATE,
                    )
                }
                val accepted = boundary?.accepted(framesRead, count) ?: count
                if (accepted > 0) session.frames.offer(pcm.copyOf(accepted))
                framesRead += accepted
                if (count > 0 && firstDeliveryNanos == null) {
                    firstDeliveryNanos = now
                    firstDeliveryFrames = framesRead
                }
                if (boundary?.finished(framesRead, count, now) == true) break
                if (count == 0) {
                    SystemClock.sleep(10)
                    continue
                }
                for (i in 0 until accepted) {
                    val sample = pcm[i] / 32768.0
                    meterEnergy += sample * sample
                }
                meterSamples += accepted
                if (meterSamples >= SAMPLE_RATE / 10) {
                    val rms = sqrt(meterEnergy / meterSamples)
                    val db = 20 * log10(rms.coerceAtLeast(0.000001))
                    level(((db + 58) / 48).coerceIn(0.0, 1.0).toFloat())
                    meterSamples = 0
                    meterEnergy = 0.0
                }
            }
        } finally {
            try {
                if (input.recordingState == AudioRecord.RECORDSTATE_RECORDING) input.stop()
            } finally {
                input.release()
            }
        }
    }

    fun releaseModel() = decoderWorker.execute {
        model?.release()
        model = null
    }

    private companion object {
        const val MODEL_ASSET = "sherpa-onnx-zipformer-ctc-small-zh-int8-2025-07-16"
        const val SAMPLE_RATE = 16000
        val END = ShortArray(0)
        val audioWorker = Executors.newSingleThreadExecutor()
        val decoderWorker = Executors.newSingleThreadExecutor()
    }
}
