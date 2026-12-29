import CoreVideo
import Foundation
import UIKit

// MARK: - Binary Wire Protocol (CNSF = 0x434E5346)

public enum SurfaceWire {
    public static let magic: UInt32 = 0x434E5346 // "CNSF"
    public static let headerSize = 24
    public static let inputEventSize = 24

    public enum MessageType: UInt8 {
        case config = 1
        case videoChunk = 2
        case rawRGBA = 3
        case metrics = 4
    }

    public struct FrameFlags: OptionSet, Sendable {
        public let rawValue: UInt8
        public init(rawValue: UInt8) { self.rawValue = rawValue }

        public static let keyFrame = FrameFlags(rawValue: 1 << 0)
        public static let stackedAlpha = FrameFlags(rawValue: 1 << 1)
        public static let annexB = FrameFlags(rawValue: 1 << 2)
    }

    public enum InputEventType: UInt8, Sendable {
        case pointerDown = 1
        case pointerMove = 2
        case pointerUp = 3
        case pointerCancel = 4
        case pinch = 5
        case resize = 6
        case requestKeyFrame = 7
        case setParams = 8
        case frameDrawn = 9 // clientSeq carries presentation milliseconds modulo 2^32
    }

    public static func encodeFramePacket(
        type: MessageType,
        flags: FrameFlags,
        width: UInt16,
        height: UInt16,
        encodeTimeUs: UInt16,
        frameSeq: UInt32,
        timestampMs: Double,
        payload: Data
    ) -> Data {
        var packet = Data(capacity: headerSize + payload.count)
        appendLE(&packet, magic)
        packet.append(type.rawValue)
        packet.append(flags.rawValue)
        appendLE(&packet, width)
        appendLE(&packet, height)
        appendLE(&packet, encodeTimeUs)
        appendLE(&packet, frameSeq)
        appendLE(&packet, timestampMs.bitPattern)
        packet.append(payload)
        return packet
    }

    public static func encodeConfigPacket(
        codec: String,
        width: UInt16,
        height: UInt16,
        stackedAlpha: Bool,
        avcC: Data
    ) -> Data {
        let codecBytes = Data(codec.utf8)
        var payload = Data(capacity: 2 + codecBytes.count + avcC.count)
        let codecLen = UInt16(codecBytes.count)
        appendLE(&payload, codecLen)
        payload.append(codecBytes)
        payload.append(avcC)

        var flags: FrameFlags = [.keyFrame]
        if stackedAlpha {
            flags.insert(.stackedAlpha)
        }

        return encodeFramePacket(
            type: .config,
            flags: flags,
            width: width,
            height: height,
            encodeTimeUs: 0,
            frameSeq: 0,
            timestampMs: CACurrentMediaTime() * 1000.0,
            payload: payload
        )
    }

    public static func decodeInputEvent(_ data: Data) -> SurfaceInputEvent? {
        guard data.count >= inputEventSize else { return nil }
        return data.withUnsafeBytes { raw -> SurfaceInputEvent? in
            let typeRaw = raw.load(fromByteOffset: 0, as: UInt8.self)
            guard let eventType = InputEventType(rawValue: typeRaw) else { return nil }
            let pointerId = raw.load(fromByteOffset: 1, as: UInt8.self)
            let flags = raw.loadUnaligned(fromByteOffset: 2, as: UInt16.self).littleEndian
            let xBits = raw.loadUnaligned(fromByteOffset: 4, as: UInt32.self).littleEndian
            let yBits = raw.loadUnaligned(fromByteOffset: 8, as: UInt32.self).littleEndian
            let p1Bits = raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian
            let p2Bits = raw.loadUnaligned(fromByteOffset: 16, as: UInt32.self).littleEndian
            let seq = raw.loadUnaligned(fromByteOffset: 20, as: UInt32.self).littleEndian

            return SurfaceInputEvent(
                type: eventType,
                pointerId: pointerId,
                flags: flags,
                x: Float(bitPattern: xBits),
                y: Float(bitPattern: yBits),
                param1: Float(bitPattern: p1Bits),
                param2: Float(bitPattern: p2Bits),
                clientSeq: seq
            )
        }
    }

    private static func appendLE<T: FixedWidthInteger>(_ data: inout Data, _ value: T) {
        var le = value.littleEndian
        withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }
}

