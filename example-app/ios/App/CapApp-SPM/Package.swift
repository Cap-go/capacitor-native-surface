// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "symlinks/capacitor-ios"),
        .package(name: "CapgoCapacitorNativeSurface", path: "../../../node_modules/@capgo/capacitor-native-surface"),
        .package(name: "CapgoCapacitorNativeShader", path: "../../../node_modules/@capgo/capacitor-native-shader"),
        .package(name: "CapgoCapacitorNative3d", path: "../../../node_modules/@capgo/capacitor-native-3d"),
        .package(name: "CapgoCapacitorNativePopup", path: "../../../node_modules/@capgo/capacitor-native-popup"),
        .package(name: "CapgoCapacitorNativeCharts", path: "../../../node_modules/@capgo/capacitor-native-charts"),
        .package(name: "CapgoCapacitorNativeLottie", path: "../../../node_modules/@capgo/capacitor-native-lottie")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                .product(name: "CapgoCapacitorNativeSurface", package: "CapgoCapacitorNativeSurface"),
                .product(name: "CapgoCapacitorNativeShader", package: "CapgoCapacitorNativeShader"),
                .product(name: "CapgoCapacitorNative3d", package: "CapgoCapacitorNative3d"),
                .product(name: "CapgoCapacitorNativePopup", package: "CapgoCapacitorNativePopup"),
                .product(name: "CapgoCapacitorNativeCharts", package: "CapgoCapacitorNativeCharts"),
                .product(name: "CapgoCapacitorNativeLottie", package: "CapgoCapacitorNativeLottie")
            ]
        )
    ]
)
