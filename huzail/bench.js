// Run: node huzail/bench.js
import crypto from 'node:crypto';
import * as js from '../src/fingerprint.js';
import * as jsm from '../src/matcher.js';
import { BooleanIndex } from '../src/search.js';
import * as hz from './kernels.js';

const u64 = () => crypto.randomBytes(8).readBigUInt64BE();

function time(work) {
  work(); // warm up
  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    const start = process.hrtime.bigint();
    work();
    samples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  return samples.sort((a, b) => a - b)[2];
}

function compare(label, original, huzail) {
  const a = time(original);
  const b = time(huzail);
  console.log(`${label.padEnd(46)} JS ${a.toFixed(2).padStart(8)} ms   Huzail ${b.toFixed(2).padStart(7)} ms   ${(a / b).toFixed(1)}x`);
}

const prints = BigUint64Array.from({ length: 100_000 }, u64);
const targets = Array.from({ length: 200 }, (_, i) => (i % 2 ? prints[i] ^ 0b1011n : u64()));
const booleanIndex = new BooleanIndex();
booleanIndex.addEntry({ label: 'x', kind: 'document', chunks: Array.from(prints, (fp, i) => ({ seq: i, offset: i, span: 1, fp, aux: 0n })) });
const index = new hz.FingerprintIndex(prints);
compare('200 index lookups among 100,000 signatures', () => {
  for (const t of targets) {
    const found = [];
    for (const id of booleanIndex.probeChunks64(t)) if (js.hamming64(booleanIndex.chunks[id].fp, t) <= 10) found.push(id);
  }
}, () => { for (const t of targets) index.search(t, 10); });

const chunks = (n) => Array.from({ length: n }, (_, i) => ({ seq: i, offset: i * 2000, span: 2000, fp: u64(), aux: u64() }));
const entry = { kind: 'document', chunks: chunks(2000), label: 'L', effectiveInterval: 2000, meta: {} };
const document = { kind: 'document', chunks: chunks(200), effectiveInterval: 2000, meta: {} };
compare('document match, 200 x 2,000 windows', () => jsm.matchDocument(document, entry), () => hz.nearestDistances(
  BigUint64Array.from(document.chunks, (c) => c.fp), BigUint64Array.from(entry.chunks, (c) => c.fp)));

const frames = Array.from({ length: 600 }, () => new Uint8Array(crypto.randomBytes(1024)));
compare('pHash, 600 video frames', () => frames.forEach((f) => js.phashFromGray32(f)), () => frames.forEach((f) => hz.phashFromGray32(f)));

const clips = Array.from({ length: 100 }, () => Int16Array.from({ length: 16000 }, () => (Math.random() * 20000 - 10000) | 0));
compare('audio signature, 100 two-second intervals', () => clips.forEach((c) => js.audioFingerprint(c)), () => clips.forEach((c) => hz.audioFingerprint(c)));

const features = Array.from({ length: 20000 }, (_, i) => `word${i} word${i + 1} word${i + 2}`);
compare('SimHash, 20,000 features (includes SHA-256)', () => js.simhash64(features), () => hz.simhash64(features));
