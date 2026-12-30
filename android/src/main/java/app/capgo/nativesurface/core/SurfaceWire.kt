package app.capgo.nativesurface.core

import android.content.Context
import android.os.SystemClock
import android.view.Surface
import android.view.View
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap

object SurfaceWire {
    const val MAGIC: Int = 0x434E5346 // "CNSF"
    const val HEADER_SIZE: Int = 24
    const val INPUT_EVENT_SIZE: Int = 24

    const val MSG_CONFIG: Byte = 1
    const val MSG_VIDEO_CHUNK: Byte = 2
    const val MSG_RAW_RGBA: Byte = 3
    const val MSG_METRICS: Byte = 4

    const val FLAG_KEY_FRAME: Int = 1 shl 0
    const val FLAG_STACKED_ALPHA: Int = 1 shl 1
    const val FLAG_ANNEX_B: Int = 1 shl 2

    const val INPUT_POINTER_DOWN: Int = 1
    const val INPUT_POINTER_MOVE: Int = 2
    const val INPUT_POINTER_UP: Int = 3
    const val INPUT_POINTER_CANCEL: Int = 4
    const val INPUT_PINCH: Int = 5
    const val INPUT_RESIZE: Int = 6
    const val INPUT_REQUEST_KEYFRAME: Int = 7
    const val INPUT_SET_PARAMS: Int = 8
    const val INPUT_FRAME_DRAWN: Int = 9

    fun encodeFramePacket(
        type: Byte,
        flags: Int,
        width: Int,
        height: Int,
        encodeTimeUs: Int,
        frameSeq: Int,
        timestampMs: Double,
        payload: ByteArray
    ): ByteArray {
        val buf = ByteBuffer.allocate(HEADER_SIZE + payload.size).order(ByteOrder.LITTLE_ENDIAN)
        buf.putInt(MAGIC)
        buf.put(type)
        buf.put(flags.toByte())
        buf.putShort(width.coerceIn(0, 65535).toShort())
        buf.putShort(height.coerceIn(0, 65535).toShort())
        buf.putShort(encodeTimeUs.coerceIn(0, 65535).toShort())
        buf.putInt(frameSeq)
        buf.putDouble(timestampMs)
        buf.put(payload)
        return buf.array()
    }

    fun encodeConfigPacket(
        codec: String,
        width: Int,
        height: Int,
        stackedAlpha: Boolean,
        avcC: ByteArray
    ): ByteArray {
        val codecBytes = codec.toByteArray(Charsets.UTF_8)
        val payload = ByteBuffer.allocate(2 + codecBytes.size + avcC.size).order(ByteOrder.LITTLE_ENDIAN)
        payload.putShort(codecBytes.size.toShort())
        payload.put(codecBytes)
        payload.put(avcC)

        var flags = FLAG_KEY_FRAME
        if (stackedAlpha) flags = flags or FLAG_STACKED_ALPHA

        return encodeFramePacket(
            type = MSG_CONFIG,
            flags = flags,
            width = width,
            height = height,
            encodeTimeUs = 0,
            frameSeq = 0,
            timestampMs = SystemClock.elapsedRealtimeNanos() / 1_000_000.0,
            payload = payload.array()
        )
    }

    fun decodeInputEvent(data: ByteArray): SurfaceInputEvent? {
        if (data.size < INPUT_EVENT_SIZE) return null
        val buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val type = buf.get().toInt() and 0xFF
        val pointerId = buf.get().toInt() and 0xFF
        val flags = buf.short.toInt() and 0xFFFF
        val x = buf.float
        val y = buf.float
        val p1 = buf.float
        val p2 = buf.float
        val seq = buf.int
        return SurfaceInputEvent(type, pointerId, flags, x, y, p1, p2, seq)
    }
}

data class SurfaceInputEvent(
    val type: Int,
    val pointerId: Int,
    val flags: Int,
    val x: Float,
    val y: Float,
    val param1: Float,
    val param2: Float,
    val clientSeq: Int
)

data class NativeSurfaceConfig(
    val surfaceId: String,
    val width: Int = 640,
    val height: Int = 480,
    val fps: Int = 60,
    val bitrate: Int = 10_000_000,
    val stackedAlpha: Boolean = false,
    val options: Map<String, String> = emptyMap()
) {
    val alignedWidth: Int get() = (width / 2 * 2).coerceAtLeast(64)
    val alignedHeight: Int get() = (height / 2 * 2).coerceAtLeast(64)
    val codedHeight: Int get() = if (stackedAlpha) alignedHeight * 2 else alignedHeight
}

/**
 * Java-friendly factory interface for registering custom producers without Kotlin Function0 syntax.
 */
fun interface NativeSurfaceProducerFactory {
    fun create(): NativeSurfaceProducer
}

/**
 * Implement in any Android Capacitor plugin (Camera2, OpenGL ES, Vulkan, Filament, MapLibre)
 * to draw directly into the hardware MediaCodec input Surface (zero-copy GPU -> WebCodecs).
 */
interface NativeSurfaceProducer {
    val producerType: String
    fun start(config: NativeSurfaceConfig, inputSurface: Surface, onFrameSubmitted: () -> Unit)
    fun stop()

    /**
     * Producers that drain asynchronously may override this overload. Call releaseEncoder
     * exactly once, only after the last writer has stopped using the input surface.
     */
    fun stop(releaseEncoder: Runnable) {
        try {
            stop()
        } finally {
            releaseEncoder.run()
        }
    }

    fun handleInput(event: SurfaceInputEvent) {}
    fun handleCommand(command: String, payload: Map<String, String>): Map<String, Any>? = null
}

/**
 * Mode B provider for closed-source Android SDK views (AdMob, MapView, DRM video).
 */
interface NativeViewProvider {
    val viewType: String
    fun createView(context: Context, surfaceId: String, options: Map<String, String>): View
    fun destroyView(surfaceId: String, view: View) {}
}

object NativeSurfaceRegistry {
    private val producerFactories = ConcurrentHashMap<String, () -> NativeSurfaceProducer>()
    private val viewProviders = ConcurrentHashMap<String, NativeViewProvider>()

    @JvmStatic
    fun registerProducer(type: String, factory: () -> NativeSurfaceProducer) {
        producerFactories[type] = factory
    }

    @JvmStatic
    fun registerProducer(type: String, factory: NativeSurfaceProducerFactory) {
        producerFactories[type] = { factory.create() }
    }

    @JvmStatic
    fun makeProducer(type: String): NativeSurfaceProducer? = producerFactories[type]?.invoke()

    @JvmStatic
    fun registeredProducerTypes(): List<String> = producerFactories.keys.sorted()

    @JvmStatic
    fun registerViewProvider(provider: NativeViewProvider) {
        viewProviders[provider.viewType] = provider
    }

    @JvmStatic
    fun viewProvider(type: String): NativeViewProvider? = viewProviders[type]

    @JvmStatic
    fun registeredViewProviderTypes(): List<String> = viewProviders.keys.sorted()
}
