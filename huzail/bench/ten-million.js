// Search 10 million 64-bit fingerprints for near-duplicates.
//   node huzail/bench/ten-million.js
// Add a C comparison by naming a compiler:
//   CC="zig cc" node huzail/bench/ten-million.js     (or CC=gcc, CC=clang)
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load, FingerprintIndex } from '../index.js';

const N = Number(process.env.N ?? 10_000_000);
const prints = new BigUint64Array(N);
crypto.randomFillSync(prints);

// 200 queries: half are copies with 3 changed bits, half are unrelated.
const targets = new BigUint64Array(200);
crypto.randomFillSync(targets);
for (let i = 0; i < 200; i += 2) targets[i] = prints[crypto.randomInt(N)] ^ 0b1000_0000_0100_0000_0001n;

const clock = (work) => {
  const start = performance.now();
  const value = work();
  return [performance.now() - start, value];
};
const perQuery = (count, work) => {
  for (let i = 0; i < count; i += 1) work(targets[i]); // warm up
  const [ms, total] = clock(() => {
    let sum = 0;
    for (let i = 0; i < count; i += 1) sum += work(targets[i]);
    return sum;
  });
  return [ms / count, total];
};

const [build, index] = clock(() => new FingerprintIndex(prints));
const [index3, found3] = perQuery(200, (t) => index.search(t, 3).length);
const [index10, found10] = perQuery(200, (t) => index.search(t, 10).length);

const module = load(new URL('../examples/dropin/dupes.huzail', import.meta.url), { memoryMB: Math.ceil((N * 8) / 2 ** 20) + 4 });
const inside = module.alloc(BigUint64Array, N);
inside.set(prints);
const [scan, scanned] = perQuery(10, (t) => module.fns.countDuplicates(t, inside, 10));

// Careful hand-written JavaScript: two 32-bit halves, no BigInt.
const words = new Uint32Array(prints.buffer);
const pop = (v) => {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};
const [tuned, tunedCount] = perQuery(10, (t) => {
  const lo = Number(t & 0xffffffffn);
  const hi = Number(t >> 32n);
  let count = 0;
  for (let i = 0; i < N * 2; i += 2) if (pop(words[i] ^ lo) + pop(words[i + 1] ^ hi) <= 10) count += 1;
  return count;
});

// The straightforward BigInt loop, timed once because it is slow.
const { countDuplicates } = await import('../examples/dropin/before.js');
const [naive, naiveCount] = clock(() => countDuplicates(targets[0], prints, 10));

if (scanned !== tunedCount) throw new Error('Huzail and JavaScript scans disagree');
if (naiveCount !== module.fns.countDuplicates(targets[0], inside, 10)) throw new Error('BigInt scan disagrees');

let c = null;
if (process.env.CC) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huzail-bench-'));
  const exe = path.join(dir, 'ten-million.exe');
  const [compiler, ...flags] = process.env.CC.match(/"[^"]+"|\S+/g).map((x) => x.replaceAll('"', ''));
  const native = flags.includes('cc') ? '-mcpu=native' : '-march=native';
  execFileSync(compiler, [...flags, '-O3', native, fileURLToPath(new URL('./ten-million.c', import.meta.url)), '-o', exe]);
  fs.writeFileSync(path.join(dir, 'prints.bin'), prints);
  fs.writeFileSync(path.join(dir, 'targets.bin'), targets);
  c = JSON.parse(execFileSync(exe, [path.join(dir, 'prints.bin'), path.join(dir, 'targets.bin')]));
  fs.rmSync(dir, { recursive: true, force: true });
  if (c.found3 !== found3 || c.found10 !== found10 || c.scanned !== scanned) throw new Error('C and Huzail disagree');
}

const ms = (x) => (x == null ? '-' : x < 1 ? x.toFixed(3) : x.toFixed(x < 100 ? 1 : 0));
console.log(`${N.toLocaleString('en-US')} fingerprints, one thread, ${os.cpus()[0].model}, Node ${process.versions.node}\n`);
const row = (label, ...cells) => console.log(label.padEnd(40) + cells.map((x) => String(x).padStart(12)).join(''));
row('milliseconds per query', 'Huzail', 'C -O3', 'JS tuned', 'JS BigInt');
row('index search, within 3 bits', ms(index3), ms(c?.index3), '-', '-');
row('index search, within 10 bits', ms(index10), ms(c?.index10), '-', '-');
row('full scan, within 10 bits', ms(scan), ms(c?.scan), ms(tuned), ms(naive));
row('index build (once)', ms(build), ms(c?.build), '-', '-');
console.log(`\nmatches found: ${found3} within 3 bits, ${found10} within 10 bits, over 200 queries`);
