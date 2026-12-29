import { describe, expect, it } from 'vitest';
import {
  buildSubprotocol,
  encodeInputPacket,
  FLAG_KEY_FRAME,
  FLAG_STACKED_ALPHA,
  INPUT_POINTER_MOVE,
  MSG_CONFIG,
  MSG_VIDEO_CHUNK,
  parseConfigPayload,
  parseFramePacket,
  WIRE_HEADER_SIZE,
  WIRE_INPUT_SIZE,
  WIRE_MAGIC,
} from './wire';

describe('CNSF binary wire protocol', () => {
  it('parses video chunk frame header + payload', () => {
    const payload = new Uint8Array([0, 0, 0, 2, 0x65, 0x88]);
    const buf = new ArrayBuffer(WIRE_HEADER_SIZE + payload.length);
    const view = new DataView(buf);
    view.setUint32(0, WIRE_MAGIC, true);
    view.setUint8(4, MSG_VIDEO_CHUNK);
    view.setUint8(5, FLAG_KEY_FRAME | FLAG_STACKED_ALPHA);
    view.setUint16(6, 720, true);
    view.setUint16(8, 540, true);
    view.setUint16(10, 1850, true);
    view.setUint32(12, 101, true);
    view.setFloat64(16, 9876.5, true);
    new Uint8Array(buf, WIRE_HEADER_SIZE).set(payload);

    const parsed = parseFramePacket(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.type).toBe(MSG_VIDEO_CHUNK);
    expect(parsed!.isKeyFrame).toBe(true);
    expect(parsed!.stackedAlpha).toBe(true);
    expect(parsed!.width).toBe(720);
    expect(parsed!.height).toBe(540);
    expect(parsed!.encodeTimeUs).toBe(1850);
    expect(parsed!.frameSeq).toBe(101);
    expect(parsed!.timestampMs).toBeCloseTo(9876.5);
    expect(Array.from(parsed!.payload)).toEqual([0, 0, 0, 2, 0x65, 0x88]);
  });

  it('parses config payload with codec string and avcC description', () => {
    const codecBytes = new TextEncoder().encode('avc1.4D001F');
    const avcC = new Uint8Array([1, 0x4d, 0x00, 0x1f, 0xff]);
    const payload = new Uint8Array(2 + codecBytes.length + avcC.length);
    new DataView(payload.buffer).setUint16(0, codecBytes.length, true);
    payload.set(codecBytes, 2);
    payload.set(avcC, 2 + codecBytes.length);

    const parsed = parseConfigPayload(payload);
    expect(parsed).not.toBeNull();
    expect(parsed!.codec).toBe('avc1.4D001F');
    expect(Array.from(parsed!.description)).toEqual([1, 0x4d, 0x00, 0x1f, 0xff]);
    expect(MSG_CONFIG).toBe(1);
  });

  it('encodes 24-byte input event packet and builds valid subprotocol', () => {
    const pkt = encodeInputPacket(INPUT_POINTER_MOVE, 1, 1, 0.25, 0.75, 0.5, 0, 42);
    expect(pkt.byteLength).toBe(WIRE_INPUT_SIZE);
    const v = new DataView(pkt);
    expect(v.getUint8(0)).toBe(INPUT_POINTER_MOVE);
    expect(v.getFloat32(4, true)).toBeCloseTo(0.25);
    expect(v.getFloat32(8, true)).toBeCloseTo(0.75);
    expect(v.getUint32(20, true)).toBe(42);
    expect(buildSubprotocol('deadbeef', 'hero-1')).toBe('cnsf.deadbeef.hero-1');
  });
});
