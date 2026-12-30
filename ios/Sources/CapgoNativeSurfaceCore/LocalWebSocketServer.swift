import Foundation
import Network
import Security

/// Zero-dependency localhost WebSocket server built on Apple Network.framework (`NWProtocolWebSocket`).
/// Authenticates clients during the WebSocket handshake via subprotocol `cnsf.<token>.<surfaceId>`.
public final class LocalWebSocketServer {
    public private(set) var port: UInt16 = 0
    public let authToken: String

    public var onClientConnected: ((String, ObjectIdentifier) -> Void)?
    public var onClientDisconnected: ((String, ObjectIdentifier) -> Void)?
    public var onInputEvent: ((String, SurfaceInputEvent) -> Void)?

    private let queue = DispatchQueue(label: "app.capgo.nativesurface.ws", qos: .userInteractive)
    private var listener: NWListener?
    private let lifecycle = NSLock()
    private let lock = NSLock()
    private var clientsBySurface: [String: [ObjectIdentifier: NWConnection]] = [:]
    private var surfaceByClient: [ObjectIdentifier: String] = [:]

    public init() {
        self.authToken = Self.generateToken()
    }

    deinit {
        stop()
    }

    public func start() throws -> UInt16 {
        lifecycle.lock()
        defer { lifecycle.unlock() }
        if let existingPort = currentPortIfRunning() {
            return existingPort
        }

        let wsOptions = NWProtocolWebSocket.Options()
        wsOptions.autoReplyPing = true
        wsOptions.maximumMessageSize = 16 * 1024 * 1024

        // Network.framework copies the WebSocket options when creating the listener.
        wsOptions.setClientRequestHandler(queue) { [weak self] protocols, _ in
            guard let self, let selected = protocols.first(where: { self.parseAndValidateSubprotocol($0) != nil }) else {
                return NWProtocolWebSocket.Response(status: .reject, subprotocol: nil)
            }
            return NWProtocolWebSocket.Response(status: .accept, subprotocol: selected)
        }

        let tcpOptions = NWProtocolTCP.Options()
        tcpOptions.noDelay = true // Disable Nagle for <0.5ms frame delivery

        let params = NWParameters(tls: nil, tcp: tcpOptions)
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        params.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

        let newListener = try NWListener(using: params)
        let readySemaphore = DispatchSemaphore(value: 0)
        var startError: Error?

        newListener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                if let boundPort = newListener.port?.rawValue {
                    self?.lock.lock()
                    self?.port = boundPort
                    self?.lock.unlock()
                }
                readySemaphore.signal()
            case .failed(let error):
                startError = error
                readySemaphore.signal()
            default:
                break
            }
        }

        newListener.newConnectionHandler = { [weak self] connection in
            self?.acceptConnection(connection)
        }

        newListener.start(queue: queue)
        let waitResult = readySemaphore.wait(timeout: .now() + 3.0)
        if let error = startError {
            newListener.cancel()
            throw error
        }
        if waitResult == .timedOut || self.port == 0 {
            newListener.cancel()
            throw NSError(
                domain: "CapgoNativeSurface.LocalWebSocketServer",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "Timed out waiting for local WebSocket server to bind"]
            )
        }

        self.listener = newListener
        return self.port
    }

    public func stop() {
        lifecycle.lock()
        defer { lifecycle.unlock() }
        listener?.cancel()
        listener = nil

        lock.lock()
        let allConnections = clientsBySurface.values.flatMap { $0.values }
        clientsBySurface.removeAll()
        surfaceByClient.removeAll()
        port = 0
        lock.unlock()

        for conn in allConnections {
            conn.cancel()
        }
    }

    public func broadcast(surfaceId: String, packet: Data) {
        lock.lock()
        let connections = clientsBySurface[surfaceId].map { Array($0.values) } ?? []
        lock.unlock()

        guard !connections.isEmpty else { return }

        let metadata = NWProtocolWebSocket.Metadata(opcode: .binary)
        let context = NWConnection.ContentContext(identifier: "cnsf", metadata: [metadata])

        for conn in connections {
            conn.send(content: packet, contentContext: context, isComplete: true, completion: .contentProcessed { _ in })
        }
    }

    public func send(surfaceId: String, clientId: ObjectIdentifier, packet: Data) {
        lock.lock()
        let conn = clientsBySurface[surfaceId]?[clientId]
        lock.unlock()

        guard let conn = conn else { return }
        let metadata = NWProtocolWebSocket.Metadata(opcode: .binary)
        let context = NWConnection.ContentContext(identifier: "cnsf", metadata: [metadata])
        conn.send(content: packet, contentContext: context, isComplete: true, completion: .contentProcessed { _ in })
    }

    private func currentPortIfRunning() -> UInt16? {
        lock.lock()
        defer { lock.unlock() }
        return (listener != nil && port != 0) ? port : nil
    }

    private func acceptConnection(_ connection: NWConnection) {
        let connId = ObjectIdentifier(connection)
        connection.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                guard let metadata = connection.metadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata,
                      let selected = metadata.selectedSubprotocol,
                      let surfaceId = self.parseAndValidateSubprotocol(selected) else {
                    connection.cancel()
                    return
                }
                self.registerClient(connection, connId: connId, surfaceId: surfaceId)
                self.onClientConnected?(surfaceId, connId)
                self.receiveNext(connection, surfaceId: surfaceId)
            case .failed, .cancelled:
                self.unregisterClient(connId: connId)
            default:
                break
            }
        }

        connection.start(queue: queue)
    }

    private func receiveNext(_ connection: NWConnection, surfaceId: String) {
        connection.receiveMessage { [weak self] content, _, isComplete, error in
            guard let self = self else { return }
            if let data = content, !data.isEmpty, let event = SurfaceWire.decodeInputEvent(data) {
                self.onInputEvent?(surfaceId, event)
            }
            if error != nil || !isComplete && content == nil {
                connection.cancel()
                return
            }
            if connection.state == .ready {
                self.receiveNext(connection, surfaceId: surfaceId)
            }
        }
    }

    private func registerClient(_ connection: NWConnection, connId: ObjectIdentifier, surfaceId: String) {
        lock.lock()
        var map = clientsBySurface[surfaceId] ?? [:]
        map[connId] = connection
        clientsBySurface[surfaceId] = map
        surfaceByClient[connId] = surfaceId
        lock.unlock()
    }

    private func unregisterClient(connId: ObjectIdentifier) {
        lock.lock()
        guard let surfaceId = surfaceByClient.removeValue(forKey: connId) else {
            lock.unlock()
            return
        }
        clientsBySurface[surfaceId]?.removeValue(forKey: connId)
        if clientsBySurface[surfaceId]?.isEmpty == true {
            clientsBySurface.removeValue(forKey: surfaceId)
        }
        lock.unlock()
        onClientDisconnected?(surfaceId, connId)
    }

    /// Format: `cnsf.<hexToken>.<surfaceId>`
    private func parseAndValidateSubprotocol(_ proto: String) -> String? {
        let parts = proto.split(separator: ".", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "cnsf" else { return nil }
        guard String(parts[1]) == authToken else { return nil }
        let surfaceId = String(parts[2])
        return surfaceId.isEmpty ? nil : surfaceId
    }

    private static func generateToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}
