import Foundation

/// High-level coordinator owning the shared localhost WebSocket server and all active Mode A surface sessions.
public final class NativeSurfaceManager {
    public static let shared = NativeSurfaceManager()

    private let server = LocalWebSocketServer()
    private let lock = NSLock()
    private var sessions: [String: NativeSurfaceSession] = [:]
    private var didRegisterBuiltins = false

    private init() {
        server.onClientConnected = { [weak self] surfaceId, clientId in
            self?.session(for: surfaceId)?.handleClientConnected(clientId: clientId)
        }
        server.onInputEvent = { [weak self] surfaceId, event in
            self?.session(for: surfaceId)?.handleInput(event)
        }
    }

    public func ensureBuiltinsRegistered() {
        lock.lock()
        defer { lock.unlock() }
        guard !didRegisterBuiltins else { return }
        didRegisterBuiltins = true

        NativeSurfaceRegistry.shared.registerProducer(type: "demo-metal") { MetalShaderProducer() }
        NativeSurfaceRegistry.shared.registerProducer(type: "demo-camera") { CameraSurfaceProducer() }
        NativeSurfaceRegistry.shared.registerProducer(type: "native-view-canvas") { UIViewSurfaceProducer() }
    }

    public func ensureTransportRunning() throws -> (port: UInt16, token: String) {
        ensureBuiltinsRegistered()
        let port = try server.start()
        return (port, server.authToken)
    }

    public func startSurface(producerType: String, config: NativeSurfaceConfig) throws -> (port: UInt16, token: String) {
        let transport = try ensureTransportRunning()

        guard let producer = NativeSurfaceRegistry.shared.makeProducer(type: producerType) else {
            throw NSError(
                domain: "CapgoNativeSurface.Manager",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "Unknown NativeSurfaceProducer '\(producerType)'. Registered: \(NativeSurfaceRegistry.shared.registeredProducerTypes())"]
            )
        }

        stopSurface(surfaceId: config.surfaceId)

        let session = NativeSurfaceSession(config: config, producer: producer, server: server)
        lock.lock()
        sessions[config.surfaceId] = session
        lock.unlock()

        do {
            try session.start()
        } catch {
            lock.lock()
            if sessions[config.surfaceId] === session { sessions.removeValue(forKey: config.surfaceId) }
            lock.unlock()
            session.stop()
            throw error
        }

        return transport
    }

    public func sendCommand(surfaceId: String, command: String, payload: [String: String]) throws -> [String: Any]? {
        guard let session = session(for: surfaceId) else {
            throw NSError(
                domain: "CapgoNativeSurface.Manager",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "No active surface session for '\(surfaceId)'"]
            )
        }
        return session.handleCommand(command, payload: payload)
    }

    public func stopSurface(surfaceId: String) {
        lock.lock()
        let existing = sessions.removeValue(forKey: surfaceId)
        lock.unlock()
        existing?.stop()
    }

    public func stopAll() {
        lock.lock()
        let all = Array(sessions.values)
        sessions.removeAll()
        lock.unlock()
        for session in all {
            session.stop()
        }
    }

    private func session(for surfaceId: String) -> NativeSurfaceSession? {
        lock.lock()
        defer { lock.unlock() }
        return sessions[surfaceId]
    }
}
