// The planner for `similar NAME = hamming(u64) <= K`. It looks at a sample of the
// real data, estimates the cost of each layout and builds the cheapest one.
// Every layout is exact: bands get search radii with sum(radius + 1) = K + 1, so
// two fingerprints within K bits must be close enough in at least one band.
import { load } from './runtime.js';

const SOURCE = new URL('./lib/similar.huzail', import.meta.url);

// Rough costs in nanoseconds, measured on an i7-8650U. Only their ratios matter.
const COST = { scan: 1.1, probe: 8, inline: 2, compact: 9 };

const choose = (n, k) => {
  let out = 1;
  for (let i = 0; i < k; i += 1) out = (out * (n - i)) / (i + 1);
  return out;
};
const neighbours = (width, radius) => {
  let sum = 0;
  for (let j = 0; j <= radius; j += 1) sum += choose(width, j);
  return sum;
};

/** XOR masks over `width` bits with at most `radius` bits set. */
function flipMasks(width, radius) {
  const out = [];
  const grow = (mask, from, left) => {
    out.push(mask);
    if (left) for (let bit = from; bit < width; bit += 1) grow(mask | (1 << bit), bit + 1, left - 1);
  };
  grow(0, 0, radius);
  return Int32Array.from(out);
}

function shape(bands, maxDistance) {
  const radius = Math.floor((maxDistance + 1) / bands) - 1;
  const extra = (maxDistance + 1) % bands;
  let shift = 0;
  return Array.from({ length: bands }, (_, i) => {
    const width = Math.floor(64 / bands) + (i < 64 % bands ? 1 : 0);
    const band = { shift, width, radius: radius + (i < extra ? 1 : 0) };
    shift += width;
    return band;
  });
}

// Deals the most informative bits out to the bands in turn, so that no band is
// stuck with the bits that are nearly always the same.
function balancedTable(sample, layout) {
  const ones = new Array(64).fill(0);
  for (const value of sample) for (let bit = 0; bit < 64; bit += 1) ones[bit] += Number((value >> BigInt(bit)) & 1n);
  const order = [...ones.keys()].sort((a, b) => Math.abs(ones[a] - sample.length / 2) - Math.abs(ones[b] - sample.length / 2));
  const room = layout.map((band) => ({ next: band.shift, end: band.shift + band.width }));
  const target = new Array(64);
  let at = 0;
  for (const bit of order) {
    while (room[at % room.length].next === room[at % room.length].end) at += 1;
    target[bit] = room[at % room.length].next++;
    at += 1;
  }
  const table = new BigUint64Array(2048);
  for (let byte = 0; byte < 8; byte += 1) {
    for (let v = 0; v < 256; v += 1) {
      let out = 0n;
      for (let bit = 0; bit < 8; bit += 1) if (v & (1 << bit)) out |= 1n << BigInt(target[byte * 8 + bit]);
      table[byte * 256 + v] = out;
    }
  }
  return table;
}

const bytesFor = (n) => Math.ceil(n / 2 ** 20) + 4;

function moved(prints, table) {
  if (!table) return prints;
  const worker = load(SOURCE, { memoryMB: bytesFor(prints.length * 16) });
  const out = worker.alloc(BigUint64Array, prints.length);
  worker.fns.permute(prints, table, out);
  return out;
}

