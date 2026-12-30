import { Capacitor } from '@capacitor/core';

import type { SendSurfaceCommandResult, StartSurfaceOptions, SurfaceTelemetry } from './definitions';
import { NativeSurface } from './plugin';
import { drawCanvasFrame, WebGLFrameRenderer } from './webgl-renderer';
import {
  buildSubprotocol,
  encodeInputPacket,
  INPUT_FRAME_DRAWN,
  INPUT_PINCH,
  INPUT_POINTER_CANCEL,
  INPUT_POINTER_DOWN,
  INPUT_POINTER_MOVE,
  INPUT_POINTER_UP,
  INPUT_REQUEST_KEYFRAME,
  INPUT_RESIZE,
  INPUT_SET_PARAMS,
  MSG_CONFIG,
  MSG_VIDEO_CHUNK,
  parseConfigPayload,
  parseFramePacket,
} from './wire';

export interface NativeSurfaceClientOptions extends Omit<StartSurfaceOptions, 'surfaceId'> {
  surfaceId?: string;
  /** Prefer running WebSocket + WebCodecs + WebGL2 inside an OffscreenCanvas Web Worker (default: true). */
  useWorker?: boolean;
  /** Forward pointer/pinch events on the canvas back to the native producer (default: true). */
  forwardInput?: boolean;
  /** Automatically match canvas CSS size * DPR (default: true). */
  autoResize?: boolean;
  /** Called ~2x/sec with live latency/FPS telemetry. */
  onTelemetry?: (stats: SurfaceTelemetry) => void;
  /** Called on unrecoverable transport/decoder error. */
  onError?: (error: Error) => void;
}

/**
 * Connects a DOM `<canvas>` to a native Mode A GPU producer (iOS VideoToolbox / Android MediaCodec)
 * via localhost binary WebSocket + WebCodecs `VideoDecoder` + WebGL2.
 */
export class NativeSurfaceClient {
  public readonly surfaceId: string;
  private readonly canvas: HTMLCanvasElement;
  private readonly options: NativeSurfaceClientOptions;

  private ws: WebSocket | null = null;
  private decoder: VideoDecoder | null = null;
  private renderer: WebGLFrameRenderer | null = null;
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private fallbackRaf: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanupInput: (() => void) | null = null;

  private inputSeq = 0;
  private started = false;
  private nativeStart?: ReturnType<typeof NativeSurface.startSurface>;
  private stopping?: Promise<void>;
  private acknowledgeFrames = false;
  private awaitingKeyFrame = true;
  private currentCodec = '';
  private currentWidth = 640;
  private currentHeight = 480;
  private currentStackedAlpha = false;

  // Telemetry accumulators (main-thread mode)
  private frameCount = 0;
  private byteCount = 0;
  private encodeUsSum = 0;
  private decodeMsSum = 0;
  private droppedFrames = 0;
  private lastFrameSeq = 0;
  private lastStatsTime = 0;
  private pendingDecodeStarts = new Map<number, number>();

  constructor(canvas: HTMLCanvasElement, options: NativeSurfaceClientOptions) {
    this.canvas = canvas;
    this.options = options;
    this.surfaceId = options.surfaceId ?? `surf_${Math.random().toString(36).slice(2, 10)}`;
  }

