// Before and after on the same data: node huzail/examples/dropin/compare.js
import crypto from 'node:crypto';
import { countDuplicates as before } from './before.js';
import { load } from '../../index.js';

const after = load(new URL('./dupes.huzail', import.meta.url)).fns.countDuplicates;
const typed = crypto.randomFillSync(new BigUint64Array(100_000));
const plain = Array.from(typed);
const target = plain[123] ^ 0b101n;

for (const [label, fn, library] of [
  ['before (JavaScript)', before, plain],
  ['after, same plain array', after, plain],
  ['after, BigUint64Array', after, typed],
]) {
  fn(target, library, 3); // warm up
  const start = performance.now();
  const found = fn(target, library, 3);
  console.log(`${label.padEnd(26)} found ${found}  in ${(performance.now() - start).toFixed(2)} ms`);
}
