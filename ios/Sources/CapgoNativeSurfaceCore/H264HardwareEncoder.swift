import CoreMedia
import CoreVideo
import Foundation
import QuartzCore
import VideoToolbox

/// Zero-copy hardware H.264 encoder backed by Apple VideoToolbox.
/// Outputs AVCC format + avcC configuration atom directly compatible with WebCodecs `VideoDecoder`.
public final class H264HardwareEncoder {
    public struct EncodedFrame {
        public let isKeyFrame: Bool
        public let avcC: Data?
        public let codecString: String?
        public let data: Data
        public let encodeTimeUs: UInt16
        public let presentationTimeMs: Double
        public let frameSeq: UInt32
    }

    public var onEncodedFrame: ((EncodedFrame) -> Void)?

    private var session: VTCompressionSession?
    private let lock = NSLock()
    private var width: Int32 = 0
    private var height: Int32 = 0
    private var fps: Int = 60
    private var bitrate: Int = 10_000_000
    private var forceKeyFrameNext = true
    private var frameSeq: UInt32 = 0
    private var lastAvcC: Data?
    private var lastCodecString: String?

    public init() {}

    deinit {
        invalidate()
    }

    public func configure(width: Int, height: Int, fps: Int, bitrate: Int) throws {
        invalidate()
        lock.lock()
        defer { lock.unlock() }

        let w = Int32(max(64, (width / 2) * 2))
        let h = Int32(max(64, (height / 2) * 2))
        self.width = w
        self.height = h
        self.fps = fps
        self.bitrate = bitrate
        self.forceKeyFrameNext = true
        self.frameSeq = 0
        self.lastAvcC = nil
        self.lastCodecString = nil

        var newSession: VTCompressionSession?
        var encoderSpec: [CFString: Any] = [:]
        if #available(iOS 17.4, *) {
            encoderSpec[kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder] = true
        }

        func createSession() -> OSStatus {
            VTCompressionSessionCreate(
                allocator: kCFAllocatorDefault,
                width: w,
                height: h,
                codecType: kCMVideoCodecType_H264,
                encoderSpecification: encoderSpec as CFDictionary,
                imageBufferAttributes: nil,
                compressedDataAllocator: nil,
                outputCallback: nil,
                refcon: nil,
                compressionSessionOut: &newSession
            )
        }

        // Low-latency rate control disables lookahead. Software encoders may lack it.
        encoderSpec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true
        var status = createSession()
        let lowLatency = status == noErr
        if !lowLatency {
            encoderSpec.removeValue(forKey: kVTVideoEncoderSpecification_EnableLowLatencyRateControl)
            status = createSession()
        }

        guard status == noErr, let session = newSession else {
            throw NSError(
                domain: "CapgoNativeSurface.H264HardwareEncoder",
                code: Int(status),
                userInfo: [NSLocalizedDescriptionKey: "VTCompressionSessionCreate failed with status \(status)"]
            )
        }

