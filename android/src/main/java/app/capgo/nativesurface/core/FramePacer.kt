package app.capgo.nativesurface.core

/**
 * Reserve before drawing, not after encoding. MediaCodec assigns Surface
 * timestamps independently, so bind the wire timestamp when output arrives.
 */
internal class FramePacer {
    enum class Action { WAIT, DRAW, RECOVER }

    private var connected = false
    private var warmed = false
    private var lastProgressNs = 0L
    private var reserved = 0
    private val sent = ArrayList<Int>(3)

    @Synchronized fun connect() {
        connected = true
    }

    @Synchronized fun disconnect() {
        connected = false
        warmed = false
        reserved = 0
        sent.clear()
    }

    @Synchronized fun reserve(nowNs: Long): Action {
        if (!connected) return Action.WAIT
        val limit = if (warmed) 3 else 1
        if (reserved >= limit) {
            val timeout = if (warmed) 250_000_000L else 1_000_000_000L
            if (nowNs - lastProgressNs < timeout) return Action.WAIT
            // Some encoders buffer the first input until more frames arrive.
            // Reopen the window with an independent frame after a stalled draw.
            warmed = true
            sent.clear()
            reserved = 1
            lastProgressNs = nowNs
            return Action.RECOVER
        }
        if (reserved == 0) lastProgressNs = nowNs
        reserved++
        return Action.DRAW
    }

    @Synchronized fun encoded(timestampMs: Double) {
        if (sent.size < reserved) {
            // Match WebCodecs' microsecond conversion and the browser's uint32 ACK.
            val us = Math.round(timestampMs * 1000)
            sent.add(((us + 500) / 1000).toInt())
        }
    }

    @Synchronized fun drawn(timestamp: Int, nowNs: Long) {
        val index = sent.indexOf(timestamp)
        if (index < 0) return
        sent.subList(0, index + 1).clear()
        reserved -= index + 1
        warmed = true
        lastProgressNs = nowNs
    }
}
