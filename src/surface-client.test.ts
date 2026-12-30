import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeSurfaceClient } from './surface-client';
import { FLAG_KEY_FRAME, MSG_CONFIG, MSG_VIDEO_CHUNK, WIRE_HEADER_SIZE, WIRE_MAGIC } from './wire';

function packet(type: number, flags = 0, version = 1) {
  const payload = type === MSG_CONFIG ? [1, 0, 65, version] : [0];
  const buffer = new ArrayBuffer(WIRE_HEADER_SIZE + payload.length);
  const view = new DataView(buffer);
  view.setUint32(0, WIRE_MAGIC, true);
  view.setUint8(4, type);
  view.setUint8(5, flags);
  view.setUint16(6, 640, true);
  view.setUint16(8, 480, true);
  new Uint8Array(buffer, WIRE_HEADER_SIZE).set(payload);
  return buffer;
}

afterEach(() => vi.unstubAllGlobals());

it.each(['main', 'worker'])('%s keeps the decoder warm and recovers at a keyframe', async (mode) => {
  const configure = vi.fn();
  const reset = vi.fn();
  const decode = vi.fn();
  let queue = 0;
  class Decoder {
    state = 'configured';
    configure = configure;
    reset = reset;
    decode = decode;
    get decodeQueueSize() {
      return queue;
    }
  }
  const mocks = { VideoDecoder: Decoder, EncodedVideoChunk: class {} };
  const canvas = { transferControlToOffscreen: () => ({}) } as unknown as HTMLCanvasElement;
  const client = new NativeSurfaceClient(canvas, { producer: 'demo-metal' });
  let send = (buffer: ArrayBuffer) => client['handleBinaryPacket'](buffer);
  const request = vi.spyOn(client, 'requestKeyFrame').mockImplementation(() => {});
  if (mode === 'worker') {
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.stubGlobal(
      'Worker',
      class {
        postMessage() {}
      },
    );
    client['startWorkerPipeline']('ws://localhost', 'test');
    const script = await (blob.mock.calls[0][0] as Blob).text();
    blob.mockRestore();
    const self = { postMessage: (data: unknown) => client['worker']!.onmessage!({ data } as MessageEvent) };
    send = runInNewContext(script + '\nhandlePacket', { ...mocks, self, performance, TextDecoder });
  } else {
    for (const [key, value] of Object.entries(mocks)) vi.stubGlobal(key, value);
  }

  send(packet(MSG_CONFIG));
  send(packet(MSG_VIDEO_CHUNK, FLAG_KEY_FRAME));
  send(packet(MSG_CONFIG));
  send(packet(MSG_VIDEO_CHUNK));
  expect(configure).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(2);

  queue = 3;
  send(packet(MSG_VIDEO_CHUNK));
  queue = 0;
  send(packet(MSG_VIDEO_CHUNK));
  expect(request).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(2);
  send(packet(MSG_VIDEO_CHUNK, FLAG_KEY_FRAME));
  expect(decode).toHaveBeenCalledTimes(3);

  send(packet(MSG_CONFIG, 0, 2));
  expect(configure).toHaveBeenCalledTimes(2);
  expect(reset).toHaveBeenCalledTimes(1);
  send(packet(MSG_VIDEO_CHUNK));
  expect(decode).toHaveBeenCalledTimes(3);

  for (const [width, height] of [
    [480, 640],
    [640, 480],
    [480, 640],
  ]) {
    const config = packet(MSG_CONFIG);
    const view = new DataView(config);
    view.setUint16(6, width, true);
    view.setUint16(8, height, true);
    send(config);
    send(config);
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ codedWidth: width, codedHeight: height }));
    send(packet(MSG_VIDEO_CHUNK));
    send(packet(MSG_VIDEO_CHUNK, FLAG_KEY_FRAME));
  }
  expect(reset).toHaveBeenCalledTimes(4);
  expect(decode).toHaveBeenCalledTimes(6);
});

it('returns the displayed timestamp modulo 32 bits only for feedback streams', () => {
  const client = new NativeSurfaceClient({} as HTMLCanvasElement, { producer: 'demo-metal' });
  const send = vi.fn();
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  client['ws'] = { readyState: 1, send } as unknown as WebSocket;
  client['frameDrawn'](1000);
  expect(send).not.toHaveBeenCalled();
  client['acknowledgeFrames'] = true;
  client['frameDrawn']((2 ** 32 + 42) * 1000);
  const input = new DataView(send.mock.calls[0][0]);
  expect(input.getUint8(0)).toBe(9);
  expect(input.getUint32(20, true)).toBe(42);
});

