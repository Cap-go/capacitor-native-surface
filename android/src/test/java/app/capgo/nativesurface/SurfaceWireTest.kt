package app.capgo.nativesurface

import app.capgo.nativesurface.core.H264MediaCodecEncoder
import app.capgo.nativesurface.core.SurfaceWire
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class SurfaceWireTest {
    @Test
    fun encodesFrameHeaderAndPayload() {
        val payload = byteArrayOf(0x00, 0x00, 0x00, 0x02, 0x65, 0x88.toByte())
        val packet = SurfaceWire.encodeFramePacket(
            type = SurfaceWire.MSG_VIDEO_CHUNK,
            flags = SurfaceWire.FLAG_KEY_FRAME or SurfaceWire.FLAG_STACKED_ALPHA,
            width = 640,
            height = 480,
            encodeTimeUs = 1200,
            frameSeq = 7,
            timestampMs = 42.25,
            payload = payload
        )
        assertEquals(SurfaceWire.HEADER_SIZE + payload.size, packet.size)
        val buf = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(SurfaceWire.MAGIC, buf.int)
        assertEquals(SurfaceWire.MSG_VIDEO_CHUNK, buf.get())
        assertEquals((SurfaceWire.FLAG_KEY_FRAME or SurfaceWire.FLAG_STACKED_ALPHA).toByte(), buf.get())
        assertEquals(640.toShort(), buf.short)
        assertEquals(480.toShort(), buf.short)
        assertEquals(1200.toShort(), buf.short)
        assertEquals(7, buf.int)
        assertEquals(42.25, buf.double, 0.0001)
    }

    @Test
    fun convertsAnnexBToAvccAndBuildsAvcC() {
        val sps = byteArrayOf(0x67, 0x4D, 0x00, 0x1F, 0xAA.toByte())
        val pps = byteArrayOf(0x68, 0xEE.toByte(), 0x3C)
        val (avcC, codec) = H264MediaCodecEncoder.buildAvcC(sps, pps)
        assertEquals("avc1.4D001F", codec)
        assertEquals(1, avcC[0].toInt())

        val annexB = byteArrayOf(0, 0, 0, 1, 0x65, 0x11, 0x22)
        val avcc = H264MediaCodecEncoder.annexBToAvcc(annexB)
        assertArrayEquals(byteArrayOf(0, 0, 0, 3, 0x65, 0x11, 0x22), avcc)
    }

    @Test
    fun decodesInputEvent() {
        val buf = ByteBuffer.allocate(SurfaceWire.INPUT_EVENT_SIZE).order(ByteOrder.LITTLE_ENDIAN)
        buf.put(SurfaceWire.INPUT_POINTER_DOWN.toByte())
        buf.put(2.toByte())
        buf.putShort(0)
        buf.putFloat(0.25f)
        buf.putFloat(0.75f)
        buf.putFloat(1.5f)
        buf.putFloat(2.0f)
        buf.putInt(99)

        val ev = SurfaceWire.decodeInputEvent(buf.array())
        assertNotNull(ev)
        assertEquals(SurfaceWire.INPUT_POINTER_DOWN, ev!!.type)
        assertEquals(2, ev.pointerId)
        assertEquals(0.25f, ev.x, 0.0001f)
        assertEquals(0.75f, ev.y, 0.0001f)
        assertEquals(99, ev.clientSeq)
    }
}
