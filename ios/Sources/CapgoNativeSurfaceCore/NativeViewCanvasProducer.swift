import CoreGraphics
import CoreVideo
import Foundation
import QuartzCore
import UIKit

/// Reusable Mode A base producer that renders any native `UIView` (UIKit, SwiftUI `UIHostingController`,
/// popups, glass cards, charts, PDF views, etc.) offscreen into a `CVPixelBuffer` with optional
/// stacked RGB+Alpha transparency and forwards DOM `<canvas>` pointer events back to the `UIView`.
open class UIViewSurfaceProducer: NSObject, NativeSurfaceProducer {
    public let producerType: String

    private weak var sink: NativeSurfaceSink?
    private var config: NativeSurfaceConfig?
    private var hostedView: UIView?
    private var offscreenWindow: UIWindow?
    private var renderTimer: DispatchSourceTimer?
    private var pixelBufferPool: CVPixelBufferPool?
    private var poolWidth = 0
    private var poolHeight = 0
    private var isStopped = false
    private var needsRender = true
    private var lastFramePushTime: CFTimeInterval = 0
    private var lastRenderedBuffer: CVPixelBuffer?
    private var activeScrollView: UIScrollView?
    private var lastPointerPoint: CGPoint?

    public init(producerType: String = "native-view-canvas") {
        self.producerType = producerType
        super.init()
    }

    /// Override in subclasses to build a custom `UIView` for the given config.
    @MainActor
    open func makeView(config: NativeSurfaceConfig) -> UIView? {
        guard let viewType = config.options["viewType"],
              let provider = NativeSurfaceRegistry.shared.viewProvider(type: viewType) else {
            return nil
        }
        return provider.createView(surfaceId: config.surfaceId, options: config.options)
    }

    /// Override in subclasses to clean up resources when the surface stops.
    @MainActor
    open func destroyView(_ view: UIView, config: NativeSurfaceConfig) {
        if let viewType = config.options["viewType"],
           let provider = NativeSurfaceRegistry.shared.viewProvider(type: viewType) {
            provider.destroyView(surfaceId: config.surfaceId, view: view)
        }
    }

    /// Mark the hosted `UIView` as needing a fresh capture on the next tick.
    public func setNeedsRender() {
        DispatchQueue.main.async { [weak self] in
            self?.needsRender = true
        }
    }

