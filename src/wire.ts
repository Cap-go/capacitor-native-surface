export const WIRE_MAGIC = 0x434e5346; // "CNSF"
export const WIRE_HEADER_SIZE = 24;
export const WIRE_INPUT_SIZE = 24;

export const MSG_CONFIG = 1;
export const MSG_VIDEO_CHUNK = 2;
export const MSG_RAW_RGBA = 3;
export const MSG_METRICS = 4;

export const FLAG_KEY_FRAME = 1 << 0;
export const FLAG_STACKED_ALPHA = 1 << 1;
export const FLAG_ANNEX_B = 1 << 2;

export const INPUT_POINTER_DOWN = 1;
export const INPUT_POINTER_MOVE = 2;
export const INPUT_POINTER_UP = 3;
export const INPUT_POINTER_CANCEL = 4;
export const INPUT_PINCH = 5;
export const INPUT_RESIZE = 6;
export const INPUT_REQUEST_KEYFRAME = 7;
export const INPUT_SET_PARAMS = 8;
export const INPUT_FRAME_DRAWN = 9;

export interface ParsedFrameHeader {
  type: number;
  flags: number;
  isKeyFrame: boolean;
  stackedAlpha: boolean;
  width: number;
  height: number;
  encodeTimeUs: number;
  frameSeq: number;
  timestampMs: number;
  payload: Uint8Array;
}

export interface ParsedConfigPayload {
  codec: string;
  description: Uint8Array;
}

export function parseFramePacket(buffer: ArrayBuffer): ParsedFrameHeader | null {
  if (buffer.byteLength < WIRE_HEADER_SIZE) return null;
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== WIRE_MAGIC) return null;

  const type = view.getUint8(4);
  const flags = view.getUint8(5);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  const encodeTimeUs = view.getUint16(10, true);
  const frameSeq = view.getUint32(12, true);
  const timestampMs = view.getFloat64(16, true);
  const payload = new Uint8Array(buffer, WIRE_HEADER_SIZE);

  return {
    type,
    flags,
    isKeyFrame: (flags & FLAG_KEY_FRAME) !== 0,
    stackedAlpha: (flags & FLAG_STACKED_ALPHA) !== 0,
    width,
    height,
    encodeTimeUs,
    frameSeq,
    timestampMs,
    payload,
  };
}

export function parseConfigPayload(payload: Uint8Array): ParsedConfigPayload | null {
  if (payload.byteLength < 2) return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const codecLen = view.getUint16(0, true);
  if (payload.byteLength < 2 + codecLen) return null;
  const codecBytes = payload.subarray(2, 2 + codecLen);
  const codec = new TextDecoder().decode(codecBytes);
  const description = payload.slice(2 + codecLen);
  return { codec, description };
}

export function encodeInputPacket(
  type: number,
  pointerId: number,
  flags: number,
  x: number,
  y: number,
  param1: number,
  param2: number,
  seq: number,
): ArrayBuffer {
  const buf = new ArrayBuffer(WIRE_INPUT_SIZE);
  const view = new DataView(buf);
  view.setUint8(0, type);
  view.setUint8(1, pointerId & 0xff);
  view.setUint16(2, flags & 0xffff, true);
  view.setFloat32(4, x, true);
  view.setFloat32(8, y, true);
  view.setFloat32(12, param1, true);
  view.setFloat32(16, param2, true);
  view.setUint32(20, seq >>> 0, true);
  return buf;
}

export function buildSubprotocol(token: string, surfaceId: string): string {
  const safeId = surfaceId.replace(/[^A-Za-z0-9_-]/g, '_');
  return `cnsf.${token}.${safeId}`;
}
