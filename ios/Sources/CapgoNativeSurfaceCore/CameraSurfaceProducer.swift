import AVFoundation
import UIKit
import CoreVideo
import Foundation
import QuartzCore

/// Built-in zero-copy AVCaptureSession camera producer (`demo-camera`).
/// Feeds camera CVPixelBuffers straight into VideoToolbox with zero CPU pixel copy.
/// Falls back cleanly to a synthetic live SMPTE/timecode feed on iOS Simulators without cameras.
public final class CameraSurfaceProducer: NSObject, NativeSurfaceProducer, AVCaptureVideoDataOutputSampleBufferDelegate {
    public let producerType = "demo-camera"
    public var allowsDynamicBufferSize: Bool { true }

    private let sessionQueue = DispatchQueue(label: "app.capgo.nativesurface.camera", qos: .userInteractive)
    private weak var videoConnection: AVCaptureConnection?
    private var captureSession: AVCaptureSession?
    private weak var sink: NativeSurfaceSink?
    private var config: NativeSurfaceConfig?
    private var fallbackTimer: DispatchSourceTimer?
    private var fallbackPool: CVPixelBufferPool?
    private var fallbackFrameCount: Int = 0

    public func start(config: NativeSurfaceConfig, sink: NativeSurfaceSink) throws {
        self.config = config
        self.sink = sink
        NotificationCenter.default.addObserver(self, selector: #selector(refreshOrientation),
            name: UIApplication.didChangeStatusBarOrientationNotification, object: nil)

        sessionQueue.async { [weak self] in
            self?.configureAndStartCamera(config: config)
        }
    }

