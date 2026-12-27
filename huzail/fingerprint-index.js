import { load } from './runtime.js';
import { Growing } from './growing.js';

const SOURCE = new URL('./lib/index.huzail', import.meta.url);

/** The posting-list index for one fixed set of fingerprints. */
function buildFixed(prints) {
  const n = prints.length;
  // 8 (prints) + 16 (ids) + 4 (hits) bytes per entry, plus the bucket table.
  const module = load(SOURCE, { memoryMB: Math.ceil((n * 28) / 2 ** 20) + 4 });
  const stored = module.alloc(BigUint64Array, n);
  stored.set(prints);
  const start = module.alloc(Int32Array, 262145);
  const ids = module.alloc(Int32Array, n * 4);
  const hits = module.alloc(Int32Array, n);
  module.fns.index_build(stored, start, ids);
  return {
    search(target, maxDistance) {
      const count = module.fns.index_search(target, maxDistance, stored, start, ids, hits);
      return hits.slice(0, count);
    },
  };
}

/**
 * Near-duplicate search over 64-bit fingerprints that stays usable while the
 * library changes: add() and remove() do not rebuild the index each time.
 */
export class FingerprintIndex {
  #growing;

  constructor(fingerprints = []) {
    this.#growing = new Growing(buildFixed, fingerprints);
  }

  get size() {
    return this.#growing.size;
  }

  /** Returns the new position. */
  add(fingerprint) {
    return this.#growing.add(fingerprint);
  }

  remove(position) {
    return this.#growing.remove(position);
  }

  /** Positions within maxDistance bits, 0 to 15. Order is not sorted. */
  search(target, maxDistance = 10) {
    if (!Number.isInteger(maxDistance) || maxDistance < 0 || maxDistance > 15) {
      throw new RangeError('huzail: the index only guarantees distances 0 to 15');
    }
    return this.#growing.search(target, maxDistance);
  }
}