it('isolates 20 native streams, reports fallback and releases each socket once', async () => {
  const { Capacitor } = await import('@capacitor/core');
  const { NativeSurface } = await import('./plugin');
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('VideoDecoder', class {});
  const sockets: string[] = [];
  const close = vi.fn();
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor(_url: string, protocols: string[]) {
        sockets.push(protocols[0]);
      }
      close = close;
    },
  );
  const start = vi.fn(async () => ({ width: 240, height: 160, port: 1234, token: 'token', stackedAlpha: true }));
  const stop = vi.fn(async () => {});
  const plugin = await import('./plugin');
  vi.spyOn(plugin, 'NativeSurface', 'get').mockReturnValue({
    ...NativeSurface,
    startSurface: start,
    stopSurface: stop,
  } as unknown as typeof NativeSurface);
  const onTelemetry = vi.fn();
  const clients = Array.from(
    { length: 20 },
    (_, i) =>
      new NativeSurfaceClient(
        Object.assign(new EventTarget(), {
          getBoundingClientRect: () => ({}),
          getContext: (type: string) => (type === '2d' ? {} : null),
        }) as unknown as HTMLCanvasElement,
        { surfaceId: 'test_' + i, producer: 'demo-metal', forwardInput: false, onTelemetry },
      ),
  );
  try {
    await Promise.all(clients.map((client) => client.start()));
    expect(new Set(sockets).size).toBe(20);
    clients[0]['lastStatsTime'] = performance.now() - 600;
    clients[0]['recordTelemetryFrame']('main-webcodecs');
    expect(onTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ renderer: '2d', rendererReason: 'WebGL2 unavailable' }),
    );
    await clients[0].stop();
    expect(close).toHaveBeenCalledTimes(1);
    await Promise.all(clients.map((client) => client.stop()));
    expect(close).toHaveBeenCalledTimes(20);
    expect(stop).toHaveBeenCalledTimes(20);
    for (const client of clients) expect(stop).toHaveBeenCalledWith({ surfaceId: client.surfaceId });
    const pending = clients[0].start();
    await clients[0].stop();
    await pending;
    expect(sockets).toHaveLength(20);
    expect(stop).toHaveBeenCalledTimes(21);
  } finally {
    vi.restoreAllMocks();
  }
});

it('reports context eviction once and detaches the listener on destroy', async () => {
  const { WebGLFrameRenderer } = await import('./webgl-renderer');
  const canvas = Object.assign(new EventTarget(), { getContext: () => ({}) }) as unknown as HTMLCanvasElement;
  const error = vi.fn();
  const init = vi.spyOn(WebGLFrameRenderer.prototype as any, 'initGL').mockImplementation(() => {});
  const renderer = new WebGLFrameRenderer(canvas, error);
  init.mockRestore();
  expect(renderer.renderer).toBe('webgl2');
  canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(renderer.contextLost).toBe(true);
  renderer.destroy();
  canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls[0][0].message).toContain('context lost');
});

it('reconstructs the stacked mask on Canvas 2D when WebGL2 is unavailable', async () => {
  const { WebGLFrameRenderer } = await import('./webgl-renderer');
  const color = { data: new Uint8ClampedArray([10, 20, 30, 255]) };
  const mask = { data: new Uint8ClampedArray([71, 71, 71, 255]) };
  const ctx = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: vi.fn().mockReturnValueOnce(color).mockReturnValueOnce(mask),
    putImageData: vi.fn(),
  };
  const canvas = Object.assign(new EventTarget(), {
    getContext: (type: string) => (type === '2d' ? ctx : null),
  }) as unknown as HTMLCanvasElement;
  const renderer = new WebGLFrameRenderer(canvas);
  renderer.drawVideoFrame({ displayWidth: 1, displayHeight: 2 } as VideoFrame, 1, 1, true);
  expect(ctx.putImageData).toHaveBeenCalledWith(color, 0, 0);
  expect(Array.from(color.data)).toEqual([10, 20, 30, 71]);
  renderer.destroy();
});
