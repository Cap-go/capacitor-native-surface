package app.capgo.nativesurface.core

import android.util.Base64
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Zero-dependency RFC-6455 localhost WebSocket server (`127.0.0.1` ephemeral port, TCP_NODELAY).
 * Uses the exact same subprotocol auth (`cnsf.<token>.<surfaceId>`) as iOS.
 */
class LocalWebSocketServer {
    val authToken: String = generateToken()
    @Volatile var port: Int = 0
        private set

    var onClientConnected: ((surfaceId: String, client: ClientConnection) -> Unit)? = null
    var onClientDisconnected: ((surfaceId: String, client: ClientConnection) -> Unit)? = null
    var onInputEvent: ((surfaceId: String, event: SurfaceInputEvent) -> Unit)? = null

    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val running = AtomicBoolean(false)
    private val clientsBySurface = ConcurrentHashMap<String, CopyOnWriteArrayList<ClientConnection>>()

    class ClientConnection(val surfaceId: String, private val socket: Socket) {
        private val out = BufferedOutputStream(socket.getOutputStream(), 65536)
        private val writeLock = Any()
        private val closed = AtomicBoolean(false)

        fun sendBinary(payload: ByteArray) {
            if (closed.get()) return
            synchronized(writeLock) {
                try {
                    writeFrame(opcode = 0x02, payload = payload)
                } catch (_: Throwable) {
                    close()
                }
            }
        }

        fun sendPong(payload: ByteArray) {
            if (closed.get()) return
            synchronized(writeLock) {
                try {
                    writeFrame(opcode = 0x0A, payload = payload)
                } catch (_: Throwable) {
                    close()
                }
            }
        }

        private fun writeFrame(opcode: Int, payload: ByteArray) {
            out.write(0x80 or (opcode and 0x0F))
            val len = payload.size
            when {
                len < 126 -> out.write(len)
                len <= 65535 -> {
                    out.write(126)
                    out.write((len shr 8) and 0xFF)
                    out.write(len and 0xFF)
                }
                else -> {
                    out.write(127)
                    val l = len.toLong()
                    for (shift in 56 downTo 0 step 8) {
                        out.write(((l ushr shift) and 0xFF).toInt())
                    }
                }
            }
            out.write(payload)
            out.flush()
        }

        fun close() {
            if (closed.compareAndSet(false, true)) {
                try { socket.close() } catch (_: Throwable) {}
            }
        }
    }

    @Synchronized
    fun start(): Int {
        if (running.get() && port != 0) return port
        val ss = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        port = ss.localPort
        running.set(true)

        acceptThread = Thread({
            while (running.get()) {
                val socket = try {
                    ss.accept()
                } catch (_: Throwable) {
                    break
                }
                Thread({ handleClient(socket) }, "CapgoNativeSurface-WSClient").start()
            }
        }, "CapgoNativeSurface-WSAccept").apply {
            isDaemon = true
            start()
        }
        return port
    }

    @Synchronized
    fun stop() {
        running.set(false)
        try { serverSocket?.close() } catch (_: Throwable) {}
        serverSocket = null
        port = 0
        for (list in clientsBySurface.values) {
            for (c in list) c.close()
        }
        clientsBySurface.clear()
    }

    fun broadcast(surfaceId: String, packet: ByteArray) {
        val list = clientsBySurface[surfaceId] ?: return
        for (client in list) {
            client.sendBinary(packet)
        }
    }

