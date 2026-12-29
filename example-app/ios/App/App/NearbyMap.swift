import CapgoNativeSurfaceCore
import MapKit
import CoreVideo
import QuartzCore

// Equal-area sampling across a 3 km disk, including at the date line.
enum NearbyPins {
    static func generate(around center: CLLocationCoordinate2D) -> [CLLocationCoordinate2D] {
        let lat = center.latitude * .pi / 180
        let lon = center.longitude * .pi / 180
        return (0..<5000).map { _ in
            let distance = 3000 * sqrt(Double.random(in: 0...1)) / 6_371_000
            let angle = Double.random(in: 0..<(2 * .pi))
            let y = asin(min(1, max(-1, sin(lat) * cos(distance) + cos(lat) * sin(distance) * cos(angle))))
            let x = lon + atan2(sin(angle) * sin(distance) * cos(lat), cos(distance) - sin(lat) * sin(y))
            return CLLocationCoordinate2D(latitude: y * 180 / .pi, longitude: atan2(sin(x), cos(x)) * 180 / .pi)
        }
    }
}


final class NearbyMapProducer: NSObject, NativeSurfaceProducer, CLLocationManagerDelegate {
    let producerType = "demo-nearby-map"
    private weak var sink: NativeSurfaceSink?
    private var location: CLLocationManager?
    private var waiting = true
    private var timeout: Task<Void, Never>?
    private var snapshotter: MKMapSnapshotter?
    private var refresh: DispatchWorkItem?
    private let render = DispatchQueue(label: "bench.map.render", qos: .userInteractive)
    private var origin: CLLocationCoordinate2D?
    private var pins = [CLLocationCoordinate2D]()
    private var center = MKMapPoint()
    private var units = 1.0
    private var initialUnits = 1.0
    private var size = CGSize.zero
    private var image: UIImage?
    private var imageRect = MKMapRect.null
    private var generation = 0
    private var sample = false
    private var hits = [(point: CGPoint, count: Int, id: Int)]()
    private var selection: Int?
    private var fingers = Set<UInt8>()
    private var last = CGPoint.zero
    private var down = CGPoint.zero
    private var moved = false
    private var pinch = 1.0
    private var drawing = false
    private var dirty = false
    private var heartbeat: Timer?
    private var latestFrame: CVPixelBuffer?

    func start(config: NativeSurfaceConfig, sink: NativeSurfaceSink) throws {
        self.sink = sink
        DispatchQueue.main.async { [weak self] in
            guard let self, self.sink != nil else { return }
            self.size = CGSize(width: config.width, height: config.height)
            self.location = CLLocationManager()
            self.location?.desiredAccuracy = kCLLocationAccuracyHundredMeters
            self.location?.delegate = self
            // Give late WebSocket clients a fresh keyframe even when the map is idle.
            self.heartbeat = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { [weak self] _ in
                guard let self, self.fingers.isEmpty, !self.drawing, let frame = self.latestFrame else { return }
                self.sink?.requestKeyFrame()
                self.sink?.pushPixelBuffer(frame, presentationTimeMs: CACurrentMediaTime() * 1000)
            }
            self.draw()
        }
    }

    func stop() {
        DispatchQueue.main.async { [self] in
            sink = nil
            waiting = false
            heartbeat?.invalidate()
            timeout?.cancel()
            refresh?.cancel()
            snapshotter?.cancel()
            location?.delegate = nil
            location?.stopUpdatingLocation()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard waiting else { return }
        switch manager.authorizationStatus {
        case .notDetermined:
            manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse:
            manager.requestLocation()
            timeout?.cancel()
            timeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 12_000_000_000)
                if !Task.isCancelled { self?.display(nil) }
            }
        default:
            display(nil)
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        display(locations.last(where: { $0.horizontalAccuracy >= 0 && abs($0.timestamp.timeIntervalSinceNow) < 120 })?.coordinate)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        display(nil)
    }

