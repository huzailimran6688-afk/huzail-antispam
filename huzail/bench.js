// Run: node huzail/bench.js
import crypto from 'node:crypto';
import * as js from '../src/fingerprint.js';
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
const index = new hz.FingerprintIndex(prints);
compare('200 searches among 100,000 (JS scan vs index)', () => {
  for (const t of targets) {
    let found = 0;
    for (let i = 0; i < prints.length; i += 1) if (js.hamming64(prints[i], t) <= 10) found += 1;
  }
}, () => { for (const t of targets) index.search(t, 10); });

const frames = Array.from({ length: 600 }, () => new Uint8Array(crypto.randomBytes(1024)));
compare('pHash, 600 video frames', () => frames.forEach((f) => js.phashFromGray32(f)), () => frames.forEach((f) => hz.phashFromGray32(f)));

const clips = Array.from({ length: 100 }, () => Int16Array.from({ length: 16000 }, () => (Math.random() * 20000 - 10000) | 0));
compare('audio signature, 100 two-second intervals', () => clips.forEach((c) => js.audioFingerprint(c)), () => clips.forEach((c) => hz.audioFingerprint(c)));

const features = Array.from({ length: 20000 }, (_, i) => `word${i} word${i + 1} word${i + 2}`);
compare('SimHash, 20,000 features (includes SHA-256)', () => js.simhash64(features), () => hz.simhash64(features));
