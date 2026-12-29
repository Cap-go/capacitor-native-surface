// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CapgoCapacitorNativeSurface",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CapgoNativeSurfaceCore",
            targets: ["CapgoNativeSurfaceCore"]
        ),
        .library(
            name: "CapgoCapacitorNativeSurface",
            targets: ["CapacitorNativeSurfacePlugin"]
        )
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")
    ],
    targets: [
        .target(
            name: "CapgoNativeSurfaceCore",
            dependencies: [],
            path: "ios/Sources/CapgoNativeSurfaceCore",
            linkerSettings: [
                .linkedFramework("Metal"),
                .linkedFramework("VideoToolbox"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("CoreVideo"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("Network"),
                .linkedFramework("WebKit"),
                .linkedFramework("UIKit")
            ]
        ),
        .target(
            name: "CapacitorNativeSurfacePlugin",
            dependencies: [
                "CapgoNativeSurfaceCore",
                .product(name: "Capacitor", package: "capacitor"),
            ],
            path: "ios/Sources/CapacitorNativeSurfacePlugin"
        ),
        .testTarget(
            name: "CapacitorNativeSurfacePluginTests",
            dependencies: ["CapgoNativeSurfaceCore", "CapacitorNativeSurfacePlugin"],
            path: "ios/Tests/CapacitorNativeSurfacePluginTests"
        )
    ]
)
