import Foundation
import UIKit
import WebKit

/// Mode B: True Native View Host (for AdMob, MKMapView, UIVisualEffectView, DRM video).
/// Zero private Apple APIs, zero Rust PNG encoder, zero disk I/O.
/// Supports:
/// - `same-layer`: embeds directly into the uniquely matched WKWebView overflow `UIScrollView`
///   so DOM scrolling and z-index work natively without screenshot swapping.
/// - `overlay`: attaches to `webView.scrollView` above web content with optional CALayer clipping.
/// - `underlay`: attaches behind a transparent `WKWebView`.
@MainActor
public final class NativeViewHost {
    public enum Placement: String {
        case sameLayer = "same-layer"
        case overlay = "overlay"
        case underlay = "underlay"
    }

    private struct MountedEntry {
        let surfaceId: String
        let viewType: String
        let container: UIView
        let contentView: UIView
        let placement: Placement
        let resolvedPlacement: Placement
        weak var provider: NativeViewProvider?
    }

    private var mounted: [String: MountedEntry] = [:]

    public init() {}

    public func mount(
        surfaceId: String,
        viewType: String,
        in webView: WKWebView,
        rect: CGRect,
        scrollContainerRect: CGRect?,
        placement: Placement,
        options: [String: String]
    ) throws -> String {
        unmount(surfaceId: surfaceId)

        guard let provider = NativeSurfaceRegistry.shared.viewProvider(type: viewType) else {
            throw NSError(
                domain: "CapgoNativeSurface.NativeViewHost",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "No NativeViewProvider registered for '\(viewType)'"]
            )
        }

        let contentView = provider.createView(surfaceId: surfaceId, options: options)
        let container = UIView(frame: rect)
        container.clipsToBounds = true
        container.backgroundColor = .clear
        contentView.frame = container.bounds
        contentView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(contentView)

        var resolved: Placement = placement

        switch placement {
        case .sameLayer:
            if let scrollTarget = findUniqueOverflowScrollView(in: webView, matching: scrollContainerRect ?? rect) {
                container.frame = CGRect(
                    x: rect.minX - scrollTarget.convert(scrollTarget.bounds, to: webView).minX + scrollTarget.contentOffset.x,
                    y: rect.minY - scrollTarget.convert(scrollTarget.bounds, to: webView).minY + scrollTarget.contentOffset.y,
                    width: rect.width,
                    height: rect.height
                )
                scrollTarget.addSubview(container)
                resolved = .sameLayer
            } else {
                // Safe public fallback: attach to webView.scrollView
                attachToScrollView(container, webView: webView, viewportRect: rect)
                resolved = .overlay
            }
        case .overlay:
            attachToScrollView(container, webView: webView, viewportRect: rect)
            resolved = .overlay
        case .underlay:
            if let superview = webView.superview {
                webView.isOpaque = false
                webView.backgroundColor = .clear
                webView.scrollView.backgroundColor = .clear
                if viewType == "demo-native-glass" {
                    container.backgroundColor = UIColor(red: 0.08, green: 0.36, blue: 0.57, alpha: 1)
                    container.layer.cornerRadius = 20
                    container.frame = rect.offsetBy(dx: webView.scrollView.contentOffset.x, dy: webView.scrollView.contentOffset.y)
                    webView.scrollView.insertSubview(container, at: 0)
                } else {
                    container.frame = webView.convert(rect, to: superview)
                    superview.insertSubview(container, belowSubview: webView)
                }
            }
            resolved = .underlay
        }

