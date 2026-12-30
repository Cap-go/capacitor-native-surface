package app.capgo.nativesurface.core

import android.content.Context
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

class NativeSurfaceSession(
    val config: NativeSurfaceConfig,
    private val producer: NativeSurfaceProducer,
    private val server: LocalWebSocketServer
) {
    private val encoder = H264MediaCodecEncoder()
    private val stopping = AtomicBoolean(false)
    private val sentConfig = AtomicBoolean(false)

    private val feedback = if (producer is DemoShaderProducer && config.options["frameFeedback"] == "1") FramePacer() else null

    fun start() {
        if (producer is DemoShaderProducer) {
            producer.pacer = feedback
            producer.onRecovery = encoder::requestKeyFrame
        }
        encoder.onEncodedFrame = { frame -> handleEncodedFrame(frame) }
        val inputSurface = encoder.start(
            width = config.alignedWidth,
            height = config.codedHeight,
            fps = config.fps,
            bitrate = config.bitrate
        )
        producer.start(config, inputSurface) {
            encoder.markFrameSubmitted()
        }
    }

    fun stop() {
        if (stopping.compareAndSet(false, true)) {
            val released = AtomicBoolean(false)
            val releaseOnce = Runnable {
                if (released.compareAndSet(false, true)) {
                    encoder.stop()
                }
            }
            producer.stop(releaseOnce)
        }
    }

    private val clients = mutableSetOf<LocalWebSocketServer.ClientConnection>()

    fun handleClientConnected(client: LocalWebSocketServer.ClientConnection) {
        encoder.currentConfig()?.let { (avcC, codec) ->
            val packet = SurfaceWire.encodeConfigPacket(
                codec = codec,
                width = config.alignedWidth,
                height = config.alignedHeight,
                stackedAlpha = config.stackedAlpha,
                avcC = avcC
            )
            client.sendBinary(packet)
        }
        encoder.requestKeyFrame()
        synchronized(clients) {
            clients.add(client)
            feedback?.connect()
        }
    }

    fun handleClientDisconnected(client: LocalWebSocketServer.ClientConnection) {
        synchronized(clients) {
            if (clients.remove(client) && clients.isEmpty()) feedback?.disconnect()
        }
    }

    fun handleInput(event: SurfaceInputEvent) {
        if (event.type == SurfaceWire.INPUT_FRAME_DRAWN) {
            feedback?.drawn(event.clientSeq, System.nanoTime())
        } else if (event.type == SurfaceWire.INPUT_REQUEST_KEYFRAME) {
            encoder.requestKeyFrame()
        } else {
            producer.handleInput(event)
        }
    }

    fun handleCommand(command: String, payload: Map<String, String>): Map<String, Any>? {
        return producer.handleCommand(command, payload)
    }

    private fun handleEncodedFrame(frame: H264MediaCodecEncoder.EncodedFrame) {
        if (frame.isKeyFrame && frame.avcC != null && frame.codecString != null) {
            val first = sentConfig.compareAndSet(false, true)
            if (first || frame.frameSeq % 60 == 1) {
                val cfgPacket = SurfaceWire.encodeConfigPacket(
                    codec = frame.codecString,
                    width = config.alignedWidth,
                    height = config.alignedHeight,
                    stackedAlpha = config.stackedAlpha,
                    avcC = frame.avcC
                )
                server.broadcast(config.surfaceId, cfgPacket)
            }
        }

        var flags = 0
        if (frame.isKeyFrame) flags = flags or SurfaceWire.FLAG_KEY_FRAME
        if (config.stackedAlpha) flags = flags or SurfaceWire.FLAG_STACKED_ALPHA

        val packet = SurfaceWire.encodeFramePacket(
            type = SurfaceWire.MSG_VIDEO_CHUNK,
            flags = flags,
            width = config.alignedWidth,
            height = config.alignedHeight,
            encodeTimeUs = frame.encodeTimeUs,
            frameSeq = frame.frameSeq,
            timestampMs = frame.presentationTimeMs,
            payload = frame.data
        )
        feedback?.encoded(frame.presentationTimeMs)
        server.broadcast(config.surfaceId, packet)
    }
}

object NativeSurfaceManager {
    private val server = LocalWebSocketServer()
    private val sessions = ConcurrentHashMap<String, NativeSurfaceSession>()
    private val initialized = AtomicBoolean(false)
    @Volatile
    private var appContext: Context? = null

    init {
        server.onClientConnected = { surfaceId, client ->
            sessions[surfaceId]?.handleClientConnected(client)
        }
        server.onClientDisconnected = { surfaceId, client ->
            sessions[surfaceId]?.handleClientDisconnected(client)
        }
        server.onInputEvent = { surfaceId, event ->
            sessions[surfaceId]?.handleInput(event)
        }
    }

    @JvmStatic
    fun setApplicationContext(context: Context) {
        appContext = context.applicationContext
    }

    @JvmStatic
    fun getApplicationContext(): Context? = appContext

    @JvmStatic
    @Synchronized
    fun ensureBuiltinsRegistered() {
        if (initialized.compareAndSet(false, true)) {
            NativeSurfaceRegistry.registerProducer("demo-metal") { DemoShaderProducer() }
            NativeSurfaceRegistry.registerProducer("native-view-canvas") { AndroidViewSurfaceProducer() }
        }
    }

    @JvmStatic
    fun ensureTransportRunning(): Pair<Int, String> {
        ensureBuiltinsRegistered()
        val port = server.start()
        return port to server.authToken
    }

    @JvmStatic
    fun startSurface(producerType: String, config: NativeSurfaceConfig): Pair<Int, String> {
        val transport = ensureTransportRunning()
        val producer = NativeSurfaceRegistry.makeProducer(producerType)
            ?: throw IllegalArgumentException("Unknown NativeSurfaceProducer '$producerType'")

        stopSurface(config.surfaceId)
        val session = NativeSurfaceSession(config, producer, server)
        sessions[config.surfaceId] = session
        try {
            session.start()
        } catch (t: Throwable) {
            sessions.remove(config.surfaceId, session)
            runCatching { session.stop() }
            throw t
        }
        return transport
    }

    @JvmStatic
    fun sendCommand(surfaceId: String, command: String, payload: Map<String, String>): Map<String, Any>? {
        val session = sessions[surfaceId]
            ?: throw IllegalArgumentException("No active surface session for '$surfaceId'")
        return session.handleCommand(command, payload)
    }

    @JvmStatic
    fun stopSurface(surfaceId: String) {
        sessions.remove(surfaceId)?.stop()
    }

    @JvmStatic
    fun stopAll() {
        for (id in sessions.keys.toList()) stopSurface(id)
    }
}
