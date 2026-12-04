package com.soduwork.mobile

/** A recorder can return zero between hardware deliveries even with pre-release audio in flight. */
internal class SpeechReleaseBoundary(
    releaseNanos: Long,
    referenceNanos: Long?,
    referenceFrame: Long,
    sampleRate: Int,
) {
    private val endFrame = referenceNanos?.let {
        referenceFrame + (releaseNanos - it) * sampleRate / 1_000_000_000L
    }
    private val deadlineNanos = releaseNanos + 150_000_000L

    fun accepted(framesRead: Long, count: Int): Int =
        endFrame?.let { (it - framesRead).coerceIn(0L, count.toLong()).toInt() } ?: count

    fun finished(framesRead: Long, count: Int, nowNanos: Long): Boolean {
        if (endFrame != null && framesRead >= endFrame) return true
        return nowNanos >= deadlineNanos || (count == 0 && endFrame == null)
    }
}