        // Ultra-low-latency real-time encoding: 0 B-frames, 0 frame reordering
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 1))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, value: kCFBooleanTrue)
        if !lowLatency {
            VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_Baseline_AutoLevel)
        }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: max(fps, 30)))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 1.0))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))

        let byteLimitPerSec = max(bitrate / 4, 250_000)
        let dataRateLimits: [NSNumber] = [NSNumber(value: byteLimitPerSec), NSNumber(value: 1.0)]
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: dataRateLimits as CFArray)

        VTCompressionSessionPrepareToEncodeFrames(session)
        self.session = session
    }

    public func requestKeyFrame() {
        lock.lock()
        forceKeyFrameNext = true
        lock.unlock()
    }

    public func currentConfig() -> (avcC: Data, codec: String)? {
        lock.lock()
        defer { lock.unlock() }
        guard let avcC = lastAvcC, let codec = lastCodecString else { return nil }
        return (AVCDisplayOrder.signalingNoReordering(avcC), codec)
    }

    public func encode(pixelBuffer: CVPixelBuffer, presentationTimeMs: Double) {
        lock.lock()
        guard let session = self.session else {
            lock.unlock()
            return
        }
        let shouldForceKey = forceKeyFrameNext
        if shouldForceKey {
            forceKeyFrameNext = false
        }
        frameSeq &+= 1
        let seq = frameSeq
        let currentFps = self.fps
        lock.unlock()

        let encodeStart = CACurrentMediaTime()
        let pts = CMTime(seconds: presentationTimeMs / 1000.0, preferredTimescale: 1_000_000)
        let duration = CMTime(value: 1, timescale: CMTimeScale(max(1, currentFps)))

        var frameProperties: CFDictionary?
        if shouldForceKey {
            frameProperties = [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue] as CFDictionary
        }

        let status = VTCompressionSessionEncodeFrame(
            session,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: duration,
            frameProperties: frameProperties,
            infoFlagsOut: nil
        ) { [weak self] callbackStatus, _, sampleBuffer in
            guard let self = self, callbackStatus == noErr, let sampleBuffer = sampleBuffer else { return }
            self.handleEncodedSample(
                sampleBuffer,
                encodeStart: encodeStart,
                presentationTimeMs: presentationTimeMs,
                frameSeq: seq
            )
        }

        if status != noErr {
            // Re-request a keyframe after any dropped frame so WebCodecs recovers cleanly
            requestKeyFrame()
        }
    }

    public func invalidate() {
        lock.lock()
        let previous = session
        session = nil
        lock.unlock()
        // Invalidation can wait for an output callback which also needs lock.
        if let previous { VTCompressionSessionInvalidate(previous) }
    }

    private func handleEncodedSample(
        _ sampleBuffer: CMSampleBuffer,
        encodeStart: CFTimeInterval,
        presentationTimeMs: Double,
        frameSeq: UInt32
    ) {
        let elapsedUs = max(0, Int((CACurrentMediaTime() - encodeStart) * 1_000_000.0))
        let encodeTimeUs = UInt16(min(elapsedUs, Int(UInt16.max)))

        let isKeyFrame = Self.isKeyFrame(sampleBuffer)
        var avcC: Data?
        var codecString: String?

        if isKeyFrame, let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer) {
            if let extracted = Self.extractAvcC(from: formatDesc) {
                avcC = extracted.avcC
                codecString = extracted.codec
                lock.lock()
                lastAvcC = extracted.avcC
                lastCodecString = extracted.codec
                lock.unlock()
            }
        }

        guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
        var totalLength = 0
        var dataPointer: UnsafeMutablePointer<Int8>?
        let blockStatus = CMBlockBufferGetDataPointer(
            blockBuffer,
            atOffset: 0,
            lengthAtOffsetOut: nil,
            totalLengthOut: &totalLength,
            dataPointerOut: &dataPointer
        )
        guard blockStatus == kCMBlockBufferNoErr, totalLength > 0, let ptr = dataPointer else { return }

        let payload = Data(bytes: ptr, count: totalLength)
        let frame = EncodedFrame(
            isKeyFrame: isKeyFrame,
            avcC: avcC,
            codecString: codecString,
            data: payload,
            encodeTimeUs: encodeTimeUs,
            presentationTimeMs: presentationTimeMs,
            frameSeq: frameSeq
        )
        onEncodedFrame?(frame)
    }

    private static func isKeyFrame(_ sampleBuffer: CMSampleBuffer) -> Bool {
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
              let first = attachments.first else {
            return true
        }
        let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool ?? false
        return !notSync
    }

    private static func extractAvcC(from formatDesc: CMFormatDescription) -> (avcC: Data, codec: String)? {
        guard let extensions = CMFormatDescriptionGetExtensions(formatDesc) as? [CFString: Any],
              let atoms = extensions[kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms] as? [String: Any],
              let avcC = atoms["avcC"] as? Data,
              avcC.count >= 4 else {
            return nil
        }
        let codec = String(format: "avc1.%02X%02X%02X", avcC[1], avcC[2], avcC[3])
        return (AVCDisplayOrder.signalingNoReordering(avcC), codec)
    }
}