  public async start(): Promise<void> {
    if (this.stopping) await this.stopping;
    if (this.started) return;
    this.started = true;
    this.droppedFrames = this.frameCount = this.byteCount = this.encodeUsSum = this.decodeMsSum = 0;
    try {
      await this.open();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async open(): Promise<void> {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const width = this.options.width ?? Math.max(128, Math.round((rect.width || 320) * dpr));
    const height = this.options.height ?? Math.max(128, Math.round((rect.height || 240) * dpr));
    this.currentWidth = width;
    this.currentHeight = height;
    this.currentStackedAlpha = Boolean(this.options.alpha);

    if (this.options.forwardInput !== false) {
      this.attachInputForwarding();
    }

    // Desktop browser fallback (non-native platform) so developers can test layout/CSS without a phone
    if (!Capacitor.isNativePlatform()) {
      this.startWebFallbackPreview(width, height, this.currentStackedAlpha);
      return;
    }

    if (typeof VideoDecoder === 'undefined') {
      const err = new Error(
        'WebCodecs VideoDecoder is unavailable (requires iOS 16.4+/17+ or modern Android WebView in a secure context).',
      );
      this.options.onError?.(err);
      throw err;
    }

    this.acknowledgeFrames =
      ['ios', 'android'].includes(Capacitor.getPlatform()) && this.options.producer === 'demo-metal';
    this.nativeStart = NativeSurface.startSurface({
      surfaceId: this.surfaceId,
      producer: this.options.producer,
      width,
      height,
      fps: this.options.fps ?? 60,
      bitrate: this.options.bitrate ?? 12_000_000,
      alpha: this.currentStackedAlpha,
      options: this.acknowledgeFrames ? { ...this.options.options, frameFeedback: '1' } : this.options.options,
    });

    const res = await this.nativeStart;
    if (!this.started) return;
    this.currentWidth = res.width;
    this.currentHeight = res.height;
    this.currentStackedAlpha = res.stackedAlpha;

    const subprotocol = buildSubprotocol(res.token, this.surfaceId);
    const wsUrl = `ws://127.0.0.1:${res.port}/`;

    const canUseWorker =
      this.options.useWorker !== false &&
      typeof Worker !== 'undefined' &&
      typeof this.canvas.transferControlToOffscreen === 'function';

    if (canUseWorker) {
      try {
        this.startWorkerPipeline(wsUrl, subprotocol);
      } catch {
        this.startMainThreadPipeline(wsUrl, subprotocol);
      }
    } else {
      this.startMainThreadPipeline(wsUrl, subprotocol);
    }

    if (this.options.autoResize !== false && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const r = entry.contentRect;
          if (r.width > 16 && r.height > 16) {
            const scale = Math.min(window.devicePixelRatio || 1, 2);
            const nw = Math.max(64, Math.round((r.width * scale) / 2) * 2);
            const nh = Math.max(64, Math.round((r.height * scale) / 2) * 2);
            if (Math.abs(nw - this.currentWidth) >= 8 || Math.abs(nh - this.currentHeight) >= 8) {
              this.currentWidth = nw;
              this.currentHeight = nh;
              this.sendInputPacket(INPUT_RESIZE, 0, 0, 0, 0, nw, nh);
            }
          }
        }
      });
      this.resizeObserver.observe(this.canvas);
    }
  }

  public async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.started) return;
    this.started = false;
    this.stopping = this.close().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }

  private async close(): Promise<void> {
    this.pendingDecodeStarts.clear();

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.cleanupInput?.();
    this.cleanupInput = null;

    if (this.fallbackRaf !== null) {
      cancelAnimationFrame(this.fallbackRaf);
      this.fallbackRaf = null;
    }

    if (this.worker) {
      this.worker.postMessage({ type: 'stop' });
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }

    if (this.ws) {
      this.ws.onmessage = this.ws.onerror = this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    if (this.decoder) {
      try {
        this.decoder.close();
      } catch {
        // ignore
      }
      this.decoder = null;
    }
    if (this.renderer) {
      this.renderer.destroy();
      this.renderer = null;
    }

    if (this.nativeStart) {
      const start = this.nativeStart;
      this.nativeStart = undefined;
      await start.then(() => NativeSurface.stopSurface({ surfaceId: this.surfaceId })).catch(() => undefined);
    }
  }

  private frameDrawn(timestampUs: number): void {
    if (!this.acknowledgeFrames || this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(encodeInputPacket(INPUT_FRAME_DRAWN, 0, 0, 0, 0, 0, 0, Math.round(timestampUs / 1000)));
  }

  public requestKeyFrame(): void {
    this.sendInputPacket(INPUT_REQUEST_KEYFRAME, 0, 0, 0, 0, 0, 0);
  }

  /** Send two low-latency numeric parameters over the binary WebSocket channel. */
  public sendParams(param1: number, param2 = 0): void {
    this.sendInputPacket(INPUT_SET_PARAMS, 0, 0, 0, 0, param1, param2);
  }

  /** Send a structured command to the active native producer. */
  public async sendCommand(command: string, payload?: Record<string, string>): Promise<SendSurfaceCommandResult> {
    if (!Capacitor.isNativePlatform()) {
      return { result: {} };
    }
    return NativeSurface.sendSurfaceCommand({
      surfaceId: this.surfaceId,
      command,
      payload,
    });
  }

  private sendInputPacket(
    type: number,
    pointerId: number,
    flags: number,
    x: number,
    y: number,
    p1: number,
    p2: number,
  ): void {
    this.inputSeq += 1;
    const pkt = encodeInputPacket(type, pointerId, flags, x, y, p1, p2, this.inputSeq);
    if (this.worker) {
      this.worker.postMessage({ type: 'input', buffer: pkt }, [pkt]);
    } else if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(pkt);
    }
  }

  private attachInputForwarding(): void {
    const activePointers = new Map<number, { x: number; y: number }>();
    let initialPinchDist = 0;

    const normCoords = (e: PointerEvent): [number, number] => {
      const r = this.canvas.getBoundingClientRect();
      const x = r.width > 0 ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0.5;
      const y = r.height > 0 ? Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) : 0.5;
      return [x, y];
    };

    const onDown = (e: PointerEvent) => {
      const [x, y] = normCoords(e);
      activePointers.set(e.pointerId, { x, y });
      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        initialPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
      this.sendInputPacket(INPUT_POINTER_DOWN, e.pointerId, e.buttons, x, y, e.pressure, 0);
      this.fallbackTouch = { x, y, active: true, rippleT: performance.now(), rippleX: x, rippleY: y };
    };

    const onMove = (e: PointerEvent) => {
      if (!activePointers.has(e.pointerId)) return;
      const [x, y] = normCoords(e);
      activePointers.set(e.pointerId, { x, y });
      if (activePointers.size === 2 && initialPinchDist > 0.01) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        this.sendInputPacket(
          INPUT_PINCH,
          0,
          0,
          (pts[0].x + pts[1].x) * 0.5,
          (pts[0].y + pts[1].y) * 0.5,
          dist / initialPinchDist,
          0,
        );
      } else {
        this.sendInputPacket(INPUT_POINTER_MOVE, e.pointerId, e.buttons, x, y, e.pressure, 0);
      }
      this.fallbackTouch = { ...this.fallbackTouch, x, y, active: true };
    };

    const onUp = (e: PointerEvent) => {
      const [x, y] = normCoords(e);
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) initialPinchDist = 0;
      this.sendInputPacket(INPUT_POINTER_UP, e.pointerId, 0, x, y, 0, 0);
      this.fallbackTouch = { ...this.fallbackTouch, active: false };
    };

    const onCancel = (e: PointerEvent) => {
      const [x, y] = normCoords(e);
      activePointers.delete(e.pointerId);
      initialPinchDist = 0;
      this.sendInputPacket(INPUT_POINTER_CANCEL, e.pointerId, 0, x, y, 0, 0);
      this.fallbackTouch = { ...this.fallbackTouch, active: false };
    };

    this.canvas.addEventListener('pointerdown', onDown);
    this.canvas.addEventListener('pointermove', onMove);
    this.canvas.addEventListener('pointerup', onUp);
    this.canvas.addEventListener('pointercancel', onCancel);

    this.cleanupInput = () => {
      this.canvas.removeEventListener('pointerdown', onDown);
      this.canvas.removeEventListener('pointermove', onMove);
      this.canvas.removeEventListener('pointerup', onUp);
      this.canvas.removeEventListener('pointercancel', onCancel);
    };
  }

  // MARK: - Main-thread WebCodecs + WebGL2 Pipeline

  private startMainThreadPipeline(wsUrl: string, subprotocol: string): void {
    this.renderer = new WebGLFrameRenderer(this.canvas, this.options.onError);
    this.lastStatsTime = performance.now();

    const ws = new WebSocket(wsUrl, [subprotocol]);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      try {
        this.handleBinaryPacket(event.data);
      } catch (error) {
        this.options.onError?.(new Error(String(error)));
      }
    };
    ws.onclose = (event) => this.options.onError?.(new Error(`WebSocket closed (${event.code})`));
    ws.onerror = () => {
      this.options.onError?.(new Error('NativeSurface WebSocket connection failed'));
    };
  }

  private handleBinaryPacket(buffer: ArrayBuffer): void {
    const parsed = parseFramePacket(buffer);
    if (!parsed) return;

    if (parsed.type === MSG_CONFIG) {
      const cfg = parseConfigPayload(parsed.payload);
      if (!cfg) return;
      this.currentCodec = cfg.codec;
      this.currentWidth = parsed.width;
      this.currentHeight = parsed.height;
      this.currentStackedAlpha = parsed.stackedAlpha;
      this.configureMainDecoder(
        cfg.codec,
        parsed.width,
        parsed.stackedAlpha ? parsed.height * 2 : parsed.height,
        cfg.description,
      );
      return;
    }

    if (parsed.type === MSG_VIDEO_CHUNK) {
      if (this.decoder?.state !== 'configured') return;
      if (this.awaitingKeyFrame) {
        if (!parsed.isKeyFrame) {
          this.droppedFrames += 1;
          return;
        }
        this.awaitingKeyFrame = false;
      }

      // Later deltas may reference the discarded frame. Resume only at a keyframe.
      if (this.decoder.decodeQueueSize > 2 && !parsed.isKeyFrame) {
        this.droppedFrames += 1;
        this.awaitingKeyFrame = true;
        this.requestKeyFrame();
        return;
      }

      const tsUs = Math.round(parsed.timestampMs * 1000);
      this.pendingDecodeStarts.set(tsUs, performance.now());
      this.byteCount += buffer.byteLength;
      this.encodeUsSum += parsed.encodeTimeUs;
      this.lastFrameSeq = parsed.frameSeq;

      const chunk = new EncodedVideoChunk({
        type: parsed.isKeyFrame ? 'key' : 'delta',
        timestamp: tsUs,
        data: parsed.payload,
      });
      try {
        this.decoder.decode(chunk);
      } catch {
        this.awaitingKeyFrame = true;
        this.requestKeyFrame();
      }
    }
  }

  private configuredFormat = '';

  private configureMainDecoder(codec: string, codedWidth: number, codedHeight: number, description: Uint8Array): void {
    // The native server periodically repeats avcC. Reconfiguring drains WebCodecs.
    const format = [codec, codedWidth, codedHeight, description].join(':');
    if (this.decoder?.state === 'configured' && format === this.configuredFormat) return;
    if (!this.decoder || this.decoder.state === 'closed') {
      this.decoder = new VideoDecoder({
        output: (frame) => {
          const startedAt = this.pendingDecodeStarts.get(frame.timestamp);
          if (startedAt !== undefined) {
            this.pendingDecodeStarts.delete(frame.timestamp);
            this.decodeMsSum += performance.now() - startedAt;
          }
          if (this.pendingDecodeStarts.size > 32) {
            this.pendingDecodeStarts.clear();
          }
          try {
            if (!this.renderer || this.renderer.contextLost) return;
            this.renderer.drawVideoFrame(frame, this.currentWidth, this.currentHeight, this.currentStackedAlpha);
            this.frameDrawn(frame.timestamp);
          } catch (error) {
            this.options.onError?.(new Error(String(error)));
            return;
          } finally {
            frame.close();
          }
          this.recordTelemetryFrame('main-webcodecs');
        },
        error: (err) => {
          this.awaitingKeyFrame = true;
          this.options.onError?.(err instanceof Error ? err : new Error(String(err)));
        },
      });
    }

    // Discard pending output from the previous geometry before drawing the new stream.
    if (this.configuredFormat && this.decoder.state === 'configured') this.decoder.reset();
    this.pendingDecodeStarts.clear();
    this.awaitingKeyFrame = true;
    this.decoder.configure({
      codec,
      codedWidth,
      codedHeight,
      description,
      optimizeForLatency: true,
      hardwareAcceleration: 'prefer-hardware',
    });
    this.configuredFormat = format;
  }

  private recordTelemetryFrame(mode: SurfaceTelemetry['rendererMode']): void {
    this.frameCount += 1;
    const now = performance.now();
    const dt = now - this.lastStatsTime;
    if (dt >= 500) {
      const sec = dt / 1000;
      const fps = Math.round((this.frameCount / sec) * 10) / 10;
      const nativeEncodeMs =
        this.frameCount > 0 ? Math.round((this.encodeUsSum / this.frameCount / 1000) * 100) / 100 : 0;
      const webDecodeMs = this.frameCount > 0 ? Math.round((this.decodeMsSum / this.frameCount) * 100) / 100 : 0;
      const bitrateMbps = Math.round(((this.byteCount * 8) / sec / 1_000_000) * 100) / 100;

      this.options.onTelemetry?.({
        fps,
        nativeEncodeMs,
        webDecodeMs,
        bitrateMbps,
        frameSeq: this.lastFrameSeq,
        droppedFrames: this.droppedFrames,
        width: this.currentWidth,
        height: this.currentHeight,
        stackedAlpha: this.currentStackedAlpha,
        rendererMode: mode,
        renderer: this.renderer?.renderer ?? '2d',
        rendererReason: this.renderer?.renderer === '2d' ? 'WebGL2 unavailable' : undefined,
        codec: this.currentCodec,
      });

      this.frameCount = 0;
      this.byteCount = 0;
      this.encodeUsSum = 0;
      this.decodeMsSum = 0;
      this.lastStatsTime = now;
    }
  }

  // MARK: - Off-Main-Thread Worker + OffscreenCanvas Pipeline

  private startWorkerPipeline(wsUrl: string, subprotocol: string): void {
    const offscreen = this.canvas.transferControlToOffscreen();
    const blob = new Blob([INLINE_WORKER_SOURCE], { type: 'application/javascript' });
    this.workerUrl = URL.createObjectURL(blob);
    const worker = new Worker(this.workerUrl);
    this.worker = worker;

    worker.onerror = (event) => {
      if (this.worker === worker) this.options.onError?.(new Error(event.message || 'Surface worker failed'));
    };
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (this.worker !== worker) return;
      if (msg?.type === 'telemetry') {
        this.options.onTelemetry?.(msg.stats as SurfaceTelemetry);
      } else if (msg?.type === 'requestKeyFrame') {
        this.requestKeyFrame();
      } else if (msg?.type === 'error') {
        this.options.onError?.(new Error(String(msg.message)));
      }
    };

    worker.postMessage(
      {
        type: 'init',
        canvas: offscreen,
        acknowledgeFrames: this.acknowledgeFrames,
        wsUrl,
        subprotocol,
      },
      [offscreen],
    );
  }

  // MARK: - Desktop Browser Preview Fallback (no native host required)

  private fallbackTouch = { x: 0.5, y: 0.5, active: false, rippleT: -10000, rippleX: 0.5, rippleY: 0.5 };

  private startWebFallbackPreview(width: number, height: number, stackedAlpha: boolean): void {
    this.canvas.width = width;
    this.canvas.height = height;
    const ctx = this.canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D unavailable');

    this.lastStatsTime = performance.now();
    this.currentCodec = 'web-canvas2d-sim';
    const startT = performance.now();

    const loop = (now: number) => {
      if (!this.started) return;
      const t = (now - startT) / 1000;
      const w = this.canvas.width;
      const h = this.canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (!stackedAlpha) {
        ctx.fillStyle = '#0c101c';
        ctx.fillRect(0, 0, w, h);
      }

      const cx = this.fallbackTouch.active ? this.fallbackTouch.x * w : (0.5 + Math.sin(t * 0.9) * 0.18) * w;
      const cy = this.fallbackTouch.active ? this.fallbackTouch.y * h : (0.5 + Math.cos(t * 0.7) * 0.14) * h;
      const r = Math.min(w, h) * 0.28 * (1 + 0.04 * Math.sin(t * 3.1));

      const hue = (t * 50) % 360;
      const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.08, cx, cy, r * 1.25);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.28, `hsl(${hue}, 85%, 65%)`);
      grad.addColorStop(0.7, `hsl(${(hue + 110) % 360}, 85%, 45%)`);
      grad.addColorStop(1, 'rgba(15, 23, 42, 0)');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.25, 0, Math.PI * 2);
      ctx.fill();

      const dtRipple = (now - this.fallbackTouch.rippleT) / 1000;
      if (dtRipple >= 0 && dtRipple < 1.8) {
        ctx.strokeStyle = `rgba(125, 240, 255, ${1 - dtRipple / 1.8})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(
          this.fallbackTouch.rippleX * w,
          this.fallbackTouch.rippleY * h,
          dtRipple * Math.min(w, h) * 0.55,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
      }

      this.lastFrameSeq += 1;
      this.recordTelemetryFrame('web-fallback');
      this.fallbackRaf = requestAnimationFrame(loop);
    };

    this.fallbackRaf = requestAnimationFrame(loop);
  }
}

// Self-contained inline Blob Worker: owns WebSocket + VideoDecoder + WebGL2 on OffscreenCanvas.
// Keeps frame decoding & GPU compositing 100% off the main UI thread!
const INLINE_WORKER_SOURCE = `
const MAGIC = 0x434e5346;
const HEADER = 24;
const MSG_CONFIG = 1;
const MSG_VIDEO_CHUNK = 2;
const FLAG_KEY = 1;
const FLAG_ALPHA = 2;

let canvas = null;
let gl = null;
let ctx2d = null;
let program = null;
let tex = null;
let uStackedAlpha = null;
let ws = null;
let decoder = null;
let awaitingKey = true;
let drawAck = null;
let curW = 640, curH = 480, curAlpha = false, curCodec = '';
let frameCount = 0, byteCount = 0, encodeUsSum = 0, decodeMsSum = 0, dropped = 0, lastSeq = 0;
let lastStats = performance.now();
const decodeStarts = new Map();
let configuredFormat = '';

const drawCanvasFrame = ${drawCanvasFrame.toString()};
let lost = false;
function initRenderer(offscreen) {
  canvas = offscreen;
  gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    desynchronized: true,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    ctx2d = canvas.getContext('2d', { alpha: true });
    if (!ctx2d) throw new Error('Neither WebGL2 nor Canvas 2D is available');
    return;
  }
  canvas.addEventListener('webglcontextlost', () => {
    lost = true;
    self.postMessage({type:'error', message:'WebGL2 context lost (possible context limit)'});
  });
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, \`#version 300 es
    out vec2 v_uv;
    void main() {
      vec2 pos[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
      vec2 p = pos[gl_VertexID];
      v_uv = vec2((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
      gl_Position = vec4(p, 0.0, 1.0);
    }\`);
  const fs = compile(gl.FRAGMENT_SHADER, \`#version 300 es
    precision mediump float;
    in vec2 v_uv;
    uniform sampler2D u_tex;
    uniform float u_stackedAlpha;
    out vec4 fragColor;
    void main() {
      if (u_stackedAlpha > 0.5) {
        vec3 rgb = texture(u_tex, vec2(v_uv.x, v_uv.y * 0.5)).rgb;
        float a = texture(u_tex, vec2(v_uv.x, 0.5 + v_uv.y * 0.5)).r;
        fragColor = vec4(rgb * a, a);
      } else {
        fragColor = texture(u_tex, v_uv);
      }
    }\`);
  program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('WebGL2 link failed');
  tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  uStackedAlpha = gl.getUniformLocation(program, 'u_stackedAlpha');
}

function drawFrame(frame) {
  if (canvas.width !== curW || canvas.height !== curH) {
    canvas.width = curW;
    canvas.height = curH;
  }
  if (gl && program && tex) {
    gl.viewport(0, 0, curW, curH);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    gl.uniform1f(uStackedAlpha, curAlpha ? 1.0 : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  } else if (ctx2d) {
    drawCanvasFrame(ctx2d, frame, curW, curH, curAlpha);
  }
}

function emitStats() {
  frameCount += 1;
  const now = performance.now();
  const dt = now - lastStats;
  if (dt >= 500) {
    const sec = dt / 1000;
    self.postMessage({
      type: 'telemetry',
      stats: {
        fps: Math.round((frameCount / sec) * 10) / 10,
        nativeEncodeMs: frameCount ? Math.round((encodeUsSum / frameCount / 1000) * 100) / 100 : 0,
        webDecodeMs: frameCount ? Math.round((decodeMsSum / frameCount) * 100) / 100 : 0,
        bitrateMbps: Math.round(((byteCount * 8) / sec / 1e6) * 100) / 100,
        frameSeq: lastSeq,
        droppedFrames: dropped,
        width: curW,
        height: curH,
        stackedAlpha: curAlpha,
        rendererMode: 'worker-webcodecs',
        renderer: gl ? 'webgl2' : '2d',
        rendererReason: gl ? undefined : 'WebGL2 unavailable',
        codec: curCodec,
      },
    });
    frameCount = 0; byteCount = 0; encodeUsSum = 0; decodeMsSum = 0; lastStats = now;
  }
}

function handlePacket(buf) {
  if (buf.byteLength < HEADER) return;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== MAGIC) return;
  const type = v.getUint8(4);
  const flags = v.getUint8(5);
  const w = v.getUint16(6, true);
  const h = v.getUint16(8, true);
  const encUs = v.getUint16(10, true);
  const seq = v.getUint32(12, true);
  const tsMs = v.getFloat64(16, true);
  const payload = new Uint8Array(buf, HEADER);

  if (type === MSG_CONFIG) {
    if (payload.byteLength < 2) return;
    const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const codecLen = pv.getUint16(0, true);
    curCodec = new TextDecoder().decode(payload.subarray(2, 2 + codecLen));
    const desc = payload.slice(2 + codecLen);
    curW = w;
    curH = h;
    curAlpha = (flags & FLAG_ALPHA) !== 0;

    const format = [curCodec, w, h, curAlpha, desc].join(':');
    if (decoder?.state === 'configured' && format === configuredFormat) return;
    if (!decoder || decoder.state === 'closed') {
      decoder = new VideoDecoder({
        output(frame) {
          const st = decodeStarts.get(frame.timestamp);
          if (st !== undefined) {
            decodeStarts.delete(frame.timestamp);
            decodeMsSum += performance.now() - st;
          }
          if (decodeStarts.size > 32) decodeStarts.clear();
          if (lost) { frame.close(); return; }
          try { drawFrame(frame); } catch (error) { frame.close(); throw error; }
          if (drawAck && ws.readyState === WebSocket.OPEN) {
            drawAck.setUint32(20, Math.round(frame.timestamp / 1000), true);
            ws.send(drawAck.buffer);
          }
          frame.close();
          emitStats();
        },
        error(e) {
          awaitingKey = true;
          self.postMessage({ type: 'error', message: String(e) });
        },
      });
    }
    if (configuredFormat && decoder.state === 'configured') decoder.reset();
    decodeStarts.clear();
    awaitingKey = true;
    decoder.configure({
      codec: curCodec,
      codedWidth: curW,
      codedHeight: curAlpha ? curH * 2 : curH,
      description: desc,
      optimizeForLatency: true,
      hardwareAcceleration: 'prefer-hardware',
    });
    configuredFormat = format;
    return;
  }

  if (type === MSG_VIDEO_CHUNK) {
    if (!decoder || decoder.state !== 'configured') return;
    const isKey = (flags & FLAG_KEY) !== 0;
    if (awaitingKey) {
      if (!isKey) {
        dropped += 1;
        return;
      }
      awaitingKey = false;
    }
    if (decoder.decodeQueueSize > 2 && !isKey) {
      dropped += 1;
      awaitingKey = true;
      self.postMessage({ type: 'requestKeyFrame' });
      return;
    }
    const tsUs = Math.round(tsMs * 1000);
    decodeStarts.set(tsUs, performance.now());
    byteCount += buf.byteLength;
    encodeUsSum += encUs;
    lastSeq = seq;
    try {
      decoder.decode(new EncodedVideoChunk({ type: isKey ? 'key' : 'delta', timestamp: tsUs, data: payload }));
    } catch {
      awaitingKey = true;
      self.postMessage({ type: 'requestKeyFrame' });
    }
  }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    if (m.acknowledgeFrames) {
      drawAck = new DataView(new ArrayBuffer(24));
      drawAck.setUint8(0, ${INPUT_FRAME_DRAWN});
    }
    initRenderer(m.canvas);
    ws = new WebSocket(m.wsUrl, [m.subprotocol]);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) handlePacket(ev.data);
    };
    ws.onclose = (event) => self.postMessage({ type: 'error', message: 'Worker WebSocket closed (' + event.code + ')' });
    ws.onerror = () => self.postMessage({ type: 'error', message: 'Worker WebSocket error' });
  } else if (m.type === 'input') {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(m.buffer);
  } else if (m.type === 'stop') {
    try { ws?.close(); } catch {}
    try { decoder?.close(); } catch {}
  }
};
`;
