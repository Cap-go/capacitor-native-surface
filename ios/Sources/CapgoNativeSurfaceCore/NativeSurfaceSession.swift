import Foundation
import CoreVideo
import QuartzCore

/// Coordinates a running NativeSurfaceProducer + H264HardwareEncoder + LocalWebSocketServer for one surfaceId.
public final class NativeSurfaceSession: NativeSurfaceSink {
    public let surfaceId: String
    public private(set) var config: NativeSurfaceConfig

    private let producer: NativeSurfaceProducer
    private var encoder: H264HardwareEncoder?
    private unowned let server: LocalWebSocketServer
    private let submission = NSLock()
    private let lock = NSLock()

    public init(config: NativeSurfaceConfig, producer: NativeSurfaceProducer, server: LocalWebSocketServer) {
        self.surfaceId = config.surfaceId
        self.config = config
        self.producer = producer
        self.server = server
    }

    public func start() throws {
        // Producers with dynamic buffer dimensions (e.g. camera, video) determine encoder dimensions on first frame.
        if !producer.allowsDynamicBufferSize {
            try replaceEncoder(width: config.width, height: config.height)
        }
        try producer.start(config: config, sink: self)
    }

    public func stop() {
        producer.stop()
        submission.lock()
        stopped = true
        lock.lock()
        let previous = encoder
        encoder = nil
        lock.unlock()
        submission.unlock()
        previous?.invalidate()
    }

    public func handleClientConnected(clientId: ObjectIdentifier) {
        submission.lock()
        defer { submission.unlock() }
        (producer as? MetalShaderProducer)?.clientConnected()
        guard let encoder else { return }
        // Send cached avcC config immediately if available, and force an instant keyframe
        if let cfg = encoder.currentConfig() {
            let packet = SurfaceWire.encodeConfigPacket(
                codec: cfg.codec,
                width: UInt16(min(config.width, Int(UInt16.max))),
                height: UInt16(min(config.height, Int(UInt16.max))),
                stackedAlpha: config.stackedAlpha,
                avcC: cfg.avcC
            )
            server.send(surfaceId: surfaceId, clientId: clientId, packet: packet)
        }
        encoder.requestKeyFrame()
    }

    public func handleInput(_ event: SurfaceInputEvent) {
        switch event.type {
        case .requestKeyFrame:
            requestKeyFrame()
        case .resize:
            if let camera = producer as? CameraSurfaceProducer {
                camera.refreshOrientation()
                return
            }
            guard event.param1.isFinite, event.param2.isFinite,
                  (64...8192).contains(event.param1), (64...8192).contains(event.param2) else { return }
            let width = Int(event.param1) / 2 * 2
            let height = Int(event.param2) / 2 * 2
            submission.lock()
            defer { submission.unlock() }
            guard !stopped, width != config.width || height != config.height else { return }
            do {
                try replaceEncoder(width: width, height: height)
                producer.resize(width: width, height: height)
            } catch {
                encoder?.requestKeyFrame()
            }
        default:
            producer.handleInput(event)
        }
    }

    public func handleCommand(_ command: String, payload: [String: String]) -> [String: Any]? {
        return producer.handleCommand(command, payload: payload)
    }

    // MARK: - NativeSurfaceSink

    public func pushPixelBuffer(_ pixelBuffer: CVPixelBuffer, presentationTimeMs: Double) {
        submission.lock()
        defer { submission.unlock() }
        guard !stopped else { return }
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        if producer.allowsDynamicBufferSize {
            let logicalHeight = config.stackedAlpha ? height / 2 : height
            if encoder == nil || width != config.width || logicalHeight != config.height {
                do { try replaceEncoder(width: width, height: logicalHeight) }
                catch { return }
            }
        } else if producer is MetalShaderProducer && (width != config.width || height != config.codedHeight) {
            // GPU work submitted before the resize can finish after the pool changes.
            return
        }
        encoder?.encode(pixelBuffer: pixelBuffer, presentationTimeMs: presentationTimeMs)
    }

    public func requestKeyFrame() {
        lock.lock()
        let current = encoder
        lock.unlock()
        current?.requestKeyFrame()
    }

    private var stopped = false

    // Serialize submissions, but never hold the callback lock during VT teardown.
    private func replaceEncoder(width: Int, height: Int) throws {
        let next = NativeSurfaceConfig(surfaceId: surfaceId, width: width, height: height,
            fps: config.fps, bitrate: config.bitrate,
            stackedAlpha: producer is CameraSurfaceProducer ? false : config.stackedAlpha, options: config.options)
        let replacement = H264HardwareEncoder()
        try replacement.configure(width: next.width, height: next.codedHeight, fps: next.fps, bitrate: next.bitrate)
        replacement.onEncodedFrame = { [weak self, weak replacement] frame in
            guard let self, let replacement else { return }
            self.lock.lock()
            defer { self.lock.unlock() }
            guard self.encoder === replacement else { return }
            self.handleEncodedFrame(frame)
        }
        lock.lock()
        let previous = encoder
        encoder = replacement
        config = next
        lock.unlock()
        previous?.invalidate()
    }

    private func handleEncodedFrame(_ frame: H264HardwareEncoder.EncodedFrame) {
        let w = UInt16(min(config.width, Int(UInt16.max)))
        let h = UInt16(min(config.height, Int(UInt16.max)))

        if frame.isKeyFrame, let avcC = frame.avcC, let codec = frame.codecString {
            // Repeat config for keyframe recovery. Clients deduplicate identical avcC.
            let configPacket = SurfaceWire.encodeConfigPacket(
                codec: codec,
                width: w,
                height: h,
                stackedAlpha: config.stackedAlpha,
                avcC: avcC
            )
            server.broadcast(surfaceId: surfaceId, packet: configPacket)
        }

        var flags: SurfaceWire.FrameFlags = []
        if frame.isKeyFrame { flags.insert(.keyFrame) }
        if config.stackedAlpha { flags.insert(.stackedAlpha) }

        let packet = SurfaceWire.encodeFramePacket(
            type: .videoChunk,
            flags: flags,
            width: w,
            height: h,
            encodeTimeUs: frame.encodeTimeUs,
            frameSeq: frame.frameSeq,
            timestampMs: frame.presentationTimeMs,
            payload: frame.data
        )
        server.broadcast(surfaceId: surfaceId, packet: packet)
    }
}
