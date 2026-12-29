import Foundation
import XCTest
@testable import CapgoNativeSurfaceCore

final class AVCDisplayOrderTests: XCTestCase {
    // Progressive 744×1116 VideoToolbox output, with one reference picture.
    private let config = Data([
        1, 100, 0, 31, 255, 225, 0, 12,
        0x27, 0x64, 0, 0x1f, 0xac, 0x56, 0x80, 0xbc, 0x08, 0xde, 0x5b, 0x40,
        1, 0, 4, 0x28, 0xee, 0x3c, 0xb0
    ])

    func testSignalsZeroReorderingWithoutChangingPPS() {
        let updated = AVCDisplayOrder.signalingNoReordering(config)
        // Checked with FFmpeg trace_headers: max_num_reorder_frames=0, max_dec_frame_buffering=1.
        var expected = config
        expected[7] = 16
        expected.replaceSubrange(19...19, with: [0x80, 0x78, 0x44, 0x23, 0x50])
        XCTAssertEqual(updated, expected)
        XCTAssertEqual(AVCDisplayOrder.signalingNoReordering(updated), updated)
    }

    func testSimulatorWithNALTimingParameters() {
        let simulator = Data([
            1, 66, 224, 32, 255, 225, 0, 21,
            0x27, 0x42, 0xe0, 0x20, 0xa9, 0x18, 0x17, 0x81, 0x1b, 0xcb, 0x78,
            0x0b, 0x50, 0x20, 0x20, 0x23, 0x0a, 0xd7, 0xbd, 0xf0, 0x10,
            1, 0, 4, 0x28, 0xde, 9, 0xc8
        ])
        var expected = simulator
        expected[7] = 24
        expected.replaceSubrange(28...28, with: [0x3c, 0x22, 0x11, 0xb8])
        XCTAssertEqual(AVCDisplayOrder.signalingNoReordering(simulator), expected)
    }

    func testUnsupportedConfigurationsPassThrough() {
        for length in 0...20 {
            let truncated = Data(config.prefix(length))
            XCTAssertEqual(AVCDisplayOrder.signalingNoReordering(truncated), truncated)
        }
        var multiple = config
        multiple[5] = 0xe2
        XCTAssertEqual(AVCDisplayOrder.signalingNoReordering(multiple), multiple)
    }
}
