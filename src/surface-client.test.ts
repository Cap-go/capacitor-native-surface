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
