import type { PluginListenerHandle } from '@capacitor/core';

/**
 * Plugin version response payload.
 */
export interface PluginVersionResult {
  /**
   * Native/web implementation version string.
   */
  version: string;
}

/**
 * Local loopback transport details for Mode A GPU-to-Canvas streaming.
 */
export interface TransportInfo {
  /**
   * Loopback TCP port (`127.0.0.1`) serving binary WebSocket surface streams.
   */
  port: number;
  /**
   * Per-session random authentication token sent via WebSocket subprotocol.
   */
  token: string;
  /**
   * Active platform hosting the transport.
   */
  platform: 'ios' | 'android' | 'web';
  /**
   * Whether hardware H.264 encoding (VideoToolbox / MediaCodec) is available.
   */
  supportsHardwareEncode: boolean;
  /**
   * Whether Mode B same-layer `WKChildScrollView` embedding is supported.
   */
  supportsSameLayer: boolean;
}

/**
 * Result of `listProducers()`.
 */
export interface ListProducersResult {
  /**
   * Sorted list of registered Mode A `NativeSurfaceProducer` identifiers.
   */
  producers: string[];
}

/**
 * Result of `listViewProviders()`.
 */
export interface ListViewProvidersResult {
  /**
   * Sorted list of registered `NativeViewProvider` identifiers (usable in both Mode B and `native-view-canvas`).
   */
  viewProviders: string[];
}

/**
 * Options for starting a Mode A GPU-to-Canvas native surface stream.
 */
export interface StartSurfaceOptions {
  /**
   * Unique ID for this surface stream (alphanumeric, `-`, `_`).
   */
  surfaceId: string;
  /**
   * Registered native producer type (e.g. `'demo-metal'`, `'demo-camera'`, `'native-view-canvas'`, or a custom plugin producer).
   */
  producer: string;
  /**
   * Logical output width in physical pixels (rounded to even).
   *
   * @default 640
   */
  width?: number;
  /**
   * Logical output height in physical pixels (rounded to even).
   *
   * @default 480
   */
  height?: number;
  /**
   * Target frames per second (up to 120 on ProMotion displays).
   *
   * @default 60
   */
  fps?: number;
  /**
   * Hardware H.264 target bitrate in bits/sec.
   *
   * @default 12000000
   */
  bitrate?: number;
  /**
   * Enable stacked RGB+Alpha transparency channel (recombined in WebGL2).
   *
   * @default false
   */
  alpha?: boolean;
  /**
   * Producer-specific string options.
   */
  options?: Record<string, string>;
}

/**
 * Result returned when a Mode A surface stream starts.
 */
export interface StartSurfaceResult {
  /**
   * Active surface identifier.
   */
  surfaceId: string;
  /**
   * Loopback WebSocket port.
   */
  port: number;
  /**
   * Session authentication token.
   */
  token: string;
  /**
   * Aligned logical output width in pixels.
   */
  width: number;
  /**
   * Aligned logical output height in pixels.
   */
  height: number;
  /**
   * Coded H.264 frame height (`height * 2` when `stackedAlpha` is enabled).
   */
  codedHeight: number;
  /**
   * Whether stacked RGB+Alpha encoding is active.
   */
  stackedAlpha: boolean;
}

/**
 * Options for stopping an active Mode A surface stream.
 */
export interface StopSurfaceOptions {
  /**
   * Identifier of the surface stream to stop.
   */
  surfaceId: string;
}

/**
 * Options for sending a custom control command to an active Mode A producer.
 */
export interface SendSurfaceCommandOptions {
  /**
   * Target active surface identifier.
   */
  surfaceId: string;
  /**
   * Producer-defined command name (e.g. `'switchCamera'`, `'flyTo'`, `'redraw'`).
   */
  command: string;
  /**
   * Optional string key-value payload for the command.
   */
  payload?: Record<string, string>;
}

/**
 * Response returned by `sendSurfaceCommand()`.
 */
export interface SendSurfaceCommandResult {
  /**
   * Optional producer-specific response map.
   */
  result?: Record<string, unknown>;
}

/**
 * Viewport rectangle in CSS pixels.
 */
export interface Rect {
  /**
   * Distance from the left edge in CSS pixels.
   */
  x: number;
  /**
   * Distance from the top edge in CSS pixels.
   */
  y: number;
  /**
   * Width in CSS pixels.
   */
  width: number;
  /**
   * Height in CSS pixels.
   */
  height: number;
}

/**
 * Mode B native view placement strategy relative to the WebView.
 */
export type NativeViewPlacement = 'same-layer' | 'overlay' | 'underlay';

/**
 * Options for mounting a Mode B native `UIView` / Android `View`.
 */
export interface MountNativeViewOptions {
  /**
   * Unique identifier for the mounted native view.
   */
  surfaceId: string;
  /**
   * Registered `NativeViewProvider` identifier (e.g. `'demo-native-glass'`, `'demo-native-popup'`).
   */
  viewType: string;
  /**
   * Initial bounding rectangle in viewport CSS pixels.
   */
  rect: Rect;
  /**
   * Optional bounding rectangle of an enclosing overflow scroll container for `same-layer` attachment.
   */
  scrollContainerRect?: Rect;
  /**
   * Preferred placement strategy.
   *
   * @default 'same-layer'
   */
  placement?: NativeViewPlacement;
  /**
   * Provider-specific string options.
   */
  options?: Record<string, string>;
}

