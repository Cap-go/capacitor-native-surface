# AGENTS.md

Guidance for AI agents and contributors working on `@capgo/capacitor-native-surface`.

## Overview

`@capgo/capacitor-native-surface` is a Capacitor 9 plugin and shared native rendering library providing:
- **Mode A (GPU → `<canvas>`)**: `CVPixelBuffer` / `Surface` → VideoToolbox / MediaCodec HW H.264 → loopback WebSocket → WebCodecs + WebGL2 (`NativeSurfaceProducer`, `UIViewSurfaceProducer`, `AndroidViewSurfaceProducer`).
- **Mode B (Same-Layer Native View Host)**: `NativeViewProvider` mounted via `same-layer`, `overlay`, or `underlay`.

## Verification

```bash
bun install
bun run lint
bun run verify:web
bun run verify:ios
bun run verify:android
```

## Rules

- Always support both SwiftPM (`CapgoNativeSurfaceCore` + `CapgoCapacitorNativeSurface`) and CocoaPods (`CapgoCapacitorNativeSurface.podspec`).
- Keep Java interop annotations (`@JvmStatic`, `NativeSurfaceProducerFactory`) on Android registry/manager APIs so both Java and Kotlin plugins can consume this library.
- Never use private Apple APIs or dynamic dispatch (`bun run check:ios-dynamic-dispatch`).
- Never edit `<docgen-index>` / `<docgen-api>` in `README.md` manually; run `bun run docgen`.
