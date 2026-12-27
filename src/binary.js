import { KINDS, KIND_BY_CODE } from './config.js';

export const BINARY_MAGIC = 'HZAS';
export const BINARY_VERSION = 1;
export const BINARY_ALGO_VERSION = 2;
export const BINARY_HEADER_SIZE = 96;
export const BINARY_RECORD_SIZE = 32;

export class BinaryFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BinaryFormatError';
    this.code = 'BINARY_FORMAT';
  }
}

function assertUint32(value, field) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new BinaryFormatError(`${field} must fit in an unsigned 32-bit integer.`);
  }
}

/**
 * Binary layout (big-endian, fixed width, no JSON):
 *
 * Header, 96 bytes
 *   0..3    magic "HZAS"
 *   4       format version (1)
 *   5       kind code (1 video, 2 audio, 3 image, 4 document, 5 binary)
 *   6       algorithm version (1)
 *   7       header size (96)
 *   8..39   label, ASCII, NUL padded
 *   40..47  created time, unix milliseconds (uint64)
 *   48..79  SHA-256 of the original file bytes
 *   80..83  base interval (uint32)
 *   84..87  record count (uint32)
 *   88..95  global fingerprint (uint64, image pHash or zero)
 *
 * Record, 32 bytes each
 *   0..3    sequence
 *   4..7    offset (ms, token index, band row, or byte offset)
 *   8..11   span
 *   12..19  primary fingerprint (uint64)
 *   20..27  channel (video: 0 frame, 1 audio landmark, 2 cropped frame;
 *           image: view number) or the second 64 bits of a byte-window hash
 *   28..31  reserved (zero)
 */
export function encodeSignature({ label, kind, createdAtMs, contentSha256, intervalValue, globalFp = 0n, records }) {
  const kindMeta = KINDS[kind];
  if (!kindMeta) throw new BinaryFormatError(`Unknown kind: ${kind}`);
  const labelBytes = Buffer.from(String(label), 'ascii');
  if (labelBytes.length === 0 || labelBytes.length > 32) {
    throw new BinaryFormatError('label must be 1 to 32 ASCII bytes.');
  }
  const contentHash = Buffer.isBuffer(contentSha256)
    ? contentSha256
    : Buffer.from(String(contentSha256), 'hex');
  if (contentHash.length !== 32) throw new BinaryFormatError('contentSha256 must be 32 bytes.');
  assertUint32(intervalValue, 'intervalValue');
  assertUint32(records.length, 'record count');

  const buffer = Buffer.alloc(BINARY_HEADER_SIZE + records.length * BINARY_RECORD_SIZE);
  buffer.write(BINARY_MAGIC, 0, 4, 'ascii');
  buffer.writeUInt8(BINARY_VERSION, 4);
  buffer.writeUInt8(kindMeta.code, 5);
  buffer.writeUInt8(BINARY_ALGO_VERSION, 6);
  buffer.writeUInt8(BINARY_HEADER_SIZE, 7);
  labelBytes.copy(buffer, 8);
  buffer.writeBigUInt64BE(BigInt(createdAtMs), 40);
  contentHash.copy(buffer, 48);
  buffer.writeUInt32BE(intervalValue, 80);
  buffer.writeUInt32BE(records.length, 84);
  buffer.writeBigUInt64BE(BigInt.asUintN(64, BigInt(globalFp)), 88);

  let at = BINARY_HEADER_SIZE;
  for (const record of records) {
    assertUint32(record.seq, 'record.seq');
    assertUint32(record.offset, 'record.offset');
    assertUint32(record.span, 'record.span');
    buffer.writeUInt32BE(record.seq, at);
    buffer.writeUInt32BE(record.offset, at + 4);
    buffer.writeUInt32BE(record.span, at + 8);
    buffer.writeBigUInt64BE(BigInt.asUintN(64, BigInt(record.fp ?? 0n)), at + 12);
    buffer.writeBigUInt64BE(BigInt.asUintN(64, BigInt(record.aux ?? 0n)), at + 20);
    buffer.writeUInt32BE(0, at + 28);
    at += BINARY_RECORD_SIZE;
  }
  return buffer;
}

export function decodeSignature(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < BINARY_HEADER_SIZE) throw new BinaryFormatError('Signature is shorter than its header.');
  if (buffer.subarray(0, 4).toString('ascii') !== BINARY_MAGIC) throw new BinaryFormatError('Signature magic does not match HZAS.');
  const version = buffer.readUInt8(4);
  if (version !== BINARY_VERSION) throw new BinaryFormatError(`Unsupported signature version: ${version}`);
  const kindCode = buffer.readUInt8(5);
  const kind = KIND_BY_CODE[kindCode];
  if (!kind) throw new BinaryFormatError(`Unknown kind code: ${kindCode}`);
  const algoVersion = buffer.readUInt8(6);
  const headerSize = buffer.readUInt8(7);
  if (headerSize !== BINARY_HEADER_SIZE) throw new BinaryFormatError(`Unexpected header size: ${headerSize}`);
  const label = buffer.subarray(8, 40).toString('ascii').replace(/\0+$/u, '');
  const createdAtMs = Number(buffer.readBigUInt64BE(40));
  const contentSha256 = buffer.subarray(48, 80).toString('hex');
  const intervalValue = buffer.readUInt32BE(80);
  const recordCount = buffer.readUInt32BE(84);
  const globalFp = buffer.readBigUInt64BE(88);
  const expected = BINARY_HEADER_SIZE + recordCount * BINARY_RECORD_SIZE;
  if (buffer.length !== expected) {
    throw new BinaryFormatError(`Signature length ${buffer.length} does not match record count ${recordCount} (expected ${expected}).`);
  }
  const records = [];
  let at = BINARY_HEADER_SIZE;
  for (let i = 0; i < recordCount; i += 1) {
    records.push({
      seq: buffer.readUInt32BE(at),
      offset: buffer.readUInt32BE(at + 4),
      span: buffer.readUInt32BE(at + 8),
      fp: buffer.readBigUInt64BE(at + 12),
      aux: buffer.readBigUInt64BE(at + 20),
    });
    at += BINARY_RECORD_SIZE;
  }
  return {
    version,
    kind,
    kindCode,
    algoVersion,
    headerSize,
    label,
    createdAtMs,
    contentSha256,
    intervalValue,
    recordCount,
    globalFp,
    records,
    bytes: buffer.length,
  };
}

export function signatureBytesFor(recordCount) {
  return BINARY_HEADER_SIZE + recordCount * BINARY_RECORD_SIZE;
}