/**
 * Result of `mountNativeView()`.
 */
export interface MountNativeViewResult {
  /**
   * Mounted surface identifier.
   */
  surfaceId: string;
  /**
   * Actual placement selected by the platform host.
   */
  resolvedPlacement: NativeViewPlacement;
}

/**
 * Options for synchronizing a mounted Mode B native view with DOM layout/scroll changes.
 */
export interface UpdateNativeViewOptions {
  /**
   * Mounted surface identifier.
   */
  surfaceId: string;
  /**
   * Updated bounding rectangle in viewport CSS pixels.
   */
  rect: Rect;
  /**
   * Page coordinates sampled together with `rect`, for native scroll content.
   */
  documentRect?: Rect;
  /**
   * Optional clipping rectangle in viewport CSS pixels.
   */
  clipRect?: Rect;
  /**
   * Whether the native view should be visible.
   *
   * @default true
   */
  visible?: boolean;
}

/**
 * Options for unmounting a Mode B native view.
 */
export interface UnmountNativeViewOptions {
  /**
   * Mounted surface identifier to remove.
   */
  surfaceId: string;
}

/**
 * Event emitted by interactive Mode B or `native-view-canvas` native views.
 */
export interface NativeViewEvent {
  /**
   * Surface identifier that emitted the event.
   */
  surfaceId: string;
  /**
   * Event name (e.g. `'tap'`, `'confirm'`).
   */
  event: string;
  /**
   * Optional interaction counter.
   */
  count?: number;
}

/**
 * Live streaming telemetry reported by `NativeSurfaceClient`.
 */
export interface SurfaceTelemetry {
  /**
   * Measured rendered frames per second on the `<canvas>`.
   */
  fps: number;
  /**
   * Average native hardware encode time in milliseconds.
   */
  nativeEncodeMs: number;
  /**
   * Average WebCodecs decode time in milliseconds.
   */
  webDecodeMs: number;
  /**
   * Measured stream bitrate in Mbps.
   */
  bitrateMbps: number;
  /**
   * Latest received frame sequence number.
   */
  frameSeq: number;
  /**
   * Cumulative dropped frames since start.
   */
  droppedFrames: number;
  /**
   * Current logical frame width in pixels.
   */
  width: number;
  /**
   * Current logical frame height in pixels.
   */
  height: number;
  /**
   * Whether stacked RGB+Alpha transparency is active.
   */
  stackedAlpha: boolean;
  /**
   * Active web decoding/compositing path.
   */
  rendererMode: 'worker-webcodecs' | 'main-webcodecs' | 'web-fallback';
  /** Actual canvas context, independent of the decoding thread. */
  renderer?: 'webgl2' | '2d';
  /** Reason for selecting a fallback renderer, when applicable. */
  rendererReason?: string;
  /**
   * Active codec identifier (e.g. `'avc1.640028'`).
   */
  codec: string;
}

/**
 * Capacitor plugin interface for `@capgo/capacitor-native-surface`.
 */
export interface NativeSurfacePlugin {
  /**
   * Returns the native/web plugin implementation version.
   */
  getPluginVersion(): Promise<PluginVersionResult>;

  /**
   * Starts (if needed) and returns loopback WebSocket transport details.
   */
  getTransportInfo(): Promise<TransportInfo>;

  /**
   * Lists all registered Mode A `NativeSurfaceProducer` types.
   */
  listProducers(): Promise<ListProducersResult>;

  /**
   * Lists all registered `NativeViewProvider` types usable by Mode B or `native-view-canvas`.
   */
  listViewProviders(): Promise<ListViewProvidersResult>;

  /**
   * Starts a Mode A GPU-to-Canvas hardware-encoded video stream for a registered producer.
   */
  startSurface(options: StartSurfaceOptions): Promise<StartSurfaceResult>;

  /**
   * Stops an active Mode A surface stream and releases encoder/producer resources.
   */
  stopSurface(options: StopSurfaceOptions): Promise<void>;

  /**
   * Sends a structured command to an active Mode A producer.
   */
  sendSurfaceCommand(options: SendSurfaceCommandOptions): Promise<SendSurfaceCommandResult>;

  /**
   * Mounts a real native `UIView` / Android `View` via Mode B (`same-layer`, `overlay`, or `underlay`).
   */
  mountNativeView(options: MountNativeViewOptions): Promise<MountNativeViewResult>;

  /**
   * Forward a tap to the built-in iOS demo glass underlay.
   */
  tapGlass?(options: { surfaceId: string }): Promise<void>;

  /**
   * Updates the geometry, clipping, and visibility of a mounted Mode B native view.
   */
  updateNativeView(options: UpdateNativeViewOptions): Promise<void>;

  /**
   * Unmounts and destroys a mounted Mode B native view.
   */
  unmountNativeView(options: UnmountNativeViewOptions): Promise<void>;

  /**
   * Subscribes to native view interaction events.
   */
  addListener(
    eventName: 'nativeViewEvent',
    listenerFunc: (event: NativeViewEvent) => void,
  ): Promise<PluginListenerHandle>;

  /**
   * Removes all listeners attached to this plugin.
   */
  removeAllListeners(): Promise<void>;
}
