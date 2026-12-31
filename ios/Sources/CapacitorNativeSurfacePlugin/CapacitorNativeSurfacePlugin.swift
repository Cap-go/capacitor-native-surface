import Capacitor
#if SWIFT_PACKAGE
@_exported import CapgoNativeSurfaceCore
#endif
import Foundation
import UIKit

@objc(CapacitorNativeSurfacePlugin)
public class CapacitorNativeSurfacePlugin: CAPPlugin, CAPBridgedPlugin {
    private let pluginVersion = "9.0.1"

    public let identifier = "CapacitorNativeSurfacePlugin"
    public let jsName = "NativeSurface"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getPluginVersion", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getTransportInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listProducers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listViewProviders", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startSurface", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSurface", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sendSurfaceCommand", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mountNativeView", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tapGlass", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateNativeView", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unmountNativeView", returnType: CAPPluginReturnPromise)
    ]

    private var nativeViewHost: NativeViewHost?

    /// Registers the NativeSurface bridge when the app does not list it. Plugins built on Native Surface call
    /// this from `load()`, so apps never install or register Native Surface themselves.
    public static func ensureRegistered(on bridge: CAPBridgeProtocol?) {
        guard let bridge, bridge.plugin(withName: "NativeSurface") == nil else { return }
        bridge.registerPluginInstance(CapacitorNativeSurfacePlugin())
    }
    private let demoGlassProvider = DemoNativeGlassViewProvider()
    private let demoPopupProvider = DemoNativePopupViewProvider()

    override public func load() {
        super.load()
        NativeSurfaceManager.shared.ensureBuiltinsRegistered()
        demoGlassProvider.onNativeTap = { [weak self] surfaceId, count in
            self?.notifyListeners("nativeViewEvent", data: [
                "surfaceId": surfaceId,
                "event": "tap",
                "count": count
            ])
        }
        demoPopupProvider.onAction = { [weak self] surfaceId, action, count in
            self?.notifyListeners("nativeViewEvent", data: [
                "surfaceId": surfaceId,
                "event": action,
                "count": count
            ])
        }
        NativeSurfaceRegistry.shared.registerViewProvider(demoGlassProvider)
        NativeSurfaceRegistry.shared.registerViewProvider(demoPopupProvider)
        DispatchQueue.main.async { [weak self] in
            self?.nativeViewHost = NativeViewHost()
        }
    }

    @objc func getPluginVersion(_ call: CAPPluginCall) {
        call.resolve(["version": pluginVersion])
    }

    deinit {
        NativeSurfaceManager.shared.stopAll()
    }

    @objc func getTransportInfo(_ call: CAPPluginCall) {
        do {
            let info = try NativeSurfaceManager.shared.ensureTransportRunning()
            call.resolve([
                "port": Int(info.port),
                "token": info.token,
                "platform": "ios",
                "supportsHardwareEncode": true,
                "supportsSameLayer": true
            ])
        } catch {
            call.reject("Failed to start local transport: \(error.localizedDescription)")
        }
    }

    @objc func listProducers(_ call: CAPPluginCall) {
        NativeSurfaceManager.shared.ensureBuiltinsRegistered()
        call.resolve([
            "producers": NativeSurfaceRegistry.shared.registeredProducerTypes()
        ])
    }

    @objc func listViewProviders(_ call: CAPPluginCall) {
        NativeSurfaceManager.shared.ensureBuiltinsRegistered()
        call.resolve([
            "viewProviders": NativeSurfaceRegistry.shared.registeredViewProviderTypes()
        ])
    }

    @objc func startSurface(_ call: CAPPluginCall) {
        guard let surfaceId = call.getString("surfaceId"), !surfaceId.isEmpty else {
            call.reject("surfaceId is required")
            return
        }
        let producer = call.getString("producer") ?? "demo-metal"
        let width = call.getInt("width") ?? 640
        let height = call.getInt("height") ?? 480
        let fps = call.getInt("fps") ?? 60
        let bitrate = call.getInt("bitrate") ?? 12_000_000
        let stackedAlpha = call.getBool("alpha") ?? false

        var options: [String: String] = [:]
        if let rawOpts = call.getObject("options") {
            for (k, v) in rawOpts {
                options[k] = "\(v)"
            }
        }

        let config = NativeSurfaceConfig(
            surfaceId: surfaceId,
            width: width,
            height: height,
            fps: fps,
            bitrate: bitrate,
            stackedAlpha: stackedAlpha,
            options: options
        )

        do {
            let info = try NativeSurfaceManager.shared.startSurface(producerType: producer, config: config)
            call.resolve([
                "surfaceId": surfaceId,
                "port": Int(info.port),
                "token": info.token,
                "width": config.width,
                "height": config.height,
                "codedHeight": config.codedHeight,
                "stackedAlpha": config.stackedAlpha
            ])
        } catch {
            call.reject("Failed to start surface '\(surfaceId)': \(error.localizedDescription)")
        }
    }

    @objc func stopSurface(_ call: CAPPluginCall) {
        guard let surfaceId = call.getString("surfaceId"), !surfaceId.isEmpty else {
            call.reject("surfaceId is required")
            return
        }
        NativeSurfaceManager.shared.stopSurface(surfaceId: surfaceId)
        call.resolve()
    }

    @objc func sendSurfaceCommand(_ call: CAPPluginCall) {
        guard let surfaceId = call.getString("surfaceId"), !surfaceId.isEmpty else {
            call.reject("surfaceId is required")
            return
        }
        guard let command = call.getString("command"), !command.isEmpty else {
            call.reject("command is required")
            return
        }
        var payload: [String: String] = [:]
        if let rawPayload = call.getObject("payload") {
            for (k, v) in rawPayload {
                payload[k] = "\(v)"
            }
        }
        do {
            let result = try NativeSurfaceManager.shared.sendCommand(
                surfaceId: surfaceId,
                command: command,
                payload: payload
            )
            call.resolve([
                "result": result ?? [:]
            ])
        } catch {
            call.reject("Failed to send command '\(command)' to '\(surfaceId)': \(error.localizedDescription)")
        }
    }

    // MARK: - Mode B (True Native View Host)

    @objc func mountNativeView(_ call: CAPPluginCall) {
        guard let surfaceId = call.getString("surfaceId"), !surfaceId.isEmpty else {
            call.reject("surfaceId is required")
            return
        }
        let viewType = call.getString("viewType") ?? "demo-native-glass"
        let placementRaw = call.getString("placement") ?? "same-layer"
        let placement = NativeViewHost.Placement(rawValue: placementRaw) ?? .sameLayer
        guard let rect = parseRect(call.getObject("rect")) else {
            call.reject("rect { x, y, width, height } is required")
            return
        }
        let scrollRect = parseRect(call.getObject("scrollContainerRect"))
        var options: [String: String] = [:]
        if let rawOpts = call.getObject("options") {
            for (k, v) in rawOpts {
                options[k] = "\(v)"
            }
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self, let webView = self.webView else {
                call.reject("WebView unavailable")
                return
            }
            if self.nativeViewHost == nil {
                self.nativeViewHost = NativeViewHost()
            }
            do {
                let resolved = try self.nativeViewHost!.mount(
                    surfaceId: surfaceId,
                    viewType: viewType,
                    in: webView,
                    rect: rect,
                    scrollContainerRect: scrollRect,
                    placement: placement,
                    options: options
                )
                call.resolve([
                    "surfaceId": surfaceId,
                    "resolvedPlacement": resolved
                ])
            } catch {
                call.reject("mountNativeView failed: \(error.localizedDescription)")
            }
        }
    }

    @objc func tapGlass(_ call: CAPPluginCall) {
        guard let id = call.getString("surfaceId") else { return call.reject("Missing surfaceId") }
        DispatchQueue.main.async { [weak self] in
            self?.demoGlassProvider.tap(surfaceId: id)
            call.resolve()
        }
    }

    @objc func updateNativeView(_ call: CAPPluginCall) {
        guard let surfaceId = call.getString("surfaceId"),
              let rect = parseRect(call.getObject("rect")) else {
            call.reject("surfaceId and rect are required")
            return
        }
        let documentRect = parseRect(call.getObject("documentRect"))
        let clipRect = parseRect(call.getObject("clipRect"))
        let visible = call.getBool("visible") ?? true

        DispatchQueue.main.async { [weak self] in
            guard let self = self, let webView = self.webView else {
                call.resolve()
                return
            }
            self.nativeViewHost?.update(surfaceId: surfaceId, in: webView, rect: rect, clipRect: clipRect, visible: visible, documentRect: documentRect)
            call.resolve()
        }
    }

    @objc func unmountNativeView(_ call: CAPPluginCall) {
        guard let surfaceId = call.getString("surfaceId") else {
            call.reject("surfaceId is required")
            return
        }
        DispatchQueue.main.async { [weak self] in
            self?.nativeViewHost?.unmount(surfaceId: surfaceId)
            call.resolve()
        }
    }

    private func parseRect(_ obj: JSObject?) -> CGRect? {
        guard let obj = obj,
              let x = obj["x"] as? Double,
              let y = obj["y"] as? Double,
              let width = obj["width"] as? Double,
              let height = obj["height"] as? Double else {
            return nil
        }
        return CGRect(x: x, y: y, width: width, height: height)
    }
}
