import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { instantiate } from '../runtime.js';
import { buildSimilar } from '../similar.js';

const random = (n) => crypto.randomFillSync(new BigUint64Array(n));
const flip = (v, bits) => {
  let out = v;
  for (let i = 0; i < bits; i += 1) out ^= 1n << BigInt(crypto.randomInt(64));
  return out;
};
const brute = (prints, target, max) => {
  const out = [];
  prints.forEach((p, i) => {
    let d = p ^ target;
    let bits = 0;
    while (d && bits <= max) {
      d &= d - 1n;
      bits += 1;
    }
    if (bits <= max) out.push(i);
  });
  return out;
};

const centres = random(5);
const DATA = {
  uniform: random(5000),
  clustered: BigUint64Array.from({ length: 5000 }, (_, i) => flip(centres[i % 5], crypto.randomInt(14))),
  // The top 40 bits are almost always zero.
  lopsided: BigUint64Array.from(random(5000), (v) => v & 0xffffffn),
};

for (const [kind, prints] of Object.entries(DATA)) {
  test(`every layout is exact on ${kind} data`, () => {
    const targets = [prints[0], flip(prints[17], 3), flip(prints[99], 11), random(1)[0]];
    for (const max of [0, 3, 11]) {
      const expected = targets.map((t) => brute(prints, t, max));
      const plans = [undefined, { bands: 0, layout: 'scan', order: 'natural' }];
      for (const bands of [3, 4, 8]) {
        // Radius is capped so probe lists stay a sensible size.
        if (bands > max + 1) continue;
        for (const layout of ['inline', 'compact']) for (const order of ['natural', 'balanced']) plans.push({ bands, layout, order });
      }
      for (const plan of plans) {
        const index = buildSimilar(prints, max, { plan });
        targets.forEach((t, i) => {
          assert.deepEqual(Array.from(index.search(t)).sort((x, y) => x - y), expected[i], `max ${max}, ${JSON.stringify(index.plan)}`);
        });
      }
    }
  });
}

test('the planner adapts to size, data and memory budget', () => {
  assert.equal(buildSimilar(random(100), 11).plan.layout, 'scan');
  const prints = random(300_000);
  assert.notEqual(buildSimilar(prints, 6).plan.layout, 'scan');
  assert.equal(buildSimilar(prints, 6, { memoryMB: 1 }).plan.layout, 'scan');
});

test('a similar rule in Huzail source builds an index', () => {
  const module = instantiate('similar near = hamming(u64) <= 2\nexport fn f(similar: i32) -> i32 { return similar }');
  assert.deepEqual(Array.from(module.similar.near.build([0n, 3n, 255n]).search(1n)), [0, 1]);
  assert.equal(module.fns.f(4), 4);
  assert.throws(() => instantiate('similar x = hamming(u64) <= 40'), /0 to 20/);
  assert.throws(() => instantiate('similar x = cosine(u64) <= 4'), /only rule/);
});
