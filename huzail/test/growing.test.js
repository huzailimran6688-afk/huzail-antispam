import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FingerprintIndex, instantiate } from '../index.js';

let state = 0x243f6a8885a308d3n;
const random = () => {
  state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
  return state ^ (state >> 29n);
};
const flip = (fp, bits) => Array.from({ length: bits }).reduce((v, _, i) => v ^ (1n << BigInt((i * 23 + 5) % 64)), fp);
const distance = (a, b) => (a ^ b).toString(2).split('1').length - 1;

/** Adds and removes at random, checking every so often against a plain scan. */
function churn(index, start, steps, radius) {
  const live = new Map(start.map((fp, i) => [i, fp]));
  let next = start.length;
  for (let step = 0; step < steps; step += 1) {
    if (step % 5 === 4) {
      const victim = [...live.keys()][(step * 7919) % live.size];
      assert.equal(index.remove(victim), true);
      assert.equal(index.remove(victim), false);
      live.delete(victim);
    } else {
      const fp = step % 3 ? random() : flip([...live.values()][step % live.size], step % 6);
      assert.equal(index.add(fp), next);
      live.set(next, fp);
      next += 1;
    }
    if (step % 997 === 0 || step === steps - 1) {
      for (const query of [flip(live.values().next().value, 3), flip(live.get(next - 1) ?? 0n, radius), random()]) {
        const expected = [...live].filter(([, fp]) => distance(fp, query) <= radius).map(([i]) => i);
        assert.deepEqual([...index.search(query, radius)].sort((a, b) => a - b), expected, `step ${step}`);
      }
      assert.equal(index.size, live.size);
    }
  }
}

describe('indexes that change', () => {
  it('FingerprintIndex stays exact through additions, removals and rebuilds', () => {
    const start = Array.from({ length: 2000 }, random);
    // 14,000 steps fill the 4096-entry tail more than twice.
    churn(new FingerprintIndex(start), start, 14000, 10);
  });

  it('starts empty', () => {
    const index = new FingerprintIndex();
    assert.equal(index.search(1n).length, 0);
    assert.equal(index.add(1n), 0);
    assert.deepEqual([...index.search(1n)], [0]);
  });

  it('a similar rule can be added to and removed from', () => {
    const module = instantiate('similar near = hamming(u64) <= 11');
    const start = Array.from({ length: 3000 }, random);
    const built = module.similar.near.build(start);
    churn({ add: built.add, remove: built.remove, search: (q) => built.search(q), get size() { return built.size; } }, start, 6000, 11);
  });
});
