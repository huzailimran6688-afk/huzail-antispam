# Huzail

Write the slow loop in Huzail, import it like any other module, leave the rest of
your backend alone. Compiles to WebAssembly. No dependencies, no build step.

## Before and after

**Before** (`before.js`):

```js
export function countDuplicates(target, library, limit) {
  let count = 0;
  for (const fingerprint of library) {
    let difference = target ^ fingerprint;
    let bits = 0;
    while (difference) {
      difference &= difference - 1n;
      bits += 1;
    }
    if (bits <= limit) count += 1;
  }
  return count;
}
```

**After** (`dupes.huzail`):

```
export fn countDuplicates(target: u64, library: u64[], limit: i32) -> i32 {
  var count = 0
  for i in 0..len(library) {
    if i32(popcount(target ^ library[i])) <= limit { count += 1 }
  }
  return count
}
```

**What changes in your backend: one line.**

```diff
- import { countDuplicates } from './before.js';
+ import { countDuplicates } from './dupes.huzail';
```

| 100,000 fingerprints | time |
|---|---|
| before | 120 to 150 ms |
| after, same plain array of BigInt | 6 to 8 ms |
| after, `BigUint64Array` | 0.15 ms |

## Install

Node 22.15 or newer.

```
npm install /path/to/huzail
node --import huzail/register server.js
```

Or without the `--import` flag:

```js
import { load } from 'huzail';
const { countDuplicates } = load(new URL('./dupes.huzail', import.meta.url)).fns;
```

## Search 10 million fingerprints

```js
import { FingerprintIndex } from 'huzail';

const index = new FingerprintIndex(fingerprints); // BigUint64Array
const positions = index.search(target, 10);       // every entry within 10 bits

const position = index.add(newFingerprint);       // searchable at once
index.remove(position);                           // gone at once
```

New entries sit in a short list that is scanned directly. When it fills (4,096
entries, or an eighth of the library), one `add` rebuilds the main index and takes
as long as building it. Positions are never reused.

## Command line

```
npx huzail check file.huzail               find errors
npx huzail test  file.huzail               run test blocks
npx huzail run   file.huzail fn 1 [2,3]    call a function
npx huzail build file.huzail out.wasm      write the WebAssembly
npx huzail build file.huzail out.dll       native library (also .so, .dylib, .c)
```

Native libraries need a C compiler (zig, gcc or clang; or set `CC`). Functions are
named `hz_<name>` and can be called from C, C++, Rust, Go or Python.

## Good to know

- WebAssembly output runs on Node. Other languages use the native library.
- Arguments are numbers, booleans and arrays of numbers. No objects or strings.
- A plain array is checked and copied on every call. Use typed arrays for large data.
- A function cannot return an array: pass one marked `mut`.
- Each module has 64 MiB. For more: `load(url, { memoryMB: 256 })`.

Language lesson: [TUTORIAL.md](TUTORIAL.md).

## Say what "similar" means, let Huzail choose how

```
similar near = hamming(u64) <= 11
```

```js
import { near } from './rules.huzail';        // with --import huzail/register

const index = near.build(fingerprints, { memoryMB: 512 });
index.search(target);   // positions of every match
index.add(fingerprint); // same add() and remove() as FingerprintIndex
index.plan;             // { bands: 3, layout: 'inline', order: 'balanced', ... }
```

The planner samples your data and picks the number of index bands, which bits go
in each band, and whether to store fingerprints next to their ids (faster) or not
(smaller). Under 2,000 entries it just scans. Every layout returns exact results.

10 million fingerprints, within 11 bits, i7-8650U with about 2 GB of RAM free,
one thread, median per query:

| data | fixed 4-band index | `similar` |
|---|---|---|
| random | 15.8 ms | 4.6 ms |
| skewed (biased bits) | 38.0 ms | 5.0 ms |

Costs: about 460 MB and 35 to 50 seconds to build at this size on that machine.
A rebuild after many additions costs that build
time again. No SIMD, prefetch or GPU. The cost model was
tuned on one laptop and can pick a slower layout (`huzail/bench/similar.js` checks).
