import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as js from '../../src/fingerprint.js';
import * as hz from '../kernels.js';
import { compile } from '../compiler.js';
import { instantiate, load } from '../runtime.js';

const u64 = () => crypto.randomBytes(8).readBigUInt64BE();
const run = (source, options) => instantiate(source, { filename: 't.huzail', ...options }).fns;
const pick = (n) => Math.floor(Math.random() * n);
const flip = (fp, bits) => {
  let out = fp;
  for (let i = 0; i < bits; i += 1) out ^= 1n << BigInt(pick(64));
  return out;
};

// ---------- Same answers as the existing engine ----------

test('hamming and SimHash match the JavaScript engine', () => {
  for (let i = 0; i < 2000; i += 1) {
    const a = u64();
    const b = u64();
    assert.equal(hz.hamming64(a, b), js.hamming64(a, b));
  }
  for (const n of [0, 1, 2, 80, 500]) {
    const features = Array.from({ length: n }, () => crypto.randomBytes(6).toString('hex'));
    assert.equal(hz.simhash64(features), js.simhash64(features));
  }
});

test('pHash, dHash and variance match the JavaScript engine', () => {
  for (let i = 0; i < 300; i += 1) {
    const gray = i === 0 ? new Uint8Array(1024) : i === 1 ? new Uint8Array(1024).fill(255)
      : i % 3 === 0 ? crypto.randomBytes(1024).map((v) => (v > 127 ? 200 : 10)) : new Uint8Array(crypto.randomBytes(1024));
    assert.equal(hz.phashFromGray32(gray), js.phashFromGray32(gray));
    assert.equal(hz.dhashFromGray9x8(gray, 72), js.dhashFromGray9x8(gray, 72));
    assert.equal(hz.grayVariance(gray), js.grayVariance(gray));
  }
});

test('audio signature matches the JavaScript engine', () => {
  for (const length of [0, 255, 256, 700, 3000, 3072, 16000, 16001, 48000]) {
    for (const amplitude of [3, 400, 32767]) {
      const pcm = Int16Array.from({ length }, () => Math.round((Math.random() * 2 - 1) * amplitude));
      assert.equal(hz.audioFingerprint(pcm), js.audioFingerprint(pcm), `length ${length}, amplitude ${amplitude}`);
    }
  }
});

test('nearestDistances matches a plain JavaScript scan', () => {
  const library = BigUint64Array.from({ length: 500 }, u64);
  const query = BigUint64Array.from([library[7], flip(library[9], 3), u64()]);
  const expected = Array.from(query, (q) => Math.min(...Array.from(library, (l) => js.hamming64(q, l))));
  assert.deepEqual(Array.from(hz.nearestDistances(query, library)), expected);
});

test('the index finds exactly what a full scan finds', () => {
  const base = u64();
  const prints = BigUint64Array.from({ length: 4000 }, (_, i) => (i < 600 ? flip(base, pick(20)) : u64()));
  prints[0] = base;
  prints[1] = base; // duplicates must both be returned
  const index = new hz.FingerprintIndex(prints);
  for (const limit of [0, 3, 4, 7, 10, 11, 15]) {
    for (const target of [base, flip(base, 5), u64()]) {
      const expected = [];
      prints.forEach((p, i) => { if (js.hamming64(p, target) <= limit) expected.push(i); });
      assert.deepEqual(Array.from(index.search(target, limit)).sort((a, b) => a - b), expected, `limit ${limit}`);
    }
  }
  assert.throws(() => index.search(base, 16), /distances 0 to 15/);
  assert.equal(new hz.FingerprintIndex(new BigUint64Array(0)).search(base).length, 0);
});

// ---------- Safety ----------

test('compiled code has no imports, even with print', () => {
  const { wasm } = compile('export fn f() { print("hi") }');
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(wasm)), []);
});

test('out-of-bounds access, stack overflow and divide by zero stop safely', () => {
  const f = run(`
export fn read(a: i32[], i: i32) -> i32 {
  return a[i]
}
export fn part(a: i32[], x: i32, y: i32) -> i32 { return count(a[x..y]) }
fn count(a: i32[]) -> i32 { return len(a) }
export fn deep(n: i32) -> i32 {
  var pad: i64[1000]
  return deep(n + 1) + i32(pad[0])
}
export fn div(a: i32, b: i32) -> i32 { return a / b }
`);
  const a = Int32Array.from([10, 20, 30]);
  assert.throws(() => f.read(a, 3), /index out of bounds at t\.huzail:3/);
  assert.throws(() => f.read(a, -1), /index out of bounds/);
  assert.throws(() => f.part(a, 2, 1), /sub-array out of bounds/);
  assert.throws(() => f.part(a, 0, 4), /sub-array out of bounds/);
  assert.throws(() => f.deep(0), /out of stack space/);
  assert.throws(() => f.div(1, 0), /huzail:/);
  assert.equal(f.read(a, 2), 30);
});