    public func start(config: NativeSurfaceConfig, sink: NativeSurfaceSink) throws {
        self.config = config
        self.sink = sink
        self.isStopped = false
        self.needsRender = true

        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.isStopped else { return }
            guard let view = self.makeView(config: config) else { return }
            self.mountOffscreenView(view, width: config.width, height: config.height)
            self.startTimer(fps: config.fps)
            self.renderAndPush(force: true)
        }
    }

    public func stop() {
        isStopped = true
        renderTimer?.cancel()
        renderTimer = nil
        sink = nil

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if let view = self.hostedView, let cfg = self.config {
                self.destroyView(view, config: cfg)
                view.removeFromSuperview()
            }
            self.hostedView = nil
            self.offscreenWindow?.isHidden = true
            self.offscreenWindow = nil
            self.pixelBufferPool = nil
            self.lastRenderedBuffer = nil
            self.activeScrollView = nil
            self.lastPointerPoint = nil
        }
    }

    public func resize(width: Int, height: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.isStopped, let cfg = self.config else { return }
            let nextConfig = NativeSurfaceConfig(
                surfaceId: cfg.surfaceId,
                width: width,
                height: height,
                fps: cfg.fps,
                bitrate: cfg.bitrate,
                stackedAlpha: cfg.stackedAlpha,
                options: cfg.options
            )
            self.config = nextConfig
            if let view = self.hostedView {
                let scale = max(1.0, UIScreen.main.scale)
                let bounds = CGRect(
                    x: 0,
                    y: 0,
                    width: CGFloat(nextConfig.width) / scale,
                    height: CGFloat(nextConfig.height) / scale
                )
                self.offscreenWindow?.frame = bounds
                view.frame = bounds
                view.setNeedsLayout()
                view.layoutIfNeeded()
            }
            self.pixelBufferPool = nil
            self.lastRenderedBuffer = nil
            self.needsRender = true
            self.renderAndPush(force: true)
        }
    }

    public func handleInput(_ event: SurfaceInputEvent) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.isStopped, let view = self.hostedView else { return }
            let pt = CGPoint(
                x: CGFloat(event.x) * view.bounds.width,
                y: CGFloat(event.y) * view.bounds.height
            )
            switch event.type {
            case .pointerDown:
                self.lastPointerPoint = pt
                self.activeScrollView = self.findScrollView(at: pt, in: view)
                if let control = self.findControl(at: pt, in: view) {
                    control.isHighlighted = true
                    self.needsRender = true
                }
            case .pointerMove:
                if let prev = self.lastPointerPoint, let scrollView = self.activeScrollView {
                    let dx = prev.x - pt.x
                    let dy = prev.y - pt.y
                    let maxX = max(0, scrollView.contentSize.width - scrollView.bounds.width)
                    let maxY = max(0, scrollView.contentSize.height - scrollView.bounds.height)
                    let nextOffset = CGPoint(
                        x: min(max(0, scrollView.contentOffset.x + dx), maxX),
                        y: min(max(0, scrollView.contentOffset.y + dy), maxY)
                    )
                    scrollView.setContentOffset(nextOffset, animated: false)
                    self.needsRender = true
                }
                self.lastPointerPoint = pt
            case .pointerUp:
                if let control = self.findControl(at: pt, in: view) {
                    control.isHighlighted = false
                    control.sendActions(for: .touchUpInside)
                    self.needsRender = true
                }
                self.activeScrollView = nil
                self.lastPointerPoint = nil
            case .pointerCancel:
                if let control = self.findControl(at: pt, in: view) {
                    control.isHighlighted = false
                    self.needsRender = true
                }
                self.activeScrollView = nil
                self.lastPointerPoint = nil
            default:
                break
            }
            if self.needsRender {
                self.renderAndPush(force: true)
            }
        }
    }

    public func handleCommand(_ command: String, payload: [String: String]) -> [String: Any]? {
        if command == "redraw" || command == "refresh" {
            setNeedsRender()
            return ["ok": true]
        }
        return nil
    }

    // MARK: - Offscreen Rendering

    @MainActor
    private func mountOffscreenView(_ view: UIView, width: Int, height: Int) {
        let scale = max(1.0, UIScreen.main.scale)
        let logicalBounds = CGRect(
            x: 0,
            y: 0,
            width: CGFloat(width) / scale,
            height: CGFloat(height) / scale
        )
        view.frame = logicalBounds
        view.setNeedsLayout()
        view.layoutIfNeeded()
        self.hostedView = view
    }

    private func startTimer(fps: Int) {
        renderTimer?.cancel()
        let clampedFps = max(1, min(60, fps))
        let timer = DispatchSource.makeTimerSource(queue: .main)
        let intervalMs = max(16, 1000 / clampedFps)
        timer.schedule(deadline: .now() + .milliseconds(intervalMs), repeating: .milliseconds(intervalMs))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated {
                self?.renderAndPush(force: false)
            }
        }
        self.renderTimer = timer
        timer.resume()
    }

    @MainActor
    private func renderAndPush(force: Bool) {
        guard !isStopped, let config = config, let view = hostedView, let sink = sink else { return }
        let now = CACurrentMediaTime()
        let continuous = config.options["continuous"] == "1" || config.options["continuous"] == "true"

        if !force && !needsRender && !continuous {
            // Periodic keyframe heartbeat so late WebSocket clients receive the rendered view immediately
            if let cached = lastRenderedBuffer, now - lastFramePushTime >= 0.8 {
                lastFramePushTime = now
                sink.pushPixelBuffer(cached, presentationTimeMs: now * 1000.0)
            }
            return
        }

        needsRender = false
        let width = config.width
        let height = config.height
        let codedHeight = config.codedHeight

        guard let pb = allocatePixelBuffer(width: width, height: codedHeight) else { return }
        CVPixelBufferLockBaseAddress(pb, [])
        defer { CVPixelBufferUnlockBaseAddress(pb, []) }

        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pb)
        let colorSpace = CGColorSpaceCreateDeviceRGB()

        // Clear full buffer (RGB + optional alpha half)
        memset(base, 0, bytesPerRow * codedHeight)

        // Render UIView into top half (0..<height)
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let ctx = CGContext(
            data: base,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return }

        let scaleX = view.bounds.width > 0 ? CGFloat(width) / view.bounds.width : 1.0
        let scaleY = view.bounds.height > 0 ? CGFloat(height) / view.bounds.height : 1.0
        // Flip CoreGraphics coordinate space to UIKit top-left origin
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: scaleX, y: -scaleY)

        view.layer.render(in: ctx)

        if config.stackedAlpha {
            // Extract alpha channel from top half BGRA (offset +3) into bottom half grayscale RGB
            let ptr = base.assumingMemoryBound(to: UInt8.self)
            for y in 0..<height {
                let srcRow = ptr + y * bytesPerRow
                let dstRow = ptr + (y + height) * bytesPerRow
                for x in 0..<width {
                    let off = x * 4
                    let alpha = srcRow[off + 3]
                    // Un-premultiply RGB slightly or keep premultiplied since shader multiplies by alpha
                    if alpha > 0 && alpha < 255 {
                        let inv = 255.0 / Double(alpha)
                        srcRow[off] = UInt8(min(255, Int(Double(srcRow[off]) * inv)))
                        srcRow[off + 1] = UInt8(min(255, Int(Double(srcRow[off + 1]) * inv)))
                        srcRow[off + 2] = UInt8(min(255, Int(Double(srcRow[off + 2]) * inv)))
                    }
                    srcRow[off + 3] = 255
                    dstRow[off] = alpha
                    dstRow[off + 1] = alpha
                    dstRow[off + 2] = alpha
                    dstRow[off + 3] = 255
                }
            }
        }

        lastRenderedBuffer = pb
        lastFramePushTime = now
        sink.pushPixelBuffer(pb, presentationTimeMs: now * 1000.0)
    }

    private func allocatePixelBuffer(width: Int, height: Int) -> CVPixelBuffer? {
        if pixelBufferPool == nil || poolWidth != width || poolHeight != height {
            let attrs: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey: width,
                kCVPixelBufferHeightKey: height,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary
            ]
            var pool: CVPixelBufferPool?
            guard CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &pool) == kCVReturnSuccess else {
                return nil
            }
            pixelBufferPool = pool
            poolWidth = width
            poolHeight = height
        }
        guard let pool = pixelBufferPool else { return nil }
        var pb: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pb) == kCVReturnSuccess else {
            return nil
        }
        return pb
    }

    @MainActor
    private func findControl(at point: CGPoint, in root: UIView) -> UIControl? {
        var hit = root.hitTest(point, with: nil)
        while let current = hit {
            if let control = current as? UIControl, control.isEnabled {
                return control
            }
            if current === root { break }
            hit = current.superview
        }
        return nil
    }

    @MainActor
    private func findScrollView(at point: CGPoint, in root: UIView) -> UIScrollView? {
        var hit = root.hitTest(point, with: nil)
        while let current = hit {
            if let scroll = current as? UIScrollView, scroll.isScrollEnabled {
                return scroll
            }
            if current === root { break }
            hit = current.superview
        }
        return nil
    }
}

