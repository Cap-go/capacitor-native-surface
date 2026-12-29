import CoreVideo
import Foundation
import Metal
import QuartzCore

/// Built-in 60/120fps Metal GPU shader producer demonstrating:
/// - Zero-copy IOSurface-backed CVPixelBuffer via CVMetalTextureCache
/// - Interactive 3D raymarched metallic liquid-glass orb with iridescent reflections & touch ripples
/// - True stacked-alpha transparency (top half = straight RGB, bottom half = alpha mask)
public final class MetalShaderProducer: NativeSurfaceProducer {
    public let producerType = "demo-metal"

    private struct ShaderUniforms {
        var time: Float
        var aspect: Float
        var touchX: Float
        var touchY: Float
        var touchActive: Float
        var rippleTime: Float
        var rippleX: Float
        var rippleY: Float
        var stackedAlpha: Float
        var pinchScale: Float
        var pad0: Float
        var pad1: Float
    }

    private let device: MTLDevice?
    private let commandQueue: MTLCommandQueue?
    private var pipelineState: MTLRenderPipelineState?
    private var textureCache: CVMetalTextureCache?
    private var pixelBufferPool: CVPixelBufferPool?

    private weak var sink: NativeSurfaceSink?
    private var config: NativeSurfaceConfig?
    private var displayLink: CADisplayLink?
    private let renderQueue = DispatchQueue(label: "app.capgo.nativesurface.metal", qos: .userInteractive)
    private let stateLock = NSLock()

    private var startTime: CFTimeInterval = 0
    private var touchX: Float = 0.5
    private var touchY: Float = 0.5
    private var touchActive: Float = 0.0
    private var rippleTime: Float = -10.0
    private var rippleX: Float = 0.5
    private var rippleY: Float = 0.5
    private var pinchScale: Float = 1.0
    private var isRenderingFrame = false
    // Access only on renderQueue. Sample the latest animation state when capacity
    // returns instead of encoding stale frames and breaking the decoder's P-frame chain.
    private var feedback = false
    private var connected = false
    private var hasDrawn = false
    private var pendingDraws: [CFTimeInterval] = []

    func clientConnected() {
        renderQueue.async { self.connected = true }
    }

    public init() {
        let dev = MTLCreateSystemDefaultDevice()
        self.device = dev
        self.commandQueue = dev?.makeCommandQueue()
    }

    public func start(config: NativeSurfaceConfig, sink: NativeSurfaceSink) throws {
        self.config = config
        self.sink = sink
        feedback = config.options["frameFeedback"] == "1"
        self.startTime = CACurrentMediaTime()

        if let device = device {
            try setupMetal(device: device, width: config.width, codedHeight: config.codedHeight)
        } else {
            try setupPixelBufferPool(width: config.width, codedHeight: config.codedHeight)
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.displayLink?.invalidate()
            let link = CADisplayLink(target: self, selector: #selector(self.onDisplayLink(_:)))
            if #available(iOS 15.0, *) {
                let target = Float(config.fps)
                link.preferredFrameRateRange = CAFrameRateRange(minimum: min(30, target), maximum: target, preferred: target)
            } else {
                link.preferredFramesPerSecond = config.fps
            }
            link.add(to: .main, forMode: .common)
            self.displayLink = link
        }
    }

    public func stop() {
        DispatchQueue.main.async { [weak self] in
            self?.displayLink?.invalidate()
            self?.displayLink = nil
        }
        renderQueue.sync {
            self.pixelBufferPool = nil
            self.textureCache = nil
            self.sink = nil
        }
    }

    public func resize(width: Int, height: Int) {
        renderQueue.async { [weak self] in
            guard let self = self, let prev = self.config else { return }
            let updated = NativeSurfaceConfig(
                surfaceId: prev.surfaceId,
                width: width,
                height: height,
                fps: prev.fps,
                bitrate: prev.bitrate,
                stackedAlpha: prev.stackedAlpha,
                options: prev.options
            )
            self.config = updated
            try? self.setupPixelBufferPool(width: updated.width, codedHeight: updated.codedHeight)
        }
    }

