import fs from 'node:fs/promises';
import { sha256 } from '../fingerprint.js';
import { EngineError } from '../util.js';
import { DEFAULTS } from '../config.js';

/**
 * Fallback extractor for arbitrary bytes. It cuts the file into fixed byte
 * windows and stores the first 128 bits of each SHA-256 chunk digest as the
 * interval fingerprint (two 64-bit words). The whole-file SHA-256 is checked
 * separately for exact copies.
 */
export async function extractByteIntervals(filePath, options = {}) {
  const chunkBytes = options.chunkBytes ?? DEFAULTS.binaryChunkBytes;
  const kind = options.kind ?? 'binary';
  const warnings = [...(options.warnings ?? [])];
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(chunkBytes);
    const records = [];
    let offset = 0;
    let seq = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, chunkBytes, offset);
      if (bytesRead === 0) break;
      const digest = sha256(buffer.subarray(0, bytesRead));
      records.push({
        seq,
        offset,
        span: bytesRead,
        fp: digest.readBigUInt64BE(0),
        aux: digest.readBigUInt64BE(8),
      });
      seq += 1;
      offset += bytesRead;
    }
    if (records.length === 0) throw new EngineError('EMPTY_FILE', 'The file is empty.');
    return {
      kind,
      interval: chunkBytes,
      intervalUnit: 'bytes',
      effectiveInterval: chunkBytes,
      chunks: records,
      globalFp: 0n,
      meta: {
        extractor: 'byte-interval',
        chunkBytes,
        chunkCount: records.length,
        bytes: offset,
        warnings,
      },
    };
  } finally {
    await handle.close();
  }
}