/// Built-in native popup card view provider (`demo-native-popup`) that works in BOTH
/// Mode A (`producer: "native-view-canvas", options: { viewType: "demo-native-popup" }, alpha: true`)
/// and Mode B (`viewType: "demo-native-popup"`).
public final class DemoNativePopupViewProvider: NativeViewProvider {
    public let viewType = "demo-native-popup"
    public var onAction: ((String, String, Int) -> Void)?
    private var actionCounts: [String: Int] = [:]

    public init() {}

    @MainActor
    public func createView(surfaceId: String, options: [String: String]) -> UIView {
        let root = UIView()
        root.backgroundColor = .clear

        let card = UIView()
        card.translatesAutoresizingMaskIntoConstraints = false
        card.backgroundColor = UIColor(red: 0.09, green: 0.13, blue: 0.22, alpha: 0.94)
        card.layer.cornerRadius = 22
        card.layer.borderWidth = 1.5
        card.layer.borderColor = UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 0.55).cgColor
        root.addSubview(card)

        let stack = UIStackView()
        stack.axis = .vertical
        stack.alignment = .fill
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false

        let badge = UILabel()
        badge.text = options["badge"] ?? "NATIVE POPUP IN CANVAS"
        badge.font = .systemFont(ofSize: 11, weight: .bold)
        badge.textColor = UIColor(red: 0.49, green: 0.89, blue: 1.0, alpha: 1.0)
        badge.textAlignment = .center

        let title = UILabel()
        title.text = options["title"] ?? "Native iOS Popup Card"
        title.font = .systemFont(ofSize: 18, weight: .bold)
        title.textColor = .white
        title.textAlignment = .center

        let message = UILabel()
        message.text = options["message"] ?? "Rendered offscreen by UIKit with stacked alpha transparency and interactive hit-testing."
        message.font = .systemFont(ofSize: 13, weight: .regular)
        message.textColor = UIColor.white.withAlphaComponent(0.8)
        message.textAlignment = .center
        message.numberOfLines = 0

        let btn = UIButton(type: .system)
        btn.setTitle(options["cta"] ?? "Confirm Action (0)", for: .normal)
        btn.setTitleColor(.white, for: .normal)
        btn.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        btn.backgroundColor = UIColor(red: 0.13, green: 0.65, blue: 1.0, alpha: 1.0)
        btn.layer.cornerRadius = 12
        btn.heightAnchor.constraint(equalToConstant: 42).isActive = true
        btn.addAction(UIAction { [weak self, weak btn] _ in
            guard let self = self else { return }
            let next = (self.actionCounts[surfaceId] ?? 0) + 1
            self.actionCounts[surfaceId] = next
            btn?.setTitle("Confirmed (\(next))", for: .normal)
            self.onAction?(surfaceId, "confirm", next)
        }, for: .touchUpInside)

        stack.addArrangedSubview(badge)
        stack.addArrangedSubview(title)
        stack.addArrangedSubview(message)
        stack.addArrangedSubview(btn)

        card.addSubview(stack)
        NSLayoutConstraint.activate([
            card.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12),
            card.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12),
            card.centerYAnchor.constraint(equalTo: root.centerYAnchor),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16)
        ])

        return root
    }

    @MainActor
    public func destroyView(surfaceId: String, view: UIView) {
        actionCounts.removeValue(forKey: surfaceId)
    }
}