    public func handleInput(_ event: SurfaceInputEvent) {
        let now = Float(CACurrentMediaTime() - startTime)
        stateLock.lock()
        switch event.type {
        case .frameDrawn:
            renderQueue.async {
                guard let index = self.pendingDraws.firstIndex(where: {
                    UInt32(truncatingIfNeeded: Int64(($0 * 1000).rounded())) == event.clientSeq
                }) else { return }
                self.pendingDraws.removeFirst(index + 1)
                self.hasDrawn = true
            }
        case .pointerDown:
            touchX = event.x
            touchY = event.y
            touchActive = 1.0
            rippleX = event.x
            rippleY = event.y
            rippleTime = now
        case .pointerMove:
            touchX = event.x
            touchY = event.y
            touchActive = 1.0
        case .pointerUp, .pointerCancel:
            touchActive = 0.0
        case .pinch:
            pinchScale = max(0.4, min(2.2, event.param1))
        default:
            break
        }
        stateLock.unlock()
    }

    @objc private func onDisplayLink(_ link: CADisplayLink) {
        renderQueue.async { [weak self] in
            self?.renderFrame()
        }
    }

    private func renderFrame() {
        guard !isRenderingFrame, let config = config, let sink = sink, let pool = pixelBufferPool else { return }
        if feedback {
            guard connected else { return }
            if pendingDraws.count >= (hasDrawn ? 3 : 1) {
                // A cold WebView may take longer than a steady-state draw. On a
                // lost acknowledgement, probe with one independent frame rather
                // than disabling backpressure for the rest of the session.
                guard let oldest = pendingDraws.first,
                      CACurrentMediaTime() - oldest > (hasDrawn ? 0.25 : 1.0) else { return }
                pendingDraws.removeAll()
                hasDrawn = true
                sink.requestKeyFrame()
            }
        }
        isRenderingFrame = true

        var pixelBufferOpt: CVPixelBuffer?
        let poolStatus = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pixelBufferOpt)
        guard poolStatus == kCVReturnSuccess, let pixelBuffer = pixelBufferOpt else {
            isRenderingFrame = false
            return
        }

        let now = CACurrentMediaTime()
        let elapsed = Float(now - startTime)

        stateLock.lock()
        var uniforms = ShaderUniforms(
            time: elapsed,
            aspect: Float(config.width) / Float(max(1, config.height)),
            touchX: touchX,
            touchY: touchY,
            touchActive: touchActive,
            rippleTime: rippleTime,
            rippleX: rippleX,
            rippleY: rippleY,
            stackedAlpha: config.stackedAlpha ? 1.0 : 0.0,
            pinchScale: pinchScale,
            pad0: 0,
            pad1: 0
        )
        stateLock.unlock()

        guard let device = device,
              let commandQueue = commandQueue,
              let pipelineState = pipelineState,
              let textureCache = textureCache else {
            // Fallback CPU animated gradient if running on a GPU-less environment
            fillFallbackBuffer(pixelBuffer, time: elapsed, stackedAlpha: config.stackedAlpha)
            isRenderingFrame = false
            sink.pushPixelBuffer(pixelBuffer, presentationTimeMs: now * 1000.0)
            return
        }

