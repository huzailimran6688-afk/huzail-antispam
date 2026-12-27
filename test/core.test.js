import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  BINARY_HEADER_SIZE, BINARY_RECORD_SIZE, BinaryFormatError, decodeSignature, encodeSignature, signatureBytesFor,
} from '../src/binary.js';
import { bands16, hamming64, hex64, popcount32, simhash64, audioFingerprint } from '../src/fingerprint.js';
import { LABEL_PATTERN, createLabel, kindFromLabel } from '../src/labels.js';
import { BooleanIndex } from '../src/search.js';

const SHA = crypto.createHash('sha256').update('hzas-core-test').digest('hex');

describe('HZAS signature binary', () => {
  const records = [
    { seq: 0, offset: 0, span: 2000, fp: 0x0123456789abcdefn, aux: 0xfedcba9876543210n },
    { seq: 1, offset: 2000, span: 2000, fp: 0xffffffffffffffffn, aux: 0n },
    { seq: 2, offset: 4000, span: 2000, fp: 0n, aux: 0x8000000000000001n },
  ];

  it('round-trips every header and record field', () => {
    const buffer = encodeSignature({
      label: 'HZA-VID-0123456789AB',
      kind: 'video',
      createdAtMs: 1790000000123,
      contentSha256: SHA,
      intervalValue: 2000,
      globalFp: 0xa5a5a5a5a5a5a5a5n,
      records,
    });
    assert.equal(buffer.length, signatureBytesFor(records.length));
    assert.equal(buffer.length, BINARY_HEADER_SIZE + records.length * BINARY_RECORD_SIZE);
    assert.equal(buffer.subarray(0, 4).toString('ascii'), 'HZAS');
    assert.equal(buffer.readUInt8(4), 1);
    assert.equal(buffer.readUInt8(5), 1, 'video kind code');
    assert.equal(buffer.readUInt8(7), BINARY_HEADER_SIZE);

    const decoded = decodeSignature(buffer);
    assert.equal(decoded.label, 'HZA-VID-0123456789AB');
    assert.equal(decoded.kind, 'video');
    assert.equal(decoded.createdAtMs, 1790000000123);
    assert.equal(decoded.contentSha256, SHA);
    assert.equal(decoded.intervalValue, 2000);
    assert.equal(decoded.recordCount, 3);
    assert.equal(decoded.globalFp, 0xa5a5a5a5a5a5a5a5n);
    assert.deepEqual(decoded.records, records);
  });

  it('maps each kind to its own code and handles an empty record list', () => {
    const codes = { video: 1, audio: 2, image: 3, document: 4, binary: 5 };
    for (const [kind, code] of Object.entries(codes)) {
      const buffer = encodeSignature({
        label: `HZA-TEST-${code}`, kind, createdAtMs: 1, contentSha256: Buffer.alloc(32), intervalValue: 1, records: [],
      });
      assert.equal(buffer.length, BINARY_HEADER_SIZE);
      assert.equal(buffer.readUInt8(5), code);
      const decoded = decodeSignature(buffer);
      assert.equal(decoded.kind, kind);
      assert.deepEqual(decoded.records, []);
    }
  });

  it('writes records big-endian with a zeroed reserved word', () => {
    const buffer = encodeSignature({
      label: 'HZA-DOC-AAAAAAAAAAAA', kind: 'document', createdAtMs: 5, contentSha256: SHA, intervalValue: 80, records,
    });
    const first = BINARY_HEADER_SIZE;
    assert.equal(buffer.readUInt32BE(first), 0);
    assert.equal(buffer.readUInt32BE(first + 4), 0);
    assert.equal(buffer.readUInt32BE(first + 8), 2000);
    assert.equal(buffer.readBigUInt64BE(first + 12), 0x0123456789abcdefn);
    assert.equal(buffer.readBigUInt64BE(first + 20), 0xfedcba9876543210n);
    assert.equal(buffer.readUInt32BE(first + 28), 0);
    assert.equal(buffer.subarray(8, 40).toString('ascii').replace(/\0+$/u, ''), 'HZA-DOC-AAAAAAAAAAAA');
  });

  it('rejects malformed input instead of guessing', () => {
    const good = encodeSignature({
      label: 'HZA-BIN-AAAAAAAAAAAA', kind: 'binary', createdAtMs: 5, contentSha256: SHA, intervalValue: 1024, records,
    });
    const mutate = (fn) => {
      const copy = Buffer.from(good);
      fn(copy);
      return copy;
    };
    assert.throws(() => decodeSignature(Buffer.alloc(10)), BinaryFormatError);
    assert.throws(() => decodeSignature(mutate((b) => b.write('XXXX', 0, 4, 'ascii'))), /magic/iu);
    assert.throws(() => decodeSignature(mutate((b) => b.writeUInt8(9, 4))), /version/iu);
    assert.throws(() => decodeSignature(mutate((b) => b.writeUInt8(99, 5))), /kind/iu);
    assert.throws(() => decodeSignature(mutate((b) => b.writeUInt8(64, 7))), /header size/iu);
    assert.throws(() => decodeSignature(mutate((b) => b.writeUInt32BE(4, 84))), /length/iu);
    assert.throws(() => decodeSignature(good.subarray(0, good.length - 1)), /length/iu);
  });

  it('refuses invalid encoder arguments', () => {
    const base = { label: 'HZA-DOC-AAAAAAAAAAAA', kind: 'document', createdAtMs: 1, contentSha256: SHA, intervalValue: 80, records: [] };
    assert.throws(() => encodeSignature({ ...base, kind: 'unknown' }), /kind/iu);
    assert.throws(() => encodeSignature({ ...base, label: '' }), /label/iu);
    assert.throws(() => encodeSignature({ ...base, label: 'X'.repeat(33) }), /label/iu);
    assert.throws(() => encodeSignature({ ...base, contentSha256: 'abcd' }), /contentSha256/iu);
    assert.throws(() => encodeSignature({ ...base, intervalValue: -1 }), /intervalValue/iu);
    assert.throws(() => encodeSignature({ ...base, records: [{ seq: 0.5, offset: 0, span: 1, fp: 0n, aux: 0n }] }), /seq/iu);
  });
});