export function planSimilar(prints, maxDistance, { memoryMB = 512 } = {}) {
  const n = prints.length;
  const scan = { bands: 0, layout: 'scan', order: 'natural', costNs: n * COST.scan, indexMB: (n * 12) / 2 ** 20 };
  if (n < 2000) return scan;

  const worker = load(SOURCE, { memoryMB: 8 });
  // Two disjoint samples, spread over the data.
  const size = Math.min(1000, n >> 1);
  const step = n / (size * 2);
  const a = BigUint64Array.from({ length: size }, (_, i) => prints[Math.floor(i * 2 * step)]);
  const b = BigUint64Array.from({ length: size }, (_, i) => prints[Math.floor((i * 2 + 1) * step)]);

  let best = scan;
  for (let bands = 3; bands <= Math.min(8, maxDistance + 1); bands += 1) {
    const layout = shape(bands, maxDistance);
    if (layout.some((band) => band.radius > 4)) continue;
    const tableBytes = layout.reduce((sum, band) => sum + (2 ** band.width + 1) * 4, 0);
    for (const order of ['natural', 'balanced']) {
      const table = order === 'balanced' ? balancedTable(a, layout) : null;
      const [sa, sb] = [a, b].map((sample) => {
        if (!table) return sample;
        const out = new BigUint64Array(sample.length);
        worker.fns.permute(sample, table, out);
        return out;
      });
      let probes = 0;
      let candidates = 0;
      for (const band of layout) {
        const count = neighbours(band.width, band.radius);
        const measured = worker.fns.close_pairs(sa, sb, BigInt(band.shift), (1n << BigInt(band.width)) - 1n, band.radius) / (size * size);
        probes += count;
        candidates += n * Math.max(measured, count / 2 ** band.width);
      }
      for (const kind of ['inline', 'compact']) {
        const perEntry = 12 + bands * (kind === 'inline' ? 12 : 4);
        const indexMB = (n * perEntry + tableBytes) / 2 ** 20;
        if (indexMB > memoryMB) continue;
        const costNs = probes * COST.probe + candidates * COST[kind];
        if (costNs < best.costNs) best = { bands, layout: kind, order, costNs, indexMB };
      }
    }
  }
  return best;
}

/**
 * Builds an index for "within maxDistance bits". Options: memoryMB (budget for the
 * planner), or plan: { bands, layout, order } to force a layout.
 */
export function buildSimilar(fingerprints, maxDistance, options = {}) {
  const prints = fingerprints instanceof BigUint64Array ? fingerprints : BigUint64Array.from(fingerprints);
  const n = prints.length;
  const plan = options.plan ?? planSimilar(prints, maxDistance, options);
  const layout = plan.bands ? shape(plan.bands, maxDistance) : [];
  const inline = plan.layout === 'inline';
  const tableBytes = layout.reduce((sum, band) => sum + (2 ** band.width + 1) * 4 + neighbours(band.width, band.radius) * 4, 0);
  const module = load(SOURCE, { memoryMB: bytesFor(n * (12 + layout.length * (inline ? 12 : 4)) + tableBytes) });
  const { fns } = module;

  let table = null;
  if (plan.order === 'balanced') {
    const step = Math.max(1, Math.floor(n / 1000));
    table = balancedTable(BigUint64Array.from({ length: Math.floor(n / step) }, (_, i) => prints[i * step]), layout);
  }
  const stored = module.alloc(BigUint64Array, n);
  stored.set(moved(prints, table));
  const hits = module.alloc(Int32Array, n);
  const put = (View, values) => {
    const view = module.alloc(View, values.length);
    view.set(values);
    return view;
  };
  const shifts = put(BigUint64Array, layout.map((band) => BigInt(band.shift)));
  const masks = put(BigUint64Array, layout.map((band) => (1n << BigInt(band.width)) - 1n));
  const radii = put(Int32Array, layout.map((band) => band.radius));
  const built = layout.map((band, i) => {
    const part = {
      flips: put(Int32Array, flipMasks(band.width, band.radius)),
      start: module.alloc(Int32Array, 2 ** band.width + 1),
      ids: module.alloc(Int32Array, n),
      keys: module.alloc(BigUint64Array, inline ? n : 0),
    };
    fns.build_band(stored, shifts[i], masks[i], part.start, part.ids, part.keys);
    return part;
  });
  const one = new BigUint64Array(1);
  const out = new BigUint64Array(1);

  return {
    plan,
    /** Positions of every fingerprint within maxDistance bits of target. */
    search(target) {
      let wanted = target;
      if (table) {
        one[0] = target;
        fns.permute(one, table, out);
        [wanted] = out;
      }
      if (!built.length) return hits.slice(0, fns.scan(wanted, stored, maxDistance, hits));
      let count = 0;
      built.forEach((part, band) => {
        count = fns.probe_band(wanted, band, maxDistance, shifts, masks, radii, part.flips, part.start, part.ids, part.keys, stored, hits, count);
      });
      return hits.slice(0, count);
    },
  };
}