        var cvTextureOpt: CVMetalTexture?
        let texStatus = CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault,
            textureCache,
            pixelBuffer,
            nil,
            .bgra8Unorm,
            config.width,
            config.codedHeight,
            0,
            &cvTextureOpt
        )
        guard texStatus == kCVReturnSuccess,
              let cvTexture = cvTextureOpt,
              let metalTexture = CVMetalTextureGetTexture(cvTexture),
              let commandBuffer = commandQueue.makeCommandBuffer() else {
            isRenderingFrame = false
            return
        }

        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = metalTexture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: pass) else {
            isRenderingFrame = false
            return
        }

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<ShaderUniforms>.stride, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        // Retain cvTexture until GPU completes so IOSurface stays live
        commandBuffer.addCompletedHandler { [weak self] _ in
            _ = cvTexture
            self?.renderQueue.async { [weak self] in
                guard let self else { return }
                self.isRenderingFrame = false
                guard self.sink != nil, self.pixelBufferPool === pool else { return }
                sink.pushPixelBuffer(pixelBuffer, presentationTimeMs: now * 1000.0)
            }
        }
        if feedback { pendingDraws.append(now) }
        commandBuffer.commit()
        _ = device
    }

    private func setupMetal(device: MTLDevice, width: Int, codedHeight: Int) throws {
        var cache: CVMetalTextureCache?
        let status = CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache)
        guard status == kCVReturnSuccess, let cache = cache else {
            throw NSError(domain: "CapgoNativeSurface.Metal", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Failed to create CVMetalTextureCache"])
        }
        self.textureCache = cache

        let library = try device.makeLibrary(source: Self.metalShaderSource, options: nil)
        guard let vfn = library.makeFunction(name: "vs_fullscreen"),
              let ffn = library.makeFunction(name: "fs_metallic_orb") else {
            throw NSError(domain: "CapgoNativeSurface.Metal", code: -2, userInfo: [NSLocalizedDescriptionKey: "Missing shader functions"])
        }

        let desc = MTLRenderPipelineDescriptor()
        desc.vertexFunction = vfn
        desc.fragmentFunction = ffn
        desc.colorAttachments[0].pixelFormat = .bgra8Unorm
        self.pipelineState = try device.makeRenderPipelineState(descriptor: desc)

        try setupPixelBufferPool(width: width, codedHeight: codedHeight)
    }

    private func setupPixelBufferPool(width: Int, codedHeight: Int) throws {
        let attrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: width,
            kCVPixelBufferHeightKey: codedHeight,
            kCVPixelBufferMetalCompatibilityKey: true,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary
        ]
        var pool: CVPixelBufferPool?
        let status = CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &pool)
        guard status == kCVReturnSuccess, let pool = pool else {
            throw NSError(domain: "CapgoNativeSurface.Metal", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Failed to create CVPixelBufferPool"])
        }
        self.pixelBufferPool = pool
    }

    private func fillFallbackBuffer(_ pixelBuffer: CVPixelBuffer, time: Float, stackedAlpha: Bool) {
        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
        guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return }
        let w = CVPixelBufferGetWidth(pixelBuffer)
        let h = CVPixelBufferGetHeight(pixelBuffer)
        let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
        let ptr = base.assumingMemoryBound(to: UInt8.self)
        let logicalH = stackedAlpha ? h / 2 : h
        let phase = UInt8((sin(time * 2.0) * 0.5 + 0.5) * 200.0 + 40.0)
        for y in 0..<h {
            let row = ptr + y * bpr
            let isAlphaHalf = stackedAlpha && y >= logicalH
            for x in 0..<w {
                let off = x * 4
                if isAlphaHalf {
                    row[off] = 220; row[off + 1] = 220; row[off + 2] = 220; row[off + 3] = 255
                } else {
                    row[off] = UInt8((x * 255) / max(1, w))
                    row[off + 1] = phase
                    row[off + 2] = UInt8((y * 255) / max(1, logicalH))
                    row[off + 3] = 255
                }
            }
        }
    }

    // Real-time 3D raymarched iridescent liquid-metal sphere + fresnel glass halo + touch ripples.
    // Supports stacked alpha: top half emits straight RGB, bottom half emits grayscale alpha mask.
    private static let metalShaderSource = """
    #include <metal_stdlib>
    using namespace metal;

    struct Uniforms {
        float time;
        float aspect;
        float touchX;
        float touchY;
        float touchActive;
        float rippleTime;
        float rippleX;
        float rippleY;
        float stackedAlpha;
        float pinchScale;
        float pad0;
        float pad1;
    };

    struct VSOut {
        float4 position [[position]];
        float2 uv;
    };

    vertex VSOut vs_fullscreen(uint vid [[vertex_id]]) {
        float2 pos[3] = { float2(-1.0, -1.0), float2(3.0, -1.0), float2(-1.0, 3.0) };
        VSOut out;
        out.position = float4(pos[vid], 0.0, 1.0);
        out.uv = float2((pos[vid].x + 1.0) * 0.5, (1.0 - pos[vid].y) * 0.5);
        return out;
    }

    float3 iridescence(float angle, float t) {
        return 0.55 + 0.45 * cos(6.28318 * (angle * 1.15 + float3(0.0, 0.33, 0.67) + t * 0.12));
    }

    fragment float4 fs_metallic_orb(VSOut in [[stage_in]], constant Uniforms &u [[buffer(0)]]) {
        bool isAlphaHalf = false;
        float2 uv = in.uv;
        if (u.stackedAlpha > 0.5) {
            if (uv.y >= 0.5) {
                isAlphaHalf = true;
                uv.y = (uv.y - 0.5) * 2.0;
            } else {
                uv.y = uv.y * 2.0;
            }
        }

        // Aspect-corrected centered coordinates
        float2 p = (uv - 0.5) * float2(u.aspect, 1.0) * 2.0;
        float2 target = (float2(u.touchX, u.touchY) - 0.5) * float2(u.aspect, 1.0) * 2.0;
        float2 orbCenter = mix(float2(sin(u.time * 0.9) * 0.25, cos(u.time * 0.7) * 0.14), target * 0.65, u.touchActive * 0.85);

        float2 q = p - orbCenter;
        float r = length(q);
        float angle = atan2(q.y, q.x);

        // Organic liquid-metal surface deformation
        float wobble = 0.045 * sin(angle * 5.0 + u.time * 3.1)
                     + 0.032 * cos(angle * 3.0 - u.time * 2.3)
                     + 0.020 * sin(r * 14.0 - u.time * 4.5);

        float radius = (0.58 * u.pinchScale) + wobble;

        // Touch ripple wave
        float dt = u.time - u.rippleTime;
        float rippleRing = 0.0;
        if (dt >= 0.0 && dt < 2.2) {
            float2 rp = p - (float2(u.rippleX, u.rippleY) - 0.5) * float2(u.aspect, 1.0) * 2.0;
            float dist = length(rp);
            float wave = exp(-pow((dist - dt * 1.35) * 9.0, 2.0)) * exp(-dt * 1.8);
            rippleRing = wave;
        }

        // Mask pixels need only the silhouette, never the lighting calculations.
        float alpha = r < radius ? 1.0 - smoothstep(radius - 0.025, radius, r)
            : clamp(exp(-(r - radius) * 5.2) * 0.55 + rippleRing * 0.85, 0.0, 1.0);
        if (isAlphaHalf) return float4(alpha, alpha, alpha, 1.0);

        float3 rgb = float3(0.0);

        if (r < radius) {
            // 3D sphere normal + liquid micro-bump
            float2 nxy = q / max(radius, 0.001);
            float nz = sqrt(max(0.0, 1.0 - dot(nxy, nxy)));
            float3 n = normalize(float3(
                nxy.x + 0.14 * sin(q.y * 12.0 + u.time * 2.5) + rippleRing * 0.35,
                nxy.y + 0.14 * cos(q.x * 12.0 - u.time * 2.1) + rippleRing * 0.35,
                nz
            ));

            float3 viewDir = float3(0.0, 0.0, 1.0);
            float3 light1 = normalize(float3(cos(u.time * 1.3) * 0.8, sin(u.time * 1.1) * 0.7, 0.9));
            float3 light2 = normalize(float3(-0.7, -0.5, 0.6));

            float3 refl = reflect(-viewDir, n);
            float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

            // Anisotropic studio chrome environment + iridescent thin-film coat
            float envBand = smoothstep(-0.2, 0.85, sin(refl.x * 4.5 + refl.y * 3.0 + u.time * 0.8));
            float3 chromeBase = mix(float3(0.08, 0.10, 0.16), float3(0.92, 0.96, 1.0), envBand);
            float3 thinFilm = iridescence(dot(n, light1) * 0.7 + fresnel * 1.2, u.time);

            float spec1 = pow(max(dot(refl, light1), 0.0), 48.0);
            float spec2 = pow(max(dot(refl, light2), 0.0), 20.0);

            rgb = chromeBase * 0.55 + thinFilm * (0.45 + fresnel * 0.65)
                + float3(1.0, 0.98, 0.95) * spec1 * 1.4
                + float3(0.35, 0.75, 1.0) * spec2 * 0.7
                + float3(0.4, 0.9, 1.0) * rippleRing * 0.9;

        } else {
            // Soft outer metallic-glass glow + interactive ripple halo
            float3 haloCol = iridescence(angle * 0.16 + 0.25, u.time);
            rgb = haloCol * 1.1 + float3(0.5, 0.95, 1.0) * rippleRing * 1.2;
        }

        // If opaque mode (stackedAlpha == 0), composite over a dark studio grid backdrop
        if (u.stackedAlpha < 0.5) {
            float2 grid = abs(fract(uv * float2(12.0 * u.aspect, 12.0) - 0.5) - 0.5) / 0.04;
            float line = 1.0 - min(min(grid.x, grid.y), 1.0);
            float3 bg = float3(0.05, 0.06, 0.10) + float3(0.07, 0.11, 0.18) * line * 0.45;
            rgb = mix(bg, rgb, alpha);
            return float4(clamp(rgb, 0.0, 1.0), 1.0);
        }

        return float4(clamp(rgb, 0.0, 1.0), 1.0);
    }
    """
}