    private func display(_ coordinate: CLLocationCoordinate2D?) {
        guard waiting else { return }
        waiting = false
        timeout?.cancel()
        location?.delegate = nil
        location?.stopUpdatingLocation()
        sample = coordinate == nil
        let home = coordinate ?? CLLocationCoordinate2D(latitude: 32.65, longitude: -16.91)
        origin = home
        center = MKMapPoint(home)
        initialUnits = MKMapPointsPerMeterAtLatitude(home.latitude) * 7200 / min(size.width, size.height)
        units = initialUnits
        pins = NearbyPins.generate(around: home)
        scheduleMap()
    }

    func resize(width: Int, height: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let old = min(self.size.width, self.size.height)
            self.latestFrame = nil
            self.size = CGSize(width: width, height: height)
            let ratio = old / min(self.size.width, self.size.height)
            self.units *= ratio
            self.initialUnits *= ratio
            self.draw()
            self.scheduleMap()
        }
    }

    private func scheduleMap() {
        guard origin != nil, sink != nil else { return }
        generation += 1
        let version = generation
        refresh?.cancel()
        snapshotter?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.generation == version, self.sink != nil else { return }
            let options = MKMapSnapshotter.Options()
            // Extra map area keeps the edges filled while dragging.
            let w = self.size.width * self.units * 1.5
            let h = self.size.height * self.units * 1.5
            let bounds = MKMapRect(x: self.center.x - w/2, y: self.center.y - h/2, width: w, height: h)
            options.mapRect = bounds
            options.size = CGSize(width: self.size.width * 0.75, height: self.size.height * 0.75)
            options.scale = 2
            options.pointOfInterestFilter = .excludingAll
            let job = MKMapSnapshotter(options: options)
            self.snapshotter = job
            job.start { [weak self] snapshot, _ in
                guard let self, self.generation == version, self.sink != nil else { return }
                self.snapshotter = nil
                guard let snapshot else {
                    self.refresh = nil
                    self.draw()
                    return
                }
                self.image = snapshot.image
                self.imageRect = bounds
                self.sink?.requestKeyFrame()
                self.draw()
            }
        }
        refresh = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
    }

    func handleInput(_ event: SurfaceInputEvent) {
        DispatchQueue.main.async { [weak self] in self?.input(event) }
    }

    private func input(_ event: SurfaceInputEvent) {
        guard origin != nil, sink != nil else { return }
        let point = CGPoint(x: CGFloat(event.x) * size.width, y: CGFloat(event.y) * size.height)
        let mid = CGPoint(x: size.width/2, y: size.height/2)
        switch event.type {
        case .pointerDown:
            fingers.insert(event.pointerId)
            down = point
            last = point
            moved = fingers.count > 1
            pinch = 1
            return
        case .pointerMove:
            guard fingers.count == 1, pinch == 1 else { return }
            if !moved && hypot(point.x - down.x, point.y - down.y) < 10 { return }
            moved = true
            center.x -= (point.x - last.x) * units
            center.y -= (point.y - last.y) * units
            last = point
        case .pinch:
            let factor = max(0.01, Double(event.param1))
            let next = min(initialUnits * 4, max(initialUnits / 256, units * pinch / factor))
            center.x += (point.x - mid.x) * (units - next)
            center.y += (point.y - mid.y) * (units - next)
            units = next
            pinch = factor
            moved = true
        case .pointerUp, .pointerCancel:
            fingers.remove(event.pointerId)
            guard fingers.isEmpty else { return }
            if !moved && event.type == .pointerUp, let hit = hits.first(where: { hypot($0.point.x-point.x, $0.point.y-point.y) < 42 }) {
                if hit.count > 1 {
                    center.x += (hit.point.x - mid.x) * units
                    center.y += (hit.point.y - mid.y) * units
                    units = max(initialUnits / 256, units / 3)
                    selection = nil
                } else {
                    selection = hit.id
                }
            } else { selection = nil }
            if moved || selection == nil || image == nil { scheduleMap() }
        default: return
        }
        draw()
    }

    private func draw() {
        guard sink != nil else { return }
        if drawing { dirty = true; return }
        drawing = true
        dirty = false
        let size = size, units = units, center = center, image = image, rect = imageRect
        let pins = pins, origin = origin, selection = selection
        let status = waiting ? "Finding your location…" : (image == nil
            ? (refresh == nil ? "Map unavailable · tap to retry" : "Loading Apple Maps…")
            : (selection.map { "Sample pin #\($0)" } ?? (sample ? "Sample · Funchal" : "Near you") + " · 5,000 pins"))
        render.async { [weak self] in
            var buffer: CVPixelBuffer?
            let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
            CVPixelBufferCreate(nil, Int(size.width), Int(size.height), kCVPixelFormatType_32BGRA, attrs, &buffer)
            var targets = [(point: CGPoint, count: Int, id: Int)]()
            if let buffer {
                CVPixelBufferLockBaseAddress(buffer, [])
                if let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: Int(size.width), height: Int(size.height),
                    bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue) {
                    ctx.translateBy(x: 0, y: size.height)
                    ctx.scaleBy(x: 1, y: -1)
                    UIGraphicsPushContext(ctx)
                    defer { UIGraphicsPopContext() }
                    func project(_ p: MKMapPoint) -> CGPoint {
                        var dx = p.x - center.x
                        dx -= (dx / MKMapRect.world.width).rounded() * MKMapRect.world.width
                        return CGPoint(x: size.width/2 + dx/units, y: size.height/2 + (p.y-center.y)/units)
                    }
                    func label(_ text: String, _ p: CGPoint, _ color: UIColor, _ font: CGFloat) {
                        let attrs: [NSAttributedString.Key: Any] = [.font: UIFont.boldSystemFont(ofSize: font), .foregroundColor: UIColor.white]
                        let s = (text as NSString).size(withAttributes: attrs)
                        let box = CGRect(x: p.x-s.width/2, y: p.y-s.height/2, width: s.width, height: s.height)
                        color.setFill()
                        UIBezierPath(roundedRect: box.insetBy(dx: -12, dy: -7), cornerRadius: 22).fill()
                        (text as NSString).draw(in: box, withAttributes: attrs)
                    }
                    let bounds = CGRect(origin: .zero, size: size)
                    UIColor(white: 0.13, alpha: 1).setFill()
                    ctx.fill(bounds)
                    if let image, let origin {
                        image.draw(in: CGRect(origin: project(rect.origin), size: CGSize(width: rect.width/units, height: rect.height/units)))
                        var groups = [Int: (point: CGPoint, count: Int, id: Int)]()
                        for (i,pin) in pins.enumerated() {
                            let p = project(MKMapPoint(pin))
                            guard bounds.contains(p) else { continue }
                            let key = Int(p.y / 78) * 10000 + Int(p.x / 78)
                            var g = groups[key] ?? (.zero, 0, i+1)
                            g.point.x += p.x
                            g.point.y += p.y
                            g.count += 1
                            groups[key] = g
                        }
                        for var g in groups.values {
                            g.point.x /= CGFloat(g.count)
                            g.point.y /= CGFloat(g.count)
                            targets.append(g)
                            if g.count == 1 {
                                UIColor.white.setFill()
                                ctx.fillEllipse(in: CGRect(x:g.point.x-14,y:g.point.y-14,width:28,height:28))
                                (selection == g.id ? UIColor.systemPink : UIColor.systemTeal).setFill()
                                ctx.fillEllipse(in: CGRect(x:g.point.x-10,y:g.point.y-10,width:20,height:20))
                            } else {
                                label(String(g.count), g.point, .systemBlue, 22)
                            }
                        }
                        let home = project(MKMapPoint(origin))
                        UIColor.systemOrange.setFill()
                        ctx.fillEllipse(in: CGRect(x:home.x-12,y:home.y-12,width:24,height:24))
                        label(" Maps", CGPoint(x: 70, y: size.height - 32), UIColor.black.withAlphaComponent(0.7), 20)
                    }
                    label(status, CGPoint(x: size.width/2, y: 38), UIColor.black.withAlphaComponent(0.78), 23)
                }
                CVPixelBufferUnlockBaseAddress(buffer, [])
            }
            let frame = buffer, renderedHits = targets
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.drawing = false
                if let frame, self.size == size {
                    self.latestFrame = frame
                    self.hits = renderedHits
                    self.sink?.pushPixelBuffer(frame, presentationTimeMs: CACurrentMediaTime() * 1000)
                }
                if self.dirty { self.draw() }
            }
        }
    }
}