describe('human-manageable labels', () => {
  it('uses a type prefix and 12 uppercase hex characters', () => {
    const expected = { video: 'VID', audio: 'AUD', image: 'IMG', document: 'DOC', binary: 'BIN' };
    for (const [kind, prefix] of Object.entries(expected)) {
      const label = createLabel(kind, () => false);
      assert.match(label, LABEL_PATTERN);
      assert.ok(label.startsWith(`HZA-${prefix}-`));
      assert.equal(kindFromLabel(label), kind);
    }
  });

  it('skips labels that already exist and throws when it cannot find a free one', () => {
    const taken = new Set();
    const first = createLabel('document', (label) => {
      if (taken.size === 0) {
        taken.add(label);
        return true;
      }
      return taken.has(label);
    });
    const second = createLabel('document', (label) => taken.has(label) || label === first);
    assert.notEqual(second, first);
    assert.match(second, LABEL_PATTERN);
    assert.throws(() => createLabel('document', () => true), /unique label/iu);
    assert.equal(kindFromLabel('HZA-XXX-AAAAAAAAAAAA'), null);
    assert.equal(kindFromLabel('not-a-label'), null);
  });
});

describe('Boolean inverted index', () => {
  function randomFp() {
    return BigInt(`0x${crypto.randomBytes(8).toString('hex')}`);
  }

  function entry(label, kind, fps, extra = {}) {
    return {
      label,
      kind,
      globalFp: extra.globalFp ?? 0n,
      meta: extra.meta ?? { extractor: 'test' },
      chunks: fps.map((fp, seq) => ({ seq, offset: seq * 2000, span: 2000, fp, aux: extra.aux?.[seq] ?? 0n })),
    };
  }

  it('always finds a stored picture hash within Hamming distance 15 of a query', () => {
    const index = new BooleanIndex();
    const stored = 0x0123456789abcdefn;
    index.addEntry(entry('HZA-VID-000000000001', 'video', [stored]));
    for (let trial = 0; trial < 64; trial += 1) {
      let query = stored;
      for (let k = 0; k < 15; k += 1) query ^= 1n << BigInt((trial * 7 + k * 4 + Math.floor(k / 16)) % 64);
      assert.ok(hamming64(query, stored) <= 15);
      assert.ok(index.probeNear(query).has(0), `distance ${hamming64(query, stored)}`);
    }
  });

  it('does not return hashes that differ in every band by more than the probe radius', () => {
    const index = new BooleanIndex();
    const stored = 0x0123456789abcdefn;
    index.addEntry(entry('HZA-VID-000000000001', 'video', [stored]));
    assert.equal(index.probeNear(stored ^ 0x000f000f000f000fn).size, 0);
    assert.equal(index.probeNear(stored).size, 1);
  });

  it('adds and removes entries in place, keeping exact and near records apart', () => {
    const index = new BooleanIndex();
    const frame = 0x1111222233334444n;
    const sound = 0x5555n;
    index.addEntry(entry('HZA-VID-000000000001', 'video', [frame, sound], { aux: [0n, 1n] }));
    index.addEntry(entry('HZA-DOC-000000000002', 'document', [sound, 0x7777n]));
    assert.deepEqual([...index.probeNear(frame)], [0]);
    assert.equal(index.probeNear(sound).size, 0, 'audio landmarks are not picture hashes');
    assert.deepEqual(index.probeExact(sound).map((ref) => ref.label), ['HZA-VID-000000000001', 'HZA-DOC-000000000002']);
    assert.equal(index.stats().chunksIndexed, 4);

    assert.equal(index.removeEntry('HZA-VID-000000000001'), true);
    assert.equal(index.removeEntry('HZA-VID-000000000001'), false);
    assert.equal(index.probeNear(frame).size, 0);
    assert.deepEqual(index.probeExact(sound).map((ref) => ref.label), ['HZA-DOC-000000000002']);
    assert.equal(index.stats().chunksIndexed, 2);
  });

  it('compacts once most records are dead and still finds the survivors', () => {
    const index = new BooleanIndex();
    const prints = (label) => Array.from({ length: 1000 }, (_, i) => (BigInt(label) << 40n) ^ (BigInt(i) * 0x9e3779b97f4a7c15n & 0xffffffffffn));
    for (let n = 1; n <= 8; n += 1) index.addEntry(entry(`HZA-VID-00000000000${n}`, 'video', prints(n)));
    for (let n = 1; n <= 7; n += 1) index.removeEntry(`HZA-VID-00000000000${n}`);
    assert.ok(index.chunks.length < 8000, 'dead records were dropped');
    assert.equal(index.stats().chunksIndexed, 1000);
    assert.ok([...index.probeNear(prints(8)[500])].some((id) => index.chunks[id].fp === prints(8)[500]));
  });
});

