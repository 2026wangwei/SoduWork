package com.soduwork.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechReleaseBoundaryTest {
    private val release = 1_000_000_000L
    private val rate = 16_000

    @Test fun acceptsOnlyTheCapturedPartOfADelayedPacket() {
        val boundary = SpeechReleaseBoundary(release, release - 20_000_000L, 15_680L, rate)
        assertFalse(boundary.finished(15_680, 0, release + 1_000_000))
        assertEquals(320, boundary.accepted(15_680, 800))
        assertTrue(boundary.finished(16_000, 800, release + 30_000_000))
        assertEquals(0, boundary.accepted(16_000, 800))
    }

    @Test fun supportsAClockPositionDeliveredAfterRelease() {
        val boundary = SpeechReleaseBoundary(release, release + 10_000_000L, 16_160L, rate)
        assertEquals(160, boundary.accepted(15_840, 320))
    }

    @Test fun boundsTheWaitIfAHardwareDeliveryNeverArrives() {
        val boundary = SpeechReleaseBoundary(release, release - 20_000_000L, 15_680L, rate)
        assertTrue(boundary.finished(15_680, 0, release + 150_000_000))
        assertTrue(boundary.finished(15_681, 1, release + 150_000_000))
    }

    @Test fun drainsWhatIsAlreadyAvailableWithoutATimingReference() {
        val boundary = SpeechReleaseBoundary(release, null, 0, rate)
        assertEquals(80, boundary.accepted(0, 80))
        assertFalse(boundary.finished(80, 80, release + 1_000_000))
        assertTrue(boundary.finished(80, 0, release + 2_000_000))
    }
}