test('the compiler rejects unsafe or mistyped programs', () => {
  const bad = [
    ['fn f(a: i32[]) { a[0] = 1 }', /read-only/],
    ['fn g(a: mut i32[]) {} fn f(a: i32[]) { g(a) }', /read-only/],
    ['fn f(a: i32[]) -> i32[] { return a }', /cannot return arrays/],
    ['fn f(a: i32, b: u32) -> i32 { return a + b }', /matching types/],
    ['fn f() { let x = 1\n x = 2 }', /declare it with var/],
    ['fn f(a: i32) -> i32 { if a > 0 { return 1 } }', /every path/],
    ['fn f() -> i32 { return 3000000000 }', /does not fit/],
    ['fn f() -> u32 { return -1 }', /cannot be negative/],
    ['fn f() { var a: u8[2] = [1, 2, 3] }', /too many values/],
    ['fn f() { let x = "no" }', /only allowed in print/],
    ['use "other.huzail"', /needs load/],
    ['fn f() { y = 1 }', /not defined/],
    ['fn f() { break }', /outside a loop/],
  ];
  for (const [source, message] of bad) assert.throws(() => compile(source), message, source);
});

test('the host refuses wrong argument types', () => {
  assert.throws(() => hz.huzail.fns.dhash(new Int32Array(72)), /Uint8Array/);
  assert.throws(() => hz.huzail.fns.hamming(1, 2), /must be u64/);
  assert.throws(() => hz.huzail.fns.hamming(-1n, 0n), /must be u64/);
});

// ---------- Language ----------

test('unsigned types, loops and builtins', () => {
  const f = run(`
export fn top() -> u64 { return 0xffffffffffffffff }
export fn half(x: u32) -> u32 { return x / 2 }
export fn above(x: u64) -> bool { return x > 1 }
export fn widen(x: i32) -> u64 { return u64(x) }
export fn ratio(x: u32) -> f64 { return f64(x) }
export fn odd_sum(n: i32) -> i32 {
  var total = 0
  for i in 0..n {
    if i % 2 == 0 { continue }
    if i > 7 { break }
    total += i
  }
  return total
}
export fn mix(x: i32) -> i32 { return max(abs(x), 5) - min(x, 0) }
export fn safe(a: i32[]) -> bool { return len(a) > 0 && a[0] == 1 }
`);
  assert.equal(f.top(), 2n ** 64n - 1n);
  assert.equal(f.half(4294967295), 2147483647);
  assert.equal(f.above(2n ** 63n), true);
  assert.equal(f.widen(-1), 2n ** 64n - 1n);
  assert.equal(f.ratio(4294967295), 4294967295);
  assert.equal(f.odd_sum(100), 16);
  assert.equal(f.mix(-9), 18);
  assert.equal(f.safe(new Int32Array(0)), false);
});

test('print, test blocks and assert', () => {
  const lines = [];
  const module = instantiate(`
export fn show(x: u64) { print("x =", x, true, 1.5, -3) }
test "passes" { assert 1 + 1 == 2 }
test "fails" {
  let got = 3
  assert got == 4, "wrong total"
}
`, { filename: 't.huzail', print: (line) => lines.push(line) });
  module.fns.show(18446744073709551615n);
  assert.deepEqual(lines, ['x = 18446744073709551615 true 1.5 -3']);
  module.tests[0].run();
  assert.throws(() => module.tests[1].run(), /assert failed: wrong total at t\.huzail:6/);
  assert.match(lines.at(-1), /left: 3\s+right: 4/);
});

test('the test blocks inside the Huzail Antispam libraries pass', () => {
  const module = load(new URL('../antispam.huzail', import.meta.url));
  assert.ok(module.tests.length >= 3);
  for (const t of module.tests) t.run();
});

test('the examples in LANGUAGE.md compile and pass', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../LANGUAGE.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...text.matchAll(/```huzail\n([\s\S]*?)```/g)];
  assert.ok(blocks.length > 0);
  for (const [, source] of blocks) for (const t of instantiate(source).tests) t.run();
});

test('a long-running process does not grow: 100,000 calls, errors included', () => {
  const f = run('export fn at(a: i32[], i: i32) -> i32 { var pad: i32[1000]\n return a[i] + pad[0] }');
  const a = new Int32Array(1000);
  for (let i = 0; i < 100_000; i += 1) {
    if (i % 100 === 0) assert.throws(() => f.at(a, -1), /out of bounds/);
    else assert.equal(f.at(a, i % 1000), 0);
  }
});
