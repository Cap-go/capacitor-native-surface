package app.capgo.nativesurface

import android.view.Surface
import app.capgo.nativesurface.core.NativeSurfaceConfig
import app.capgo.nativesurface.core.NativeSurfaceProducer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ProducerStopTest {
    private class LegacyProducer(val onStop: () -> Unit) : NativeSurfaceProducer {
        override val producerType = "test"
        override fun start(config: NativeSurfaceConfig, inputSurface: Surface, onFrameSubmitted: () -> Unit) = Unit
        override fun stop() = onStop()
    }

    @Test
    fun legacyStopReleasesEncoderAfterProducer() {
        val events = mutableListOf<String>()
        val producer = LegacyProducer { events.add("stop") }
        producer.stop { events.add("release") }
        assertEquals(listOf("stop", "release"), events)
    }

    @Test
    fun legacyStopStillReleasesOnFailure() {
        var releases = 0
        val producer = LegacyProducer { error("stop failed") }
        assertThrows(IllegalStateException::class.java) { producer.stop { releases++ } }
        assertEquals(1, releases)
    }
}
