package app.capgo.nativesurface

import app.capgo.nativesurface.core.FramePacer
import app.capgo.nativesurface.core.FramePacer.Action.*
import org.junit.Assert.assertEquals
import org.junit.Test

class FramePacerTest {
    @Test fun startupAndReconnectWaitForFirstDraw() {
        val p = FramePacer()
        assertEquals(WAIT, p.reserve(0))
        p.connect()
        assertEquals(DRAW, p.reserve(1))
        p.encoded(10.0)
        assertEquals(WAIT, p.reserve(2))
        p.disconnect()
        assertEquals(WAIT, p.reserve(3))
        p.connect()
        p.drawn(10, 4)
        assertEquals(DRAW, p.reserve(5))
        assertEquals(WAIT, p.reserve(6))
    }

    @Test fun cumulativeDrawReleasesOnlyAcknowledgedReservations() {
        val p = FramePacer()
        p.connect()
        assertEquals(DRAW, p.reserve(0))
        p.encoded(4294967295.4999)
        p.drawn(0, 1)
        repeat(3) { assertEquals(DRAW, p.reserve(2)) }
        assertEquals(WAIT, p.reserve(3))
        p.encoded(20.0)
        p.encoded(40.0)
        p.drawn(40, 4)
        p.drawn(20, 5)
        assertEquals(DRAW, p.reserve(6))
        assertEquals(DRAW, p.reserve(7))
        assertEquals(WAIT, p.reserve(8))
    }

    @Test fun stalledEncoderAndLostFeedbackRecover() {
        val p = FramePacer()
        p.connect()
        assertEquals(DRAW, p.reserve(0))
        assertEquals(WAIT, p.reserve(999_999_999))
        assertEquals(RECOVER, p.reserve(1_000_000_000))
        repeat(2) { assertEquals(DRAW, p.reserve(1_010_000_000)) }
        assertEquals(WAIT, p.reserve(1_249_999_999))
        assertEquals(RECOVER, p.reserve(1_250_000_000))
    }
}
