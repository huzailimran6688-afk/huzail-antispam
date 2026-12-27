import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bands16, tokenKey, PROBE_MASKS_R3 } from '../../src/fingerprint.js';
import { PostingTable } from '../posting-table.js';

// The plain JavaScript posting lists the engine used before, kept as the oracle.
class Reference {
  map = new Map();

  add(fp, value) {
    bands16(fp).forEach((band, i) => {
      const key = tokenKey('f', i, band);
      if (!this.map.has(key)) this.map.set(key, []);
      this.map.get(key).push(value);
    });
  }

  probe(fp) {
    const out = new Set();
    bands16(fp).forEach((base, i) => {
      for (const mask of PROBE_MASKS_R3) {
        for (const value of this.map.get(tokenKey('f', i, base ^ mask)) ?? []) out.add(value);
      }
    });
    return out;
  }
}

let state = 0x9e3779b97f4a7c15n;
const random = () => {
  state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
  return state;
};
// Few distinct band values, so buckets collide and ordering matters.
const clustered = () => random() & 0x000f000f000f000fn;

describe('PostingTable', () => {
  it('returns the same values in the same order as the JavaScript index, across growth', () => {
    const table = new PostingTable(PROBE_MASKS_R3);
    const reference = new Reference();
    const added = [];
    // 4096 is the first capacity, so 9000 items force two rebuilds.
    for (let i = 0; i < 9000; i += 1) {
      const fp = i % 2 ? random() : clustered();
      added.push(fp);
      table.add(fp, i * 3);
      reference.add(fp, i * 3);
      if (i % 1500 === 0 || i === 4095 || i === 4096) {
        for (const query of [fp, added[i >> 1], fp ^ 0b101n, random(), clustered()]) {
          assert.deepEqual([...table.probe(query, new Set())], [...reference.probe(query)], `after ${i + 1} items`);
        }
      }
    }
    assert.equal(table.buckets, reference.map.size);
  });

  it('is empty until something is added', () => {
    const table = new PostingTable(PROBE_MASKS_R3);
    assert.equal(table.probe(123n, new Set()).size, 0);
    assert.equal(table.buckets, 0);
  });
});
