import XCTest
@testable import CapgoNativeSurfaceCore

final class SurfaceWireTests: XCTestCase {
    func testEncodeAndDecodeFrameHeader() {
        let payload = Data([0x00, 0x00, 0x00, 0x02, 0x65, 0x88])
        let packet = SurfaceWire.encodeFramePacket(
            type: .videoChunk,
            flags: [.keyFrame, .stackedAlpha],
            width: 640,
            height: 480,
            encodeTimeUs: 1450,
            frameSeq: 42,
            timestampMs: 12345.5,
            payload: payload
        )

        XCTAssertEqual(packet.count, SurfaceWire.headerSize + payload.count)
        let magic = packet.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 0, as: UInt32.self).littleEndian }
        XCTAssertEqual(magic, SurfaceWire.magic)
        XCTAssertEqual(packet[4], SurfaceWire.MessageType.videoChunk.rawValue)
        XCTAssertEqual(packet[5], SurfaceWire.FrameFlags([.keyFrame, .stackedAlpha]).rawValue)
        let seq = packet.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian }
        XCTAssertEqual(seq, 42)
    }

    func testDecodeInputEvent() {
        var bytes = Data(count: SurfaceWire.inputEventSize)
        bytes[0] = SurfaceWire.InputEventType.pointerMove.rawValue
        bytes[1] = 3
        let xBits = Float(0.75).bitPattern.littleEndian
        let yBits = Float(0.25).bitPattern.littleEndian
        withUnsafeBytes(of: xBits) { bytes.replaceSubrange(4..<8, with: $0) }
        withUnsafeBytes(of: yBits) { bytes.replaceSubrange(8..<12, with: $0) }

        let event = SurfaceWire.decodeInputEvent(bytes)
        XCTAssertNotNil(event)
        XCTAssertEqual(event?.type, .pointerMove)
        XCTAssertEqual(event?.pointerId, 3)
        XCTAssertEqual(event?.x ?? -1, 0.75, accuracy: 0.0001)
        XCTAssertEqual(event?.y ?? -1, 0.25, accuracy: 0.0001)
    }
}
