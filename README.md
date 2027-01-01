# @capgo/capacitor-native-surface

<!-- native-surface-hero -->
<p align="center"><b>Put native GPU rendering inside a normal HTML <code>&lt;canvas&gt;</code>. Metal, camera, maps, video, 3D, and native views, at up to 120 FPS, inside your Capacitor app.</b></p>

<p align="center"><img src="https://raw.githubusercontent.com/Cap-go/capacitor-native-surface/main/assets/hero.png" alt="Six Native Surface libraries rendering into transparent canvases" width="720" /></p>
<p align="center"><sub>Browser preview over a striped page, to show the transparency. iOS and Android render it natively.</sub></p>

Web UIs are fast to build, but native code renders faster. Until now you had to choose: draw it in JavaScript and drop frames, or put a native view on top of the WebView and lose scrolling, CSS, and layering. **Native Surface removes that choice.** Your native code renders on the GPU, the frames are hardware encoded and streamed over a local socket, and they appear inside a `<canvas>` you place with HTML and style with CSS.

## Why it's special

- **It is just a `<canvas>`.** Rounded corners, `z-index`, CSS transforms, scrolling, and HTML modals on top all work, because the native frames land in a normal DOM element. No native view floating over your WebView, no transparent-WebView hacks.
- **Real transparency.** Frames carry an alpha channel, so content floats over your own HTML, gradients, and photos.
- **Touch goes back to native.** Drag, tap, and pinch on the canvas are sent to the native renderer in real time.
- **Runs in the browser too.** The same API has a WebGL / Canvas2D preview, so you can build and test the UI on desktop before opening Xcode or Android Studio.
- **Built for speed.** Zero-copy GPU textures, hardware H.264 (VideoToolbox / MediaCodec), WebCodecs decoding in a worker, and WebGL compositing.
- **A foundation for other plugins.** Plugin authors implement one producer in Swift or Kotlin and get a canvas element for free. Shader, 3D, charts, popup, and Lottie are all built on it.
- **Mode B for SDKs that must stay native.** AdMob and DRM video can be mounted as real native views in the same layer as the page, with no private Apple APIs.

## Try it in 30 seconds

```bash
npm install @capgo/capacitor-native-surface
npx cap sync
```

```ts
import { defineNativeSurfaceElement } from '@capgo/capacitor-native-surface';
defineNativeSurfaceElement();
```

```html
<native-surface producer="demo-metal" fps="60" alpha></native-surface>
```