    private fun handleClient(socket: Socket) {
        var client: ClientConnection? = null
        try {
            socket.tcpNoDelay = true
            val input = DataInputStream(BufferedInputStream(socket.getInputStream()))
            val headers = mutableMapOf<String, String>()
            val requestLine = readHttpLine(input) ?: return
            if (!requestLine.startsWith("GET ")) return

            while (true) {
                val line = readHttpLine(input) ?: return
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                }
            }

            val wsKey = headers["sec-websocket-key"] ?: return
            val protocolsHeader = headers["sec-websocket-protocol"] ?: ""
            val matched = protocolsHeader
                .split(',')
                .map { it.trim() }
                .firstNotNullOfOrNull { proto -> parseSubprotocol(proto)?.let { proto to it } }

            if (matched == null) {
                socket.getOutputStream().write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n".toByteArray())
                return
            }

            val (matchedProto, surfaceId) = matched
            val acceptKey = computeAcceptKey(wsKey)
            val response = buildString {
                append("HTTP/1.1 101 Switching Protocols\r\n")
                append("Upgrade: websocket\r\n")
                append("Connection: Upgrade\r\n")
                append("Sec-WebSocket-Accept: $acceptKey\r\n")
                append("Sec-WebSocket-Protocol: $matchedProto\r\n\r\n")
            }
            socket.getOutputStream().write(response.toByteArray(Charsets.US_ASCII))
            socket.getOutputStream().flush()

            val conn = ClientConnection(surfaceId, socket)
            client = conn
            clientsBySurface.compute(surfaceId) { _, clients ->
                (clients ?: CopyOnWriteArrayList()).apply { add(conn) }
            }
            onClientConnected?.invoke(surfaceId, conn)

            readFramesLoop(input, conn)
        } catch (_: Throwable) {
        } finally {
            client?.let { conn ->
                clientsBySurface.computeIfPresent(conn.surfaceId) { _, clients ->
                    clients.remove(conn)
                    clients.takeUnless { it.isEmpty() }
                }
                conn.close()
                onClientDisconnected?.invoke(conn.surfaceId, conn)
            } ?: try { socket.close() } catch (_: Throwable) {}
        }
    }

    private fun readFramesLoop(input: DataInputStream, conn: ClientConnection) {
        while (running.get()) {
            val b0 = input.read()
            if (b0 == -1) break
            val b1 = input.read()
            if (b1 == -1) break

            val opcode = b0 and 0x0F
            val masked = (b1 and 0x80) != 0
            var len = (b1 and 0x7F).toLong()
            if (len == 126L) {
                len = input.readUnsignedShort().toLong()
            } else if (len == 127L) {
                len = input.readLong()
            }
            if (len < 0 || len > 4 * 1024 * 1024) break

            val maskKey = if (masked) ByteArray(4).also { input.readFully(it) } else null
            val payload = ByteArray(len.toInt())
            input.readFully(payload)
            if (maskKey != null) {
                for (i in payload.indices) {
                    payload[i] = (payload[i].toInt() xor maskKey[i % 4].toInt()).toByte()
                }
            }

            when (opcode) {
                0x02 -> SurfaceWire.decodeInputEvent(payload)?.let { onInputEvent?.invoke(conn.surfaceId, it) }
                0x08 -> break // Close
                0x09 -> conn.sendPong(payload) // Ping -> Pong
            }
        }
    }

    private fun readHttpLine(input: DataInputStream): String? {
        val sb = StringBuilder()
        var prev = -1
        while (true) {
            val c = input.read()
            if (c == -1) return if (sb.isEmpty()) null else sb.toString()
            if (c == '\n'.code) {
                if (prev == '\r'.code && sb.isNotEmpty()) sb.setLength(sb.length - 1)
                return sb.toString()
            }
            sb.append(c.toChar())
            prev = c
        }
    }

    private fun parseSubprotocol(proto: String): String? {
        val parts = proto.split('.', limit = 3)
        if (parts.size != 3 || parts[0] != "cnsf") return null
        if (parts[1] != authToken) return null
        return parts[2].ifEmpty { null }
    }

    private fun computeAcceptKey(key: String): String {
        val sha1 = MessageDigest.getInstance("SHA-1")
        val digest = sha1.digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII))
        return Base64.encodeToString(digest, Base64.NO_WRAP)
    }

    private fun generateToken(): String {
        val bytes = ByteArray(16)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