    @objc func refreshOrientation() {
        DispatchQueue.main.async { [weak self] in
            guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }) else { return }
            let orientation: AVCaptureVideoOrientation
            switch scene.interfaceOrientation {
            case .portrait: orientation = .portrait
            case .portraitUpsideDown: orientation = .portraitUpsideDown
            case .landscapeLeft: orientation = .landscapeLeft
            case .landscapeRight: orientation = .landscapeRight
            default: return
            }
            self?.sessionQueue.async { [weak self] in
                guard let connection = self?.videoConnection, connection.isVideoOrientationSupported,
                      connection.videoOrientation != orientation else { return }
                connection.videoOrientation = orientation
                self?.sink?.requestKeyFrame()
            }
        }
    }

    public func stop() {
        NotificationCenter.default.removeObserver(self)
        sessionQueue.async { [weak self] in
            self?.fallbackTimer?.cancel()
            self?.fallbackTimer = nil
            self?.fallbackPool = nil
            self?.captureSession?.stopRunning()
            self?.captureSession = nil
            self?.sink = nil
        }
    }

    private func configureAndStartCamera(config: NativeSurfaceConfig) {
        let position: AVCaptureDevice.Position = (config.options["position"] == "front") ? .front : .back
        let discovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera, .builtInDualCamera, .builtInTripleCamera],
            mediaType: .video,
            position: position
        )

        guard let device = discovery.devices.first ?? AVCaptureDevice.default(for: .video) else {
            // Simulator or device without camera: emit live synthetic camera test stream
            startSimulatorFallback(config: config)
            return
        }

        let authStatus = AVCaptureDevice.authorizationStatus(for: .video)
        if authStatus == .denied || authStatus == .restricted {
            startSimulatorFallback(config: config)
            return
        }
        if authStatus == .notDetermined {
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                self?.sessionQueue.async {
                    if granted {
                        self?.startCaptureSession(device: device, config: config)
                    } else {
                        self?.startSimulatorFallback(config: config)
                    }
                }
            }
            return
        }

        startCaptureSession(device: device, config: config)
    }

    private func startCaptureSession(device: AVCaptureDevice, config: NativeSurfaceConfig) {
        let session = AVCaptureSession()
        session.beginConfiguration()
        session.sessionPreset = config.width >= 1280 ? .hd1280x720 : .vga640x480

        do {
            let input = try AVCaptureDeviceInput(device: device)
            if session.canAddInput(input) {
                session.addInput(input)
            }
        } catch {
            startSimulatorFallback(config: config)
            return
        }

        let output = AVCaptureVideoDataOutput()
        // NV12 bi-planar YUV goes directly into VideoToolbox with zero format conversion!
        output.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        ]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: sessionQueue)

        if session.canAddOutput(output) {
            session.addOutput(output)
        }

        if let connection = output.connection(with: .video), connection.isVideoOrientationSupported {
            videoConnection = connection
            connection.videoOrientation = .portrait
            refreshOrientation()
        }

        session.commitConfiguration()
        self.captureSession = session
        session.startRunning()
    }

    public func handleCommand(_ command: String, payload: [String: String]) -> [String: Any]? {
        if command == "switchCamera" || command == "flip" {
            let nextPosition = payload["position"] ?? ((config?.options["position"] == "front") ? "back" : "front")
            sessionQueue.async { [weak self] in
                guard let self = self, let current = self.config else { return }
                var nextOptions = current.options
                nextOptions["position"] = nextPosition
                let nextConfig = NativeSurfaceConfig(
                    surfaceId: current.surfaceId,
                    width: current.width,
                    height: current.height,
                    fps: current.fps,
                    bitrate: current.bitrate,
                    stackedAlpha: current.stackedAlpha,
                    options: nextOptions
                )
                self.config = nextConfig
                self.captureSession?.stopRunning()
                self.captureSession = nil
                self.configureAndStartCamera(config: nextConfig)
            }
            return ["position": nextPosition]
        }
        return nil
    }

    public func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer),
              let sink = sink else { return }
        sink.pushPixelBuffer(pixelBuffer, presentationTimeMs: CACurrentMediaTime() * 1000.0)
    }

    private func startSimulatorFallback(config: NativeSurfaceConfig) {
        let attrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: config.width,
            kCVPixelBufferHeightKey: config.codedHeight,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary
        ]
        var pool: CVPixelBufferPool?
        guard CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &pool) == kCVReturnSuccess,
              let createdPool = pool else { return }
        self.fallbackPool = createdPool

        let timer = DispatchSource.makeTimerSource(queue: sessionQueue)
        let intervalMs = max(8, 1000 / max(1, config.fps))
        timer.schedule(deadline: .now(), repeating: .milliseconds(intervalMs))
        timer.setEventHandler { [weak self] in
            self?.emitSimulatorFrame()
        }
        self.fallbackTimer = timer
        timer.resume()
    }

    private func emitSimulatorFrame() {
        guard let pool = fallbackPool, let sink = sink else { return }
        var pbOpt: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pbOpt) == kCVReturnSuccess,
              let pb = pbOpt else { return }

        fallbackFrameCount &+= 1
        CVPixelBufferLockBaseAddress(pb, [])
        if let base = CVPixelBufferGetBaseAddress(pb) {
            let w = CVPixelBufferGetWidth(pb)
            let h = CVPixelBufferGetHeight(pb)
            let bpr = CVPixelBufferGetBytesPerRow(pb)
            let ptr = base.assumingMemoryBound(to: UInt8.self)
            let barWidth = max(1, w / 7)
            let scanY = (fallbackFrameCount * 6) % max(1, h)
            let colors: [(UInt8, UInt8, UInt8)] = [
                (235, 235, 235), (16, 235, 235), (235, 235, 16),
                (16, 235, 16), (235, 16, 235), (16, 16, 235), (235, 16, 16)
            ]
            for y in 0..<h {
                let row = ptr + y * bpr
                let isScanLine = abs(y - scanY) < 4
                for x in 0..<w {
                    let off = x * 4
                    if isScanLine {
                        row[off] = 255; row[off + 1] = 255; row[off + 2] = 255; row[off + 3] = 255
                    } else {
                        let c = colors[min(colors.count - 1, x / barWidth)]
                        row[off] = c.0; row[off + 1] = c.1; row[off + 2] = c.2; row[off + 3] = 255
                    }
                }
            }
        }
        CVPixelBufferUnlockBaseAddress(pb, [])
        sink.pushPixelBuffer(pb, presentationTimeMs: CACurrentMediaTime() * 1000.0)
    }
}
