import { PROBE_MASKS_R3 } from './fingerprint.js';
import { PostingTable } from '../huzail/posting-table.js';

const LANDMARK = 1n;
const SLOT = 2 ** 32; // a posting is one number: entry slot * SLOT + offset

const isExact = (kind, byteMode, aux) => byteMode || kind === 'document' || kind === 'audio' || (kind === 'video' && aux === LANDMARK);
const keyOf = (fp) => (fp < 0x100000000n ? Number(fp) : fp);

/**
 * Index over every record in the library, updated in place.
 *
 * Picture hashes go into a Boolean index of four 16-bit bands (in Huzail). Each
 * band is probed within Hamming radius 3, so any stored hash within 15 bits of a
 * query is returned as a candidate.
 *
 * Phrase hashes, audio landmarks and byte windows match exactly. There are many
 * of them, so each is kept as a single number in a plain map.
 *
 * Removing an entry only marks it dead. Each structure is compacted once most of
 * it is dead.
 */
export class BooleanIndex {
  constructor() {
    this.clear();
  }

  clear() {
    this.slots = []; // entry slot -> { label, kind, near, exact, records }; null once removed
    this.slotOf = new Map();
    this.exact = new Map(); // fingerprint -> posting, or array of postings
    this.chunks = []; // picture records by id; null once removed
    this.near = new PostingTable(PROBE_MASKS_R3);
    this.live = 0;
    this.exactLive = 0;
    this.exactDead = 0;
    this.nearLive = 0;
  }

  rebuild(entries) {
    this.clear();
    for (const entry of entries) this.addEntry(entry);
  }

  addEntry(entry) {
    const byteMode = entry.meta?.extractor === 'byte-interval';
    const slot = this.slots.length;
    const owner = { label: entry.label, kind: entry.kind, near: [], exact: 0, records: entry.chunks.length };
    this.slots.push(owner);
    this.slotOf.set(entry.label, slot);
    for (const chunk of entry.chunks) {
      if (isExact(entry.kind, byteMode, chunk.aux)) {
        const key = keyOf(chunk.fp);
        const posting = slot * SLOT + chunk.offset;
        const held = this.exact.get(key);
        if (held === undefined) this.exact.set(key, posting);
        else if (typeof held === 'number') this.exact.set(key, [held, posting]);
        else held.push(posting);
        owner.exact += 1;
      } else if (chunk.fp !== 0n) {
        const id = this.chunks.push({
          label: entry.label, kind: entry.kind, seq: chunk.seq, offset: chunk.offset, fp: chunk.fp, aux: chunk.aux,
        }) - 1;
        owner.near.push(id);
        this.near.add(chunk.fp, id);
      }
    }
    this.live += owner.records;
    this.exactLive += owner.exact;
    this.nearLive += owner.near.length;
  }

  removeEntry(label) {
    const slot = this.slotOf.get(label);
    if (slot === undefined) return false;
    const owner = this.slots[slot];
    this.slotOf.delete(label);
    this.slots[slot] = null;
    for (const id of owner.near) this.chunks[id] = null;
    this.live -= owner.records;
    this.exactLive -= owner.exact;
    this.exactDead += owner.exact;
    this.nearLive -= owner.near.length;
    if (this.exactDead > 4096 && this.exactDead > this.exactLive) this.#compactExact();
    if (this.chunks.length > 4096 && this.nearLive < this.chunks.length / 2) this.#compactNear();
    return true;
  }

  #compactExact() {
    for (const [key, held] of this.exact) {
      const left = [held].flat().filter((posting) => this.slots[Math.floor(posting / SLOT)]);
      if (left.length === 0) this.exact.delete(key);
      else this.exact.set(key, left.length === 1 ? left[0] : left);
    }
    this.exactDead = 0;
  }

  #compactNear() {
    const alive = this.chunks.filter(Boolean);
    this.chunks = alive;
    this.near = new PostingTable(PROBE_MASKS_R3);
    for (const owner of this.slots) if (owner) owner.near = [];
    alive.forEach((ref, id) => {
      this.slots[this.slotOf.get(ref.label)].near.push(id);
      this.near.add(ref.fp, id);
    });
  }

  /** Ids in `chunks` of picture records whose hash may be within 15 bits of fp. */
  probeNear(fp) {
    const out = this.near.probe(fp, new Set());
    for (const id of out) if (!this.chunks[id]) out.delete(id);
    return out;
  }

  /** Records with exactly this fingerprint, as { label, kind, offset, aux }. */
  probeExact(fp) {
    const held = this.exact.get(keyOf(fp));
    if (held === undefined) return [];
    const out = [];
    for (const posting of typeof held === 'number' ? [held] : held) {
      const owner = this.slots[Math.floor(posting / SLOT)];
      if (!owner) continue;
      out.push({ label: owner.label, kind: owner.kind, offset: posting % SLOT, aux: owner.kind === 'video' || owner.kind === 'audio' ? LANDMARK : 0n });
    }
    return out;
  }

  stats() {
    return { chunksIndexed: this.live, postings: this.near.buckets + this.exact.size };
  }
}
