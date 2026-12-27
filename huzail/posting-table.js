import { instantiate, read } from './runtime.js';

const SOURCE = new URL('./lib/postings.huzail', import.meta.url);
const BUCKETS = 262144; // 4 bands x 65536 values
const FIRST_CAPACITY = 4096;

/**
 * A growing posting-list index over 64-bit fingerprints. add() only queues; the
 * next lookup files everything queued in one Huzail call. When the table fills
 * up it is rebuilt at twice the size.
 */
export class PostingTable {
  #masks;
  #prints = [];
  #values = [];
  #module = null;
  #views;
  #capacity = 0;
  #posted = 0;
  #stamp = 0;
  #buckets = 0;

  /** masks: the XOR patterns probe() tries on each band. */
  constructor(masks) {
    this.#masks = Int32Array.from(masks);
  }

  /** Number of buckets holding at least one item. */
  get buckets() {
    this.#flush();
    return this.#buckets;
  }

  /** Files value under the four bands of fp. */
  add(fp, value) {
    this.#prints.push(BigInt.asUintN(64, fp));
    this.#values.push(value);
  }

  /** Adds to out every value whose fingerprint shares a probed band with fp. */
  probe(fp, out) {
    this.#flush();
    if (!this.#module) return out;
    const { head, next, seen, hits, masks } = this.#views;
    if (this.#stamp === 0x7fffffff) {
      seen.fill(0);
      this.#stamp = 0;
    }
    this.#stamp += 1;
    const count = this.#module.fns.probe(BigInt.asUintN(64, fp), masks, head, next, seen, this.#stamp, hits);
    for (let i = 0; i < count; i += 1) out.add(this.#values[hits[i]]);
    return out;
  }

  #flush() {
    const count = this.#prints.length;
    if (count === this.#posted) return;
    if (count > this.#capacity) this.#grow(count);
    const { prints, head, tail, next } = this.#views;
    for (let item = this.#posted; item < count; item += 1) prints[item] = this.#prints[item];
    this.#buckets += this.#module.fns.post_range(prints, this.#posted, count, head, tail, next);
    this.#posted = count;
  }

  /** A fresh, empty table with room for at least count items. */
  #grow(count) {
    let capacity = Math.max(FIRST_CAPACITY, this.#capacity);
    while (capacity < count) capacity *= 2;
    // head and tail; then per item: the print, 4 next slots, 1 seen, 1 hit.
    const bytes = 4 * (2 * BUCKETS + 8 * capacity + this.#masks.length);
    const { source, ...found } = read(SOURCE);
    const module = instantiate(source, { ...found, memoryMB: Math.ceil(bytes / 2 ** 20) + 3 });
    const views = {
      head: module.alloc(Int32Array, BUCKETS),
      tail: module.alloc(Int32Array, BUCKETS),
      prints: module.alloc(BigUint64Array, capacity),
      next: module.alloc(Int32Array, capacity * 4),
      seen: module.alloc(Int32Array, capacity),
      hits: module.alloc(Int32Array, capacity),
      masks: module.alloc(Int32Array, this.#masks.length),
    };
    views.masks.set(this.#masks);
    this.#module = module;
    this.#views = views;
    this.#capacity = capacity;
    this.#posted = 0;
    this.#buckets = 0;
  }
}
