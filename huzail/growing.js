import { load } from './runtime.js';

const SOURCE = new URL('./lib/within.huzail', import.meta.url);
const SMALLEST_TAIL = 4096;

/**
 * Makes a build-once index accept add() and remove().
 *
 * New fingerprints go into a short tail that search() scans directly. When the
 * tail is full, the main index is rebuilt over everything still present. The
 * tail grows with the library, so the rebuild cost per addition stays constant,
 * but the add() that triggers a rebuild pays for all of it at once.
 *
 * A position is the order in which a fingerprint was added. It never changes,
 * and a removed position is never reused.
 */
export class Growing {
  #build;
  #max;
  #all = [];
  #removed = new Set();
  #main;
  #mainIds;
  #tail;
  #tailStart = 0;
  #tailCount = 0;
  #hits;
  #module;

  /** build(prints: BigUint64Array) returns { search(target, maxDistance) }. */
  constructor(build, fingerprints = []) {
    this.#build = build;
    for (const fp of fingerprints) this.#all.push(BigInt.asUintN(64, fp));
    this.#merge();
  }

  /** How many fingerprints are present. */
  get size() {
    return this.#all.length - this.#removed.size;
  }

  /** Returns the position of the new fingerprint. */
  add(fp) {
    if (this.#tailCount === this.#tail.length) this.#merge();
    const position = this.#all.length;
    this.#all.push(BigInt.asUintN(64, fp));
    this.#tail[this.#tailCount] = this.#all[position];
    this.#tailCount += 1;
    return position;
  }

  /** True if the position was present. */
  remove(position) {
    if (!Number.isInteger(position) || position < 0 || position >= this.#all.length || this.#removed.has(position)) return false;
    this.#removed.add(position);
    return true;
  }

  search(target, maxDistance) {
    const found = [];
    if (this.#main) {
      for (const slot of this.#main.search(target, maxDistance)) {
        const position = this.#mainIds[slot];
        if (!this.#removed.has(position)) found.push(position);
      }
    }
    if (this.#tailCount) {
      const count = this.#module.fns.within(BigInt.asUintN(64, target), maxDistance, this.#tail.subarray(0, this.#tailCount), this.#hits);
      for (let i = 0; i < count; i += 1) {
        const position = this.#tailStart + this.#hits[i];
        if (!this.#removed.has(position)) found.push(position);
      }
    }
    return Int32Array.from(found);
  }

  #merge() {
    const ids = [];
    for (let i = 0; i < this.#all.length; i += 1) if (!this.#removed.has(i)) ids.push(i);
    this.#mainIds = Int32Array.from(ids);
    this.#main = ids.length ? this.#build(BigUint64Array.from(ids, (i) => this.#all[i])) : null;
    const room = Math.max(SMALLEST_TAIL, this.#all.length >> 3);
    this.#module = load(SOURCE, { memoryMB: Math.ceil((room * 12) / 2 ** 20) + 3 });
    this.#tail = this.#module.alloc(BigUint64Array, room);
    this.#hits = this.#module.alloc(Int32Array, room);
    this.#tailStart = this.#all.length;
    this.#tailCount = 0;
  }
}
