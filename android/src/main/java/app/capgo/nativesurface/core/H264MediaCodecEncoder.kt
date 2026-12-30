package app.capgo.nativesurface.core

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.Surface
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Zero-copy hardware H.264 encoder backed by Android MediaCodec Surface input.
 * Converts Annex-B NALUs to AVCC + builds standard `avcC` atom for 100% WebCodecs parity with iOS.
 */
class H264MediaCodecEncoder {
    data class EncodedFrame(
        val isKeyFrame: Boolean,
        val avcC: ByteArray?,
        val codecString: String?,
        val data: ByteArray,
        val encodeTimeUs: Int,
        val presentationTimeMs: Double,
        val frameSeq: Int
    )

    var onEncodedFrame: ((EncodedFrame) -> Unit)? = null

    @Volatile private var codec: MediaCodec? = null
    private var inputSurface: Surface? = null
    private var drainThread: Thread? = null
    private val running = AtomicBoolean(false)
    private val frameSeq = AtomicInteger(0)

    @Volatile private var lastAvcC: ByteArray? = null
    @Volatile private var lastCodecString: String? = null
    @Volatile private var lastSubmitNanos: Long = 0L

    fun start(width: Int, height: Int, fps: Int, bitrate: Int): Surface {
        stop()

        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            setInteger(MediaFormat.KEY_PRIORITY, 0) // Real-time priority
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                setInteger(MediaFormat.KEY_LATENCY, 0)
            }
        }

        val mc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        this.codec = mc
        mc.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val surface = mc.createInputSurface()
        this.inputSurface = surface
        mc.start()
        this.running.set(true)
        this.frameSeq.set(0)
        this.lastAvcC = null
        this.lastCodecString = null

        val thread = Thread({ drainLoop(mc) }, "CapgoNativeSurface-Encoder")
        thread.priority = Thread.MAX_PRIORITY
        thread.start()
        this.drainThread = thread

        return surface
    }

    fun markFrameSubmitted() {
        lastSubmitNanos = SystemClock.elapsedRealtimeNanos()
    }

    fun requestKeyFrame() {
        val mc = codec ?: return
        try {
            val params = Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }
            mc.setParameters(params)
        } catch (_: Throwable) {
        }
    }

    fun currentConfig(): Pair<ByteArray, String>? {
        val avcC = lastAvcC ?: return null
        val codecStr = lastCodecString ?: return null
        return avcC to codecStr
    }

    fun stop() {
        running.set(false)
        try {
            drainThread?.interrupt()
            drainThread?.join(500)
        } catch (_: Throwable) {
        }
        drainThread = null
        try {
            codec?.stop()
        } catch (_: Throwable) {
        }
        try {
            codec?.release()
        } catch (_: Throwable) {
        }
        codec = null
        try {
            inputSurface?.release()
        } catch (_: Throwable) {
        }
        inputSurface = null
    }

    private fun drainLoop(mc: MediaCodec) {
        val info = MediaCodec.BufferInfo()
        while (running.get()) {
            val outIndex = try {
                mc.dequeueOutputBuffer(info, 10_000)
            } catch (_: Throwable) {
                break
            }

            if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                extractAvcCFromFormat(mc.outputFormat)
                continue
            }
            if (outIndex < 0) continue

            try {
                val outBuf = mc.getOutputBuffer(outIndex) ?: continue
                if (info.size <= 0) continue
                outBuf.position(info.offset)
                outBuf.limit(info.offset + info.size)
                val raw = ByteArray(info.size)
                outBuf.get(raw)

                if ((info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                    parseAnnexBConfig(raw)
                    continue
                }

                val avccData = annexBToAvcc(raw)
                if (avccData.isEmpty()) continue

                val isKey = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0
                val nowNanos = SystemClock.elapsedRealtimeNanos()
                val elapsedUs = if (lastSubmitNanos > 0) ((nowNanos - lastSubmitNanos) / 1000L).toInt().coerceIn(0, 65535) else 0
                val seq = frameSeq.incrementAndGet()

                onEncodedFrame?.invoke(
                    EncodedFrame(
                        isKeyFrame = isKey,
                        avcC = if (isKey) lastAvcC else null,
                        codecString = if (isKey) lastCodecString else null,
                        data = avccData,
                        encodeTimeUs = elapsedUs,
                        presentationTimeMs = nowNanos / 1_000_000.0,
                        frameSeq = seq
                    )
                )
            } finally {
                try {
                    mc.releaseOutputBuffer(outIndex, false)
                } catch (_: Throwable) {
                }
            }
        }
    }

    private fun extractAvcCFromFormat(format: MediaFormat) {
        val csd0 = format.getByteBuffer("csd-0")
        val csd1 = format.getByteBuffer("csd-1")
        if (csd0 != null && csd1 != null) {
            val sps = stripStartCode(toByteArray(csd0))
            val pps = stripStartCode(toByteArray(csd1))
            if (sps.size >= 4 && pps.isNotEmpty()) {
                val built = buildAvcC(sps, pps)
                lastAvcC = built.first
                lastCodecString = built.second
            }
        }
    }

    private fun parseAnnexBConfig(data: ByteArray) {
        val nalus = splitAnnexBNalus(data)
        var sps: ByteArray? = null
        var pps: ByteArray? = null
        for (nalu in nalus) {
            if (nalu.isEmpty()) continue
            val naluType = nalu[0].toInt() and 0x1F
            if (naluType == 7) sps = nalu
            else if (naluType == 8) pps = nalu
        }
        if (sps != null && sps.size >= 4 && pps != null && pps.isNotEmpty()) {
            val built = buildAvcC(sps, pps)
            lastAvcC = built.first
            lastCodecString = built.second
        }
    }

    companion object {
        fun buildAvcC(sps: ByteArray, pps: ByteArray): Pair<ByteArray, String> {
            val out = ByteArrayOutputStream()
            out.write(1) // configurationVersion
            out.write(sps[1].toInt() and 0xFF) // AVCProfileIndication
            out.write(sps[2].toInt() and 0xFF) // profile_compatibility
            out.write(sps[3].toInt() and 0xFF) // AVCLevelIndication
            out.write(0xFF) // lengthSizeMinusOne = 3 (4-byte lengths)
            out.write(0xE1) // numOfSequenceParameterSets = 1
            out.write((sps.size shr 8) and 0xFF)
            out.write(sps.size and 0xFF)
            out.write(sps)
            out.write(1) // numOfPictureParameterSets = 1
            out.write((pps.size shr 8) and 0xFF)
            out.write(pps.size and 0xFF)
            out.write(pps)
            val codec = String.format(
                "avc1.%02X%02X%02X",
                sps[1].toInt() and 0xFF,
                sps[2].toInt() and 0xFF,
                sps[3].toInt() and 0xFF
            )
            return out.toByteArray() to codec
        }

        fun annexBToAvcc(annexB: ByteArray): ByteArray {
            val nalus = splitAnnexBNalus(annexB)
            if (nalus.isEmpty()) return ByteArray(0)
            var total = 0
            for (n in nalus) {
                val naluType = n[0].toInt() and 0x1F
                if (naluType == 7 || naluType == 8) continue
                total += 4 + n.size
            }
            if (total == 0) return ByteArray(0)
            val out = ByteBuffer.allocate(total).order(ByteOrder.BIG_ENDIAN)
            for (n in nalus) {
                val naluType = n[0].toInt() and 0x1F
                if (naluType == 7 || naluType == 8) continue
                out.putInt(n.size)
                out.put(n)
            }
            return out.array()
        }

        fun splitAnnexBNalus(data: ByteArray): List<ByteArray> {
            val result = mutableListOf<ByteArray>()
            var i = 0
            var naluStart = -1
            while (i < data.size) {
                val scLen = startCodeLength(data, i)
                if (scLen > 0) {
                    if (naluStart >= 0 && i > naluStart) {
                        result.add(data.copyOfRange(naluStart, i))
                    }
                    i += scLen
                    naluStart = i
                } else {
                    i++
                }
            }
            if (naluStart >= 0 && data.size > naluStart) {
                result.add(data.copyOfRange(naluStart, data.size))
            }
            return result
        }

        private fun startCodeLength(data: ByteArray, idx: Int): Int {
            if (idx + 3 < data.size && data[idx].toInt() == 0 && data[idx + 1].toInt() == 0 && data[idx + 2].toInt() == 0 && data[idx + 3].toInt() == 1) return 4
            if (idx + 2 < data.size && data[idx].toInt() == 0 && data[idx + 1].toInt() == 0 && data[idx + 2].toInt() == 1) return 3
            return 0
        }

        private fun stripStartCode(data: ByteArray): ByteArray {
            val sc = startCodeLength(data, 0)
            return if (sc > 0) data.copyOfRange(sc, data.size) else data
        }

        private fun toByteArray(buf: ByteBuffer): ByteArray {
            val dup = buf.duplicate()
            dup.rewind()
            val arr = ByteArray(dup.remaining())
            dup.get(arr)
            return arr
        }
    }
}
