// Random programs must give the same answers three ways: exact BigInt arithmetic,
// WebAssembly, and (when a C compiler is found) native code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { instantiate } from '../runtime.js';
import { buildNative, findCompiler } from '../cc.js';

// Seeded, so a failure can be reproduced with SEED=n.
let seed = Number(process.env.SEED ?? 12345);
const rand = (n) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const TYPES = { i32: [32, true], u32: [32, false], i64: [64, true], u64: [64, false] };
const fit = (v, [bits, isSigned]) => (isSigned ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v));
const EDGES = [0n, 1n, 2n, 3n, 31n, 63n, 64n, 0x7fffffffn, 0x80000000n, 0xffffffffn, 0x7fffffffffffffffn, 0x8000000000000000n, -1n];
const value = (t) => fit(rand(3) ? EDGES[rand(EDGES.length)] : BigInt(rand(2 ** 30)) * BigInt(rand(2 ** 30)) * 977n, TYPES[t]);

// Returns [source text, exact value].
function tree(type, vars, depth) {
  const t = TYPES[type];
  if (depth === 0 || rand(4) === 0) {
    const i = rand(vars.length);
    return [`v${i}`, vars[i]];
  }
  const [a, x] = tree(type, vars, depth - 1);
  const [b, y] = tree(type, vars, depth - 1);
  const shift = y & BigInt(t[0] - 1);
  const logical = (v, n) => fit(BigInt.asUintN(t[0], v) >> n, t);
  const ops = [
    () => [`(${a} + ${b})`, x + y],
    () => [`(${a} - ${b})`, x - y],
    () => [`(${a} * ${b})`, x * y],
    () => [`(${a} & ${b})`, x & y],
    () => [`(${a} | ${b})`, x | y],
    () => [`(${a} ^ ${b})`, x ^ y],
    () => [`(${a} << ${b})`, x << shift],
    () => [`(${a} >> ${b})`, t[1] ? x >> shift : logical(x, shift)],
    () => [`(${a} >>> ${b})`, logical(x, shift)],
    // "| 1" keeps the divisor non-zero.
    () => {
      const d = fit(y | 1n, t);
      return t[1] && d === -1n ? [`(${a} + ${b})`, x + y] : [`(${a} / (${b} | 1))`, x / d];
    },
    () => {
      const d = fit(y | 1n, t);
      return [`(${a} % (${b} | 1))`, x % d];
    },
    () => [`popcount(${a})`, BigInt(BigInt.asUintN(t[0], x).toString(2).replaceAll('0', '').length)],
    () => [`min(${a}, ${b})`, x < y ? x : y],
    () => [`max(${a}, ${b})`, x > y ? x : y],
    () => [`~${a}`, ~x],
  ];
  const [text, exact] = ops[rand(ops.length)]();
  return [text, fit(exact, t)];
}

// A literal that is valid for the type: negatives of signed types use hex.
const literal = (v, type) => `0x${BigInt.asUintN(TYPES[type][0], v).toString(16)}`;

const cases = Array.from({ length: 800 }, (_, n) => {
  const type = Object.keys(TYPES)[n % 4];
  const vars = [value(type), value(type), value(type)];
  const [body, expected] = tree(type, vars, 5);
  return { type, vars, body, expected, n };
});
const source = cases.map((c) => `
export fn case_${c.n}(v0: ${c.type}, v1: ${c.type}, v2: ${c.type}) -> ${c.type} { return ${c.body} }
test "case ${c.n}" { assert case_${c.n}(${c.vars.map((v) => literal(v, c.type)).join(', ')}) == ${literal(c.expected, c.type)} }`).join('\n');

test('800 random expressions: WebAssembly matches exact arithmetic', () => {
  const { fns } = instantiate(source);
  for (const c of cases) {
    const args = c.vars.map((v) => (TYPES[c.type][0] === 32 ? Number(v) : v));
    assert.equal(BigInt(fns[`case_${c.n}`](...args)), c.expected, `${c.type} ${c.body} with ${c.vars}`);
  }
});

test('800 random expressions: native code gives the same answers', { skip: !findCompiler() && 'no C compiler' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huzail-fuzz-'));
  try {
    const exe = path.join(dir, 'fuzz.exe');
    buildNative(source, exe);
    assert.match(execFileSync(exe, { encoding: 'utf8', maxBuffer: 1 << 24 }), /800 passed, 0 failed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
