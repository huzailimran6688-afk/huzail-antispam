// Does the planner pick well? node --max-old-space-size=4096 huzail/bench/similar.js
// Compares its choice with the fixed index and with every other layout.
import crypto from 'node:crypto';
import { FingerprintIndex } from '../index.js';
import { buildSimilar, planSimilar } from '../similar.js';

const N = Number(process.env.N ?? 10_000_000);
const K = Number(process.env.K ?? 11);
const random = (n) => crypto.randomFillSync(new BigUint64Array(n));
const flip = (v, bits) => {
  let out = v;
  for (let i = 0; i < bits; i += 1) out ^= 1n << BigInt(crypto.randomInt(64));
  return out;
};

const data = {
  random: () => random(N),
  // Half of every fingerprint's bits are biased towards zero, as in real hashes of similar content.
  skewed: () => {
    const out = random(N);
    const mask = random(N);
    for (let i = 0; i < N; i += 1) out[i] &= mask[i] | 0xffffffff00000000n;
    return out;
  },
};

for (const [kind, make] of Object.entries(data)) {
  const prints = make();
  const targets = Array.from({ length: 100 }, (_, i) => (i % 2 ? random(1)[0] : flip(prints[crypto.randomInt(N)], 3)));
  const time = (search) => {
    for (const t of targets) search(t);
    const start = performance.now();
    let found = 0;
    for (const t of targets) found += search(t).length;
    return [(performance.now() - start) / targets.length, found];
  };
  const chosen = planSimilar(prints, K, { memoryMB: 1024 });
  const plans = [['planner', chosen]];
  for (const bands of [3, 4, 5]) {
    for (const layout of ['inline', 'compact']) {
      if (bands === chosen.bands && layout === chosen.layout) continue;
      plans.push([`forced`, { bands, layout, order: chosen.order }]);
    }
  }
  console.log(`\n${kind} data, ${N.toLocaleString('en-US')} fingerprints, within ${K} bits`);
  let expected;
  if (K <= 15) {
    const fixed = new FingerprintIndex(prints);
    const [ms, found] = time((t) => fixed.search(t, K));
    expected = found;
    console.log(`  fixed index                 ${ms.toFixed(3).padStart(8)} ms`);
  }
  for (const [label, plan] of plans) {
    const start = performance.now();
    const index = buildSimilar(prints, K, { plan });
    const build = (performance.now() - start) / 1000;
    const [ms, found] = time((t) => index.search(t));
    expected ??= found;
    if (found !== expected) throw new Error(`wrong answer: ${found} != ${expected}`);
    const size = (N * (12 + plan.bands * (plan.layout === 'inline' ? 12 : 4))) / 2 ** 20;
    console.log(`  ${label.padEnd(8)}${plan.bands} bands ${plan.layout.padEnd(8)} ${ms.toFixed(3).padStart(8)} ms   about ${size.toFixed(0)} MB   build ${build.toFixed(1)} s`);
  }
}