public struct SurfaceInputEvent: Sendable {
    public let type: SurfaceWire.InputEventType
    public let pointerId: UInt8
    public let flags: UInt16
    public let x: Float
    public let y: Float
    public let param1: Float
    public let param2: Float
    public let clientSeq: UInt32
}

// MARK: - Surface Configuration & Producer Protocol

public struct NativeSurfaceConfig: Sendable {
    public let surfaceId: String
    public let width: Int
    public let height: Int
    public let fps: Int
    public let bitrate: Int
    public let stackedAlpha: Bool
    public let options: [String: String]

    public init(
        surfaceId: String,
        width: Int = 640,
        height: Int = 480,
        fps: Int = 60,
        bitrate: Int = 10_000_000,
        stackedAlpha: Bool = false,
        options: [String: String] = [:]
    ) {
        // Ensure even dimensions for H.264 4:2:0 chroma subsampling
        self.surfaceId = surfaceId
        self.width = max(64, (width / 2) * 2)
        self.height = max(64, (height / 2) * 2)
        self.fps = max(1, min(120, fps))
        self.bitrate = max(500_000, bitrate)
        self.stackedAlpha = stackedAlpha
        self.options = options
    }

    public var codedHeight: Int {
        stackedAlpha ? height * 2 : height
    }
}

/// Sink passed to any NativeSurfaceProducer so plugins simply push zero-copy CVPixelBuffers.
public protocol NativeSurfaceSink: AnyObject {
    func pushPixelBuffer(_ pixelBuffer: CVPixelBuffer, presentationTimeMs: Double)
    func requestKeyFrame()
}

/// Implement this protocol in any Capacitor plugin (Camera, ARKit, RealityKit, Metal, MapLibre, etc.)
/// to stream live 60/120fps GPU frames directly into a DOM `<canvas>`.
public protocol NativeSurfaceProducer: AnyObject {
    var producerType: String { get }
    /// When `true`, the session automatically reconfigures the H.264 encoder whenever pushed buffers
    /// change dimensions (useful for cameras, video players, and orientation changes).
    var allowsDynamicBufferSize: Bool { get }
    func start(config: NativeSurfaceConfig, sink: NativeSurfaceSink) throws
    func stop()
    func resize(width: Int, height: Int)
    func handleInput(_ event: SurfaceInputEvent)
    func handleCommand(_ command: String, payload: [String: String]) -> [String: Any]?
}

public extension NativeSurfaceProducer {
    var allowsDynamicBufferSize: Bool { false }
    func resize(width: Int, height: Int) {}
    func handleInput(_ event: SurfaceInputEvent) {}
    func handleCommand(_ command: String, payload: [String: String]) -> [String: Any]? { nil }
}

/// Mode B provider for closed-source SDK views (AdMob, MKMapView, UIVisualEffectView, DRM video).
public protocol NativeViewProvider: AnyObject {
    var viewType: String { get }
    @MainActor func createView(surfaceId: String, options: [String: String]) -> UIView
    @MainActor func destroyView(surfaceId: String, view: UIView)
}

public extension NativeViewProvider {
    @MainActor func destroyView(surfaceId: String, view: UIView) {}
}

// MARK: - Global Registry (Shared Library Entry Point for Other Plugins)

public final class NativeSurfaceRegistry {
    public static let shared = NativeSurfaceRegistry()

    private let lock = NSLock()
    private var producerFactories: [String: () -> NativeSurfaceProducer] = [:]
    private var viewProviders: [String: NativeViewProvider] = [:]

    private init() {}

    public func registerProducer(type: String, factory: @escaping () -> NativeSurfaceProducer) {
        lock.lock(); defer { lock.unlock() }
        producerFactories[type] = factory
    }

    public func makeProducer(type: String) -> NativeSurfaceProducer? {
        lock.lock(); defer { lock.unlock() }
        return producerFactories[type]?()
    }

    public func registeredProducerTypes() -> [String] {
        lock.lock(); defer { lock.unlock() }
        return Array(producerFactories.keys).sorted()
    }

    public func registerViewProvider(_ provider: NativeViewProvider) {
        lock.lock(); defer { lock.unlock() }
        viewProviders[provider.viewType] = provider
    }

    public func viewProvider(type: String) -> NativeViewProvider? {
        lock.lock(); defer { lock.unlock() }
        return viewProviders[type]
    }

    public func registeredViewProviderTypes() -> [String] {
        lock.lock(); defer { lock.unlock() }
        return Array(viewProviders.keys).sorted()
    }
}