describe('fingerprint primitives', () => {
  it('splits 64-bit values into four 16-bit bands in order', () => {
    assert.deepEqual(bands16(0x0123456789abcdefn), [0x0123, 0x4567, 0x89ab, 0xcdef]);
    assert.equal(hex64(0xfn), '000000000000000f');
  });

  it('counts bit differences symmetrically', () => {
    assert.equal(hamming64(0n, 0n), 0);
    assert.equal(hamming64(0n, 0xffffffffffffffffn), 64);
    assert.equal(hamming64(0xf0f0f0f0f0f0f0f0n, 0x0f0f0f0f0f0f0f0fn), 64);
    assert.equal(hamming64(0xaaaaaaaaaaaaaaaan, 0xaaaaaaaaaaaaaaaan ^ 0b1011n), 3);
    assert.equal(popcount32(0b101010), 3);
  });

  it('gives identical SimHash for identical word features and a small distance for a light edit', () => {
    const features = (words) => words.map((word, index) => `${word}\u0001${words[index + 1] ?? ''}`);
    const base = 'the archivist catalogued the ledger near the reading room during round seven'.split(' ');
    const edited = [...base];
    edited[3] = 'parcel';
    const a = simhash64(features(base));
    const b = simhash64(features(edited));
    assert.equal(a, simhash64(features(base)));
    assert.ok(hamming64(a, b) <= 16, `one word swap moved SimHash by ${hamming64(a, b)} bits`);
    const unrelated = 'completely different vocabulary about ocean currents and migratory birds'.split(' ');
    assert.notEqual(a, simhash64(features(unrelated)));
  });

  it('returns zero audio fingerprints for silence and stable values for identical sound', () => {
    const silence = new Int16Array(16000);
    assert.equal(audioFingerprint(silence, 8000), 0n);
    const tone = new Int16Array(16000);
    for (let i = 0; i < tone.length; i += 1) {
      const t = i / 8000;
      tone[i] = Math.round(9000 * Math.sin(2 * Math.PI * 440 * t) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.8 * t)));
    }
    const first = audioFingerprint(tone, 8000);
    assert.notEqual(first, 0n);
    assert.equal(first, audioFingerprint(Int16Array.from(tone), 8000));
  });
});
