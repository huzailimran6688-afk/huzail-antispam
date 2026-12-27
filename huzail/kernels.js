// Same function names and results as src/fingerprint.js, running on Huzail.
import { hash64 } from '../src/fingerprint.js';
import { load } from './runtime.js';

export { FingerprintIndex } from './fingerprint-index.js';

const SOURCE = new URL('./antispam.huzail', import.meta.url);
export const huzail = load(SOURCE);
const { fns } = huzail;

const COSINES = Float64Array.from({ length: 8 * 32 }, (_, i) => Math.cos(((2 * (i % 32) + 1) * Math.floor(i / 32) * Math.PI) / 64));
const HANN = Float64Array.from({ length: 1024 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 1023));
const TWIDDLE_COS = new Float64Array(1023);
const TWIDDLE_SIN = new Float64Array(1023);
for (let half = 1; half < 1024; half *= 2) {
  for (let j = 0; j < half; j += 1) {
    TWIDDLE_COS[half - 1 + j] = Math.cos((-2 * Math.PI * j) / (half * 2));
    TWIDDLE_SIN[half - 1 + j] = Math.sin((-2 * Math.PI * j) / (half * 2));
  }
}
const BANDS = (() => {
  const edge = (b) => Math.round((80 * (3500 / 80) ** (b / 32) * 1024) / 8000);
  const clamp = (x) => Math.max(1, Math.min(512, x));
  const out = new Int32Array(64);
  for (let b = 0; b < 32; b += 1) {
    const start = clamp(edge(b));
    let end = clamp(edge(b + 1));
    if (end <= start) end = Math.min(512, start + 1);
    out.set([start, end], b * 2);
  }
  return out;
})();

const bytes = (gray, from, count) => (gray instanceof Uint8Array
  ? new Uint8Array(gray.buffer, gray.byteOffset + from, count)
  : Uint8Array.from(gray.slice(from, from + count)));

export const hamming64 = (a, b) => fns.hamming(BigInt.asUintN(64, a), BigInt.asUintN(64, b));

export const simhash64 = (features) => fns.simhash(BigUint64Array.from(Array.from(features, hash64)));

export function phashFromGray32(gray) {
  if (gray.length !== 1024) throw new Error('pHash expects 1024 grayscale samples (32x32).');
  return fns.phash(bytes(gray, 0, 1024), COSINES);
}

export function dhashFromGray9x8(gray, rowOffset = 0) {
  if (gray.length < rowOffset + 72) throw new Error('dHash expects 72 grayscale samples (9x8).');
  return fns.dhash(bytes(gray, rowOffset, 72));
}

export const grayVariance = (gray) => fns.variance(bytes(gray, 0, gray.length));

export function audioFingerprint(pcm) {
  const samples = pcm instanceof Int16Array ? pcm : Int16Array.from(pcm);
  return fns.audio(samples, HANN, TWIDDLE_COS, TWIDDLE_SIN, BANDS);
}

/** Closest library distance for each query fingerprint (65 if the library is empty). */
export function nearestDistances(query, library) {
  const best = new Int32Array(query.length);
  fns.nearest(query, library, best);
  return best;
}

const HANN_512 = Float64Array.from({ length: 512 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 511));
let peakSpace = null;

/** Spectral peaks of up to `windows` 512-sample windows, as [window, bin] pairs. */
export function spectralPeaks(pcm, first, last) {
  const windows = Math.max(1, Math.floor((pcm.length - 512) / 256) + 1);
  if (!peakSpace || peakSpace.windows < windows) {
    const size = Math.max(windows, 1100);
    peakSpace = { windows: size, spec: huzail.alloc(Float64Array, size * 256), out: huzail.alloc(Int32Array, 16384) };
  }
  const { spec, out } = peakSpace;
  const count = fns.peaks(pcm, HANN_512, TWIDDLE_COS, TWIDDLE_SIN, spec, first, last, out);
  return Array.from({ length: count }, (_, i) => [out[i * 2], out[i * 2 + 1]]);
}