        mounted[surfaceId] = MountedEntry(
            surfaceId: surfaceId,
            viewType: viewType,
            container: container,
            contentView: contentView,
            placement: placement,
            resolvedPlacement: resolved,
            provider: provider
        )
        return resolved.rawValue
    }

    public func update(
        surfaceId: String,
        in webView: WKWebView,
        rect: CGRect,
        clipRect: CGRect?,
        visible: Bool,
        documentRect: CGRect? = nil
    ) {
        guard let entry = mounted[surfaceId] else { return }
        entry.container.isHidden = !visible

        switch entry.resolvedPlacement {
        case .sameLayer:
            if let scrollView = entry.container.superview as? UIScrollView {
                let scrollOrigin = scrollView.convert(scrollView.bounds, to: webView).origin
                entry.container.frame = CGRect(
                    x: rect.minX - scrollOrigin.x + scrollView.contentOffset.x,
                    y: rect.minY - scrollOrigin.y + scrollView.contentOffset.y,
                    width: rect.width,
                    height: rect.height
                )
            }
        case .overlay:
            let offset = webView.scrollView.contentOffset
            entry.container.frame = CGRect(
                x: rect.minX + offset.x,
                y: rect.minY + offset.y,
                width: rect.width,
                height: rect.height
            )
        case .underlay:
            if entry.container.superview === webView.scrollView {
                // Do not mix a stale JS viewport rect with a newer native scroll offset.
                entry.container.frame = documentRect ?? rect.offsetBy(dx: webView.scrollView.contentOffset.x, dy: webView.scrollView.contentOffset.y)
            } else if let superview = webView.superview {
                entry.container.frame = webView.convert(rect, to: superview)
            }
        }

        if let clip = clipRect {
            let localClip = CGRect(
                x: clip.minX - rect.minX,
                y: clip.minY - rect.minY,
                width: clip.width,
                height: clip.height
            )
            let mask = CAShapeLayer()
            mask.path = UIBezierPath(rect: localClip).cgPath
            entry.container.layer.mask = mask
        } else {
            entry.container.layer.mask = nil
        }
    }

    public func unmount(surfaceId: String) {
        guard let entry = mounted.removeValue(forKey: surfaceId) else { return }
        entry.provider?.destroyView(surfaceId: surfaceId, view: entry.contentView)
        entry.container.removeFromSuperview()
    }

    public func unmountAll() {
        for id in Array(mounted.keys) {
            unmount(surfaceId: id)
        }
    }

    private func attachToScrollView(_ container: UIView, webView: WKWebView, viewportRect: CGRect) {
        let offset = webView.scrollView.contentOffset
        container.frame = CGRect(
            x: viewportRect.minX + offset.x,
            y: viewportRect.minY + offset.y,
            width: viewportRect.width,
            height: viewportRect.height
        )
        webView.scrollView.addSubview(container)
    }

    /// Public-API-only traversal of WKWebView's internal overflow `UIScrollView`s (no private class names).
    private func findUniqueOverflowScrollView(in webView: WKWebView, matching targetRect: CGRect) -> UIScrollView? {
        var matches: [UIScrollView] = []
        func walk(_ view: UIView) {
            if let scroll = view as? UIScrollView, scroll !== webView.scrollView, !scroll.isHidden, scroll.window != nil {
                let frameInWeb = scroll.convert(scroll.bounds, to: webView)
                if abs(frameInWeb.minX - targetRect.minX) < 3,
                   abs(frameInWeb.minY - targetRect.minY) < 3,
                   abs(frameInWeb.width - targetRect.width) < 3,
                   abs(frameInWeb.height - targetRect.height) < 3 {
                    matches.append(scroll)
                }
            }
            for child in view.subviews {
                walk(child)
            }
        }
        walk(webView)
        return matches.count == 1 ? matches[0] : nil
    }
}

/// Built-in Mode B demo view: genuine native iOS `UIVisualEffectView` blur/glass card with a native UIButton.
public final class DemoNativeGlassViewProvider: NativeViewProvider {
    public let viewType = "demo-native-glass"
    public var onNativeTap: ((String, Int) -> Void)?
    @MainActor private var buttons = [String: UIButton]()

    @MainActor public func tap(surfaceId: String) {
        buttons[surfaceId]?.sendActions(for: .touchUpInside)
    }

    @MainActor public func destroyView(surfaceId: String, view: UIView) {
        buttons.removeValue(forKey: surfaceId)
        tapCounts.removeValue(forKey: surfaceId)
    }

    private var tapCounts: [String: Int] = [:]

    public init() {}

    @MainActor
    public func createView(surfaceId: String, options: [String: String]) -> UIView {
        let blur = UIBlurEffect(style: .systemUltraThinMaterialDark)
        let effectView = UIVisualEffectView(effect: blur)
        effectView.layer.cornerRadius = 20
        effectView.clipsToBounds = true
        effectView.layer.borderWidth = 1
        effectView.layer.borderColor = UIColor.white.withAlphaComponent(0.25).cgColor

        let stack = UIStackView()
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false

        let title = UILabel()
        title.text = options["title"] ?? "Real Native UIVisualEffectView"
        title.font = .systemFont(ofSize: 15, weight: .semibold)
        title.textColor = .white

        let subtitle = UILabel()
        subtitle.text = "Mode B · Zero PNGs · Zero Private APIs"
        subtitle.font = .systemFont(ofSize: 12, weight: .regular)
        subtitle.textColor = UIColor.white.withAlphaComponent(0.75)

        let button = UIButton(type: .system)
        button.setTitle("Native UIButton Tap (0)", for: .normal)
        button.setTitleColor(.white, for: .normal)
        button.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.85)
        button.layer.cornerRadius = 10
        button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 16, bottom: 8, right: 16)
        button.addAction(UIAction { [weak self, weak button] _ in
            guard let self = self else { return }
            let next = (self.tapCounts[surfaceId] ?? 0) + 1
            self.tapCounts[surfaceId] = next
            button?.setTitle("Native UIButton Tap (\(next))", for: .normal)
            self.onNativeTap?(surfaceId, next)
        }, for: .touchUpInside)

        stack.addArrangedSubview(title)
        stack.addArrangedSubview(subtitle)
        stack.addArrangedSubview(button)
        buttons[surfaceId] = button

        effectView.contentView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: effectView.contentView.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: effectView.contentView.centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: effectView.contentView.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: effectView.contentView.trailingAnchor, constant: -12)
        ])

        return effectView
    }
}