[Documentation](https://capgo.app/docs/plugins/native-surface/) · [All Native Surface libraries](https://capgo.app/libraries/) · [Demo app with every library](https://github.com/Cap-go/capacitor-native-surface/tree/main/example-app)

<p align="center"><sub>Part of the <b>Native Surface</b> family: <a href="https://github.com/Cap-go/capacitor-native-surface">surface</a> · <a href="https://github.com/Cap-go/capacitor-native-shader">shader</a> · <a href="https://github.com/Cap-go/capacitor-native-3d">3d</a> · <a href="https://github.com/Cap-go/capacitor-native-charts">charts</a> · <a href="https://github.com/Cap-go/capacitor-native-popup">popup</a> · <a href="https://github.com/Cap-go/capacitor-native-lottie">lottie</a> · <a href="https://capgo.app/libraries/">all libraries</a></sub></p>
<!-- /native-surface-hero -->

<a href="https://capgo.app/?ref=plugin_native_surface"><img src="https://capgo.app/readme-banner.svg?repo=Cap-go/capacitor-native-surface" alt="Capgo - Build Capacitor apps with AI, ship updates instantly" /></a>

<div align="center">
  <p><b>Capgo</b>: push fixes to your Capacitor users in minutes, build signed iOS and Android apps without a Mac, and roll back in one click.</p>
  <h2><a href="https://capgo.app/register/?ref=plugin_native_surface">➡️ Get started for free</a></h2>
  <p>14-day free trial</p>
</div>

> 🤖 **Building with an AI coding agent?** Install [Capgo skills](https://capgo.app/skills/?ref=plugin_native_surface) so Claude Code, Codex, Cursor, Copilot, or Gemini CLI know how to install and use `@capgo/capacitor-native-surface` in your Capacitor app: `npx skills add Cap-go/capgo-skills`.

Ultra-low-latency **Capacitor 9** plugin and shared native rendering library for **iOS 16+** and **Android API 26+**. Renders native GPU frames (Metal, Camera, MapKit, Video, ARKit, SceneKit, Lottie, Vulkan, OpenGL ES, and offscreen native `UIView` / Android `View` popups) directly inside a real DOM `<canvas>` at 60–120 FPS with optional stacked alpha transparency and interactive touch forwarding — plus Mode B same-layer native view hosting for closed-source SDKs (AdMob, DRM).

## Install

```bash
npm install @capgo/capacitor-native-surface
npx cap sync
```

## Two Purpose-Built Backends

### Mode A — Live GPU Stream → DOM `<canvas>`
For **Camera, Maps, Metal/Vulkan shaders, AR/3D, Video players, Charts, PDFs, and offscreen native `UIView` / Android `View` popups**:
- **iOS:** Zero-copy `CVMetalTextureCache` / `CVPixelBuffer` → Apple **VideoToolbox** HW H.264 (`RealTime = true`, 0 B-frames, AVCC + `avcC`) → `NWProtocolWebSocket` (`127.0.0.1`, per-session random subprotocol auth).
- **Android:** Zero-copy hardware `Surface` → **MediaCodec** HW H.264 → pure-Kotlin loopback WebSocket (same `avcC` wire format).
- **Web:** **Web Worker + `OffscreenCanvas` + WebCodecs `VideoDecoder` + WebGL2** (with automatic main-thread and desktop browser fallbacks).
- **True Transparency:** Stacked RGB+Alpha frame recombined in WebGL2.
- **Interactive:** Pointer, drag, pinch, and structured commands (`sendSurfaceCommand`) stream back to the native producer.
- **Native Views & Popups in `<canvas>`:** Built-in `native-view-canvas` producer (`UIViewSurfaceProducer` / `AndroidViewSurfaceProducer`) renders any registered `NativeViewProvider` or custom `UIView` / Android `View` directly into a `<canvas>` with alpha and hit-tested interactions.
- **100% DOM-native:** CSS `z-index`, `border-radius`, `transform`, `opacity`, scrolling, and HTML modals on top work natively.

### Mode B — True Native View Host (AdMob / DRM / `UIVisualEffectView`)
For closed third-party SDK views where offscreen capture is forbidden (AdMob OMID viewability) or protected (DRM):
- Mounts the real native `UIView` / Android `View` with iOS `WKChildScrollView` same-layer insertion (`same-layer`, `overlay`, or `underlay`) + `CAShapeLayer` / `clipBounds` clipping.
- **Zero private Apple APIs, zero screenshot PNGs, zero disk I/O.**

## Web Usage

```html
<native-surface producer="demo-metal" fps="60" alpha></native-surface>
<native-surface producer="native-view-canvas" options='{"viewType":"demo-native-popup"}' alpha></native-surface>
```

```ts
import { defineNativeSurfaceElement, NativeSurfaceClient } from '@capgo/capacitor-native-surface';

defineNativeSurfaceElement();
```

## Plugin Author API

### Apps never install Native Surface

Plugins that render through Native Surface list it in their own `dependencies`. The app does not install,
configure, or register it. Wire it like this:

1. Mark the Native Surface lines in your `Package.swift` with `// native-surface (configured by sync hook)`:

   ```swift
   .package(url: "https://github.com/Cap-go/capacitor-native-surface.git", from: "9.0.0"), // native-surface (configured by sync hook)
   .product(name: "CapgoCapacitorNativeSurface", package: "capacitor-native-surface"), // native-surface (configured by sync hook)
   ```

2. Add a hook script and run it from `capacitor:sync:before`, `capacitor:sync:after`, `capacitor:update:before`, and `capacitor:update:after` (`node scripts/native-surface-hook.cjs before` or `after`):

   ```js
   require('@capgo/capacitor-native-surface/scripts/capacitor-hook.cjs').runCli({
     pluginRoot: require('node:path').resolve(__dirname, '..'),
     pluginName: 'CameraPreview',
     configKey: 'CameraPreview', // turned on by plugins.CameraPreview.nativeSurface: true
     // always: true,            // for libraries that always need Native Surface
   });
   ```

   On iOS the hook points those lines at the installed package, or comments them out. On Android it adds the
   `:capgo-capacitor-native-surface` module to the app's `capacitor.settings.gradle`.

3. On Android, compile the Native Surface code only when that module exists. A runtime check is not enough,
   because the classes must be absent at compile time when the option is off:

   ```groovy
   def nativeSurface = findProject(':capgo-capacitor-native-surface')
   android {
       sourceSets {
           main {
               java.srcDirs += nativeSurface != null ? 'src/surface/java' : 'src/withoutSurface/java'
           }
       }
   }
   dependencies {
       if (nativeSurface != null) {
           implementation nativeSurface
       }
   }
   ```

   Put the code that uses Native Surface in `src/surface`, and a no-op version of the same class in `src/withoutSurface`.

4. Register the bridge from your plugin's `load()`. On iOS, accept both module names (SwiftPM and CocoaPods):

   ```swift
   #if canImport(CapacitorNativeSurfacePlugin)
   import CapacitorNativeSurfacePlugin
   #elseif canImport(CapgoCapacitorNativeSurface)
   import CapgoCapacitorNativeSurface
   #endif

   override public func load() {
       #if canImport(CapacitorNativeSurfacePlugin) || canImport(CapgoCapacitorNativeSurface)
       CapacitorNativeSurfacePlugin.ensureRegistered(on: bridge)
       #endif
   }
   ```

   On Android, call `CapacitorNativeSurfacePlugin.ensureRegistered(bridge)` from code in `src/surface`.

Other Capacitor plugins can depend on `@capgo/capacitor-native-surface` to stream GPU or native view content straight into a DOM `<canvas>`:

### Swift (SwiftPM & CocoaPods)

```swift
#if canImport(CapgoNativeSurfaceCore)
import CapgoNativeSurfaceCore
#elseif canImport(CapgoCapacitorNativeSurface)
import CapgoCapacitorNativeSurface
#endif

final class MyMetalProducer: NativeSurfaceProducer {
    let producerType = "my-metal-effect"
    func start(config: NativeSurfaceConfig, sink: NativeSurfaceSink) throws {
        // Push CVPixelBuffers zero-copy to sink.pushPixelBuffer(...)
    }
    func stop() {}
    func handleInput(_ event: SurfaceInputEvent) {}
}

// Register once in your Capacitor plugin's load():
NativeSurfaceRegistry.shared.registerProducer(type: "my-metal-effect") {
    MyMetalProducer()
}
```

### Android (Kotlin & Java)

```kotlin
import app.capgo.nativesurface.core.*

NativeSurfaceRegistry.registerProducer("my-effect") { MySurfaceProducer() }
```

```java
import app.capgo.nativesurface.core.NativeSurfaceRegistry;

NativeSurfaceRegistry.registerProducer("my-effect", MySurfaceProducer::new);
```

## Compatibility

| Plugin version | Capacitor compatibility | Maintained |
| -------------- | ----------------------- | ---------- |
| v9.\*.\* | v9.\*.\* | ✅ |

## API

<docgen-index>

* [`getPluginVersion()`](#getpluginversion)
* [`getTransportInfo()`](#gettransportinfo)
* [`listProducers()`](#listproducers)
* [`listViewProviders()`](#listviewproviders)
* [`startSurface(...)`](#startsurface)
* [`stopSurface(...)`](#stopsurface)
* [`sendSurfaceCommand(...)`](#sendsurfacecommand)
* [`mountNativeView(...)`](#mountnativeview)
* [`tapGlass(...)`](#tapglass)
* [`updateNativeView(...)`](#updatenativeview)
* [`unmountNativeView(...)`](#unmountnativeview)
* [`addListener('nativeViewEvent', ...)`](#addlistenernativeviewevent-)
* [`removeAllListeners()`](#removealllisteners)
* [Interfaces](#interfaces)
* [Type Aliases](#type-aliases)

</docgen-index>

<docgen-api>
<!--Update the source file JSDoc comments and rerun docgen to update the docs below-->

Capacitor plugin interface for `@capgo/capacitor-native-surface`.

### getPluginVersion()

```typescript
getPluginVersion() => Promise<PluginVersionResult>
```

Returns the native/web plugin implementation version.

**Returns:** <code>Promise&lt;<a href="#pluginversionresult">PluginVersionResult</a>&gt;</code>

--------------------


### getTransportInfo()

```typescript
getTransportInfo() => Promise<TransportInfo>
```

Starts (if needed) and returns loopback WebSocket transport details.

**Returns:** <code>Promise&lt;<a href="#transportinfo">TransportInfo</a>&gt;</code>

--------------------


### listProducers()

```typescript
listProducers() => Promise<ListProducersResult>
```

Lists all registered Mode A `NativeSurfaceProducer` types.

**Returns:** <code>Promise&lt;<a href="#listproducersresult">ListProducersResult</a>&gt;</code>

--------------------


### listViewProviders()

```typescript
listViewProviders() => Promise<ListViewProvidersResult>
```

Lists all registered `NativeViewProvider` types usable by Mode B or `native-view-canvas`.

**Returns:** <code>Promise&lt;<a href="#listviewprovidersresult">ListViewProvidersResult</a>&gt;</code>

--------------------


### startSurface(...)

```typescript
startSurface(options: StartSurfaceOptions) => Promise<StartSurfaceResult>
```

Starts a Mode A GPU-to-Canvas hardware-encoded video stream for a registered producer.

| Param         | Type                                                                |
| ------------- | ------------------------------------------------------------------- |
| **`options`** | <code><a href="#startsurfaceoptions">StartSurfaceOptions</a></code> |

**Returns:** <code>Promise&lt;<a href="#startsurfaceresult">StartSurfaceResult</a>&gt;</code>

--------------------


### stopSurface(...)

```typescript
stopSurface(options: StopSurfaceOptions) => Promise<void>
```

Stops an active Mode A surface stream and releases encoder/producer resources.

| Param         | Type                                                              |
| ------------- | ----------------------------------------------------------------- |
| **`options`** | <code><a href="#stopsurfaceoptions">StopSurfaceOptions</a></code> |

--------------------


### sendSurfaceCommand(...)

```typescript
sendSurfaceCommand(options: SendSurfaceCommandOptions) => Promise<SendSurfaceCommandResult>
```

Sends a structured command to an active Mode A producer.

| Param         | Type                                                                            |
| ------------- | ------------------------------------------------------------------------------- |
| **`options`** | <code><a href="#sendsurfacecommandoptions">SendSurfaceCommandOptions</a></code> |

**Returns:** <code>Promise&lt;<a href="#sendsurfacecommandresult">SendSurfaceCommandResult</a>&gt;</code>

--------------------


### mountNativeView(...)

```typescript
mountNativeView(options: MountNativeViewOptions) => Promise<MountNativeViewResult>
```

Mounts a real native `UIView` / Android `View` via Mode B (`same-layer`, `overlay`, or `underlay`).

| Param         | Type                                                                      |
| ------------- | ------------------------------------------------------------------------- |
| **`options`** | <code><a href="#mountnativeviewoptions">MountNativeViewOptions</a></code> |

**Returns:** <code>Promise&lt;<a href="#mountnativeviewresult">MountNativeViewResult</a>&gt;</code>

--------------------


### tapGlass(...)

```typescript
tapGlass(options: { surfaceId: string; }) => Promise<void>
```

Forward a tap to the built-in iOS demo glass underlay.

| Param         | Type                                |
| ------------- | ----------------------------------- |
| **`options`** | <code>{ surfaceId: string; }</code> |

--------------------


### updateNativeView(...)

```typescript
updateNativeView(options: UpdateNativeViewOptions) => Promise<void>
```

Updates the geometry, clipping, and visibility of a mounted Mode B native view.

| Param         | Type                                                                        |
| ------------- | --------------------------------------------------------------------------- |
| **`options`** | <code><a href="#updatenativeviewoptions">UpdateNativeViewOptions</a></code> |

--------------------


### unmountNativeView(...)

```typescript
unmountNativeView(options: UnmountNativeViewOptions) => Promise<void>
```

Unmounts and destroys a mounted Mode B native view.

| Param         | Type                                                                          |
| ------------- | ----------------------------------------------------------------------------- |
| **`options`** | <code><a href="#unmountnativeviewoptions">UnmountNativeViewOptions</a></code> |

--------------------


### addListener('nativeViewEvent', ...)

```typescript
addListener(eventName: 'nativeViewEvent', listenerFunc: (event: NativeViewEvent) => void) => Promise<PluginListenerHandle>
```

Subscribes to native view interaction events.

| Param              | Type                                                                            |
| ------------------ | ------------------------------------------------------------------------------- |
| **`eventName`**    | <code>'nativeViewEvent'</code>                                                  |
| **`listenerFunc`** | <code>(event: <a href="#nativeviewevent">NativeViewEvent</a>) =&gt; void</code> |

**Returns:** <code>Promise&lt;<a href="#pluginlistenerhandle">PluginListenerHandle</a>&gt;</code>

--------------------


### removeAllListeners()

```typescript
removeAllListeners() => Promise<void>
```

Removes all listeners attached to this plugin.

--------------------


### Interfaces


#### PluginVersionResult

Plugin version response payload.

| Prop          | Type                | Description                               |
| ------------- | ------------------- | ----------------------------------------- |
| **`version`** | <code>string</code> | Native/web implementation version string. |


#### TransportInfo

Local loopback transport details for Mode A GPU-to-Canvas streaming.

| Prop                         | Type                                     | Description                                                               |
| ---------------------------- | ---------------------------------------- | ------------------------------------------------------------------------- |
| **`port`**                   | <code>number</code>                      | Loopback TCP port (`127.0.0.1`) serving binary WebSocket surface streams. |
| **`token`**                  | <code>string</code>                      | Per-session random authentication token sent via WebSocket subprotocol.   |
| **`platform`**               | <code>'ios' \| 'android' \| 'web'</code> | Active platform hosting the transport.                                    |
| **`supportsHardwareEncode`** | <code>boolean</code>                     | Whether hardware H.264 encoding (VideoToolbox / MediaCodec) is available. |
| **`supportsSameLayer`**      | <code>boolean</code>                     | Whether Mode B same-layer `WKChildScrollView` embedding is supported.     |


#### ListProducersResult

Result of `listProducers()`.

| Prop            | Type                  | Description                                                           |
| --------------- | --------------------- | --------------------------------------------------------------------- |
| **`producers`** | <code>string[]</code> | Sorted list of registered Mode A `NativeSurfaceProducer` identifiers. |


#### ListViewProvidersResult

Result of `listViewProviders()`.

| Prop                | Type                  | Description                                                                                                  |
| ------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------ |
| **`viewProviders`** | <code>string[]</code> | Sorted list of registered `NativeViewProvider` identifiers (usable in both Mode B and `native-view-canvas`). |


#### StartSurfaceResult

Result returned when a Mode A surface stream starts.

| Prop               | Type                 | Description                                                             |
| ------------------ | -------------------- | ----------------------------------------------------------------------- |
| **`surfaceId`**    | <code>string</code>  | Active surface identifier.                                              |
| **`port`**         | <code>number</code>  | Loopback WebSocket port.                                                |
| **`token`**        | <code>string</code>  | Session authentication token.                                           |
| **`width`**        | <code>number</code>  | Aligned logical output width in pixels.                                 |
| **`height`**       | <code>number</code>  | Aligned logical output height in pixels.                                |
| **`codedHeight`**  | <code>number</code>  | Coded H.264 frame height (`height * 2` when `stackedAlpha` is enabled). |
| **`stackedAlpha`** | <code>boolean</code> | Whether stacked RGB+Alpha encoding is active.                           |


#### StartSurfaceOptions

Options for starting a Mode A GPU-to-Canvas native surface stream.

| Prop            | Type                                                            | Description                                                                                                                  | Default               |
| --------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| **`surfaceId`** | <code>string</code>                                             | Unique ID for this surface stream (alphanumeric, `-`, `_`).                                                                  |                       |
| **`producer`**  | <code>string</code>                                             | Registered native producer type (e.g. `'demo-metal'`, `'demo-camera'`, `'native-view-canvas'`, or a custom plugin producer). |                       |
| **`width`**     | <code>number</code>                                             | Logical output width in physical pixels (rounded to even).                                                                   | <code>640</code>      |
| **`height`**    | <code>number</code>                                             | Logical output height in physical pixels (rounded to even).                                                                  | <code>480</code>      |
| **`fps`**       | <code>number</code>                                             | Target frames per second (up to 120 on ProMotion displays).                                                                  | <code>60</code>       |
| **`bitrate`**   | <code>number</code>                                             | Hardware H.264 target bitrate in bits/sec.                                                                                   | <code>12000000</code> |
| **`alpha`**     | <code>boolean</code>                                            | Enable stacked RGB+Alpha transparency channel (recombined in WebGL2).                                                        | <code>false</code>    |
| **`options`**   | <code><a href="#record">Record</a>&lt;string, string&gt;</code> | Producer-specific string options.                                                                                            |                       |


#### StopSurfaceOptions

Options for stopping an active Mode A surface stream.

| Prop            | Type                | Description                               |
| --------------- | ------------------- | ----------------------------------------- |
| **`surfaceId`** | <code>string</code> | Identifier of the surface stream to stop. |


#### SendSurfaceCommandResult

Response returned by `sendSurfaceCommand()`.

| Prop         | Type                                                             | Description                              |
| ------------ | ---------------------------------------------------------------- | ---------------------------------------- |
| **`result`** | <code><a href="#record">Record</a>&lt;string, unknown&gt;</code> | Optional producer-specific response map. |


#### SendSurfaceCommandOptions

Options for sending a custom control command to an active Mode A producer.

| Prop            | Type                                                            | Description                                                                   |
| --------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **`surfaceId`** | <code>string</code>                                             | Target active surface identifier.                                             |
| **`command`**   | <code>string</code>                                             | Producer-defined command name (e.g. `'switchCamera'`, `'flyTo'`, `'redraw'`). |
| **`payload`**   | <code><a href="#record">Record</a>&lt;string, string&gt;</code> | Optional string key-value payload for the command.                            |


#### MountNativeViewResult

Result of `mountNativeView()`.

| Prop                    | Type                                                                | Description                                     |
| ----------------------- | ------------------------------------------------------------------- | ----------------------------------------------- |
| **`surfaceId`**         | <code>string</code>                                                 | Mounted surface identifier.                     |
| **`resolvedPlacement`** | <code><a href="#nativeviewplacement">NativeViewPlacement</a></code> | Actual placement selected by the platform host. |


#### MountNativeViewOptions

Options for mounting a Mode B native `UIView` / Android `View`.

| Prop                      | Type                                                                | Description                                                                                        | Default                   |
| ------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------- |
| **`surfaceId`**           | <code>string</code>                                                 | Unique identifier for the mounted native view.                                                     |                           |
| **`viewType`**            | <code>string</code>                                                 | Registered `NativeViewProvider` identifier (e.g. `'demo-native-glass'`, `'demo-native-popup'`).    |                           |
| **`rect`**                | <code><a href="#rect">Rect</a></code>                               | Initial bounding rectangle in viewport CSS pixels.                                                 |                           |
| **`scrollContainerRect`** | <code><a href="#rect">Rect</a></code>                               | Optional bounding rectangle of an enclosing overflow scroll container for `same-layer` attachment. |                           |
| **`placement`**           | <code><a href="#nativeviewplacement">NativeViewPlacement</a></code> | Preferred placement strategy.                                                                      | <code>'same-layer'</code> |
| **`options`**             | <code><a href="#record">Record</a>&lt;string, string&gt;</code>     | Provider-specific string options.                                                                  |                           |


#### Rect

Viewport rectangle in CSS pixels.

| Prop         | Type                | Description                                |
| ------------ | ------------------- | ------------------------------------------ |
| **`x`**      | <code>number</code> | Distance from the left edge in CSS pixels. |
| **`y`**      | <code>number</code> | Distance from the top edge in CSS pixels.  |
| **`width`**  | <code>number</code> | Width in CSS pixels.                       |
| **`height`** | <code>number</code> | Height in CSS pixels.                      |


#### UpdateNativeViewOptions

Options for synchronizing a mounted Mode B native view with DOM layout/scroll changes.

| Prop               | Type                                  | Description                                                               | Default           |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------- | ----------------- |
| **`surfaceId`**    | <code>string</code>                   | Mounted surface identifier.                                               |                   |
| **`rect`**         | <code><a href="#rect">Rect</a></code> | Updated bounding rectangle in viewport CSS pixels.                        |                   |
| **`documentRect`** | <code><a href="#rect">Rect</a></code> | Page coordinates sampled together with `rect`, for native scroll content. |                   |
| **`clipRect`**     | <code><a href="#rect">Rect</a></code> | Optional clipping rectangle in viewport CSS pixels.                       |                   |
| **`visible`**      | <code>boolean</code>                  | Whether the native view should be visible.                                | <code>true</code> |


#### UnmountNativeViewOptions

Options for unmounting a Mode B native view.

| Prop            | Type                | Description                           |
| --------------- | ------------------- | ------------------------------------- |
| **`surfaceId`** | <code>string</code> | Mounted surface identifier to remove. |


#### PluginListenerHandle

| Prop         | Type                                      |
| ------------ | ----------------------------------------- |
| **`remove`** | <code>() =&gt; Promise&lt;void&gt;</code> |


#### NativeViewEvent

Event emitted by interactive Mode B or `native-view-canvas` native views.

| Prop            | Type                | Description                                |
| --------------- | ------------------- | ------------------------------------------ |
| **`surfaceId`** | <code>string</code> | Surface identifier that emitted the event. |
| **`event`**     | <code>string</code> | Event name (e.g. `'tap'`, `'confirm'`).    |
| **`count`**     | <code>number</code> | Optional interaction counter.              |


### Type Aliases


#### Record

Construct a type with a set of properties K of type T

<code>{
 [P in K]: T;
 }</code>


#### NativeViewPlacement

Mode B native view placement strategy relative to the WebView.

<code>'same-layer' | 'overlay' | 'underlay'</code>

</docgen-api>
