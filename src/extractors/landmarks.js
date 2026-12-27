import { spectralPeaks } from '../../huzail/kernels.js';

export const WINDOW_MS = 32; // 256 samples at 8 kHz
const BLOCK = 1024;
const MARGIN = 4;
const FAN = 3;

/**
 * Turns a stream of 8 kHz PCM into landmarks: pairs of nearby spectral peaks.
 * A landmark depends only on the two frequencies and the time between them, so
 * it survives trimming, volume changes, noise and re-encoding.
 */
export function createLandmarker(limit = 400000) {
  let pending = new Int16Array(0);
  let done = 0; // windows already searched for peaks
  let base = 0; // window index of pending[0]
  const peaks = [];

  const search = (final) => {
    for (;;) {
      const windows = Math.floor((pending.length - 512) / 256) + 1;
      const first = done - base;
      if (windows - first < (final ? 1 : BLOCK + MARGIN)) return;
      const last = Math.min(windows, first + BLOCK);
      const slice = pending.subarray(0, (Math.min(windows, last + MARGIN) - 1) * 256 + 512);
      for (const [window, bin] of spectralPeaks(slice, first, last)) peaks.push([window + base, bin]);
      done = base + last;
      const drop = Math.max(0, last - MARGIN);
      pending = pending.slice(drop * 256);
      base += drop;
    }
  };

  return {
    push(samples) {
      const joined = new Int16Array(pending.length + samples.length);
      joined.set(pending);
      joined.set(samples, pending.length);
      pending = joined;
      search(false);
    },
    finish() {
      search(true);
      const marks = [];
      for (let i = 0; i < peaks.length && marks.length < limit; i += 1) {
        const [time, bin] = peaks[i];
        let paired = 0;
        for (let j = i + 1; j < peaks.length && paired < FAN; j += 1) {
          const [later, other] = peaks[j];
          const gap = later - time;
          if (gap > 63) break;
          if (gap < 2 || Math.abs(other - bin) > 64) continue;
          marks.push({ offset: time * WINDOW_MS, fp: BigInt(((bin << 14) | (other << 6) | gap) + 1) });
          paired += 1;
        }
      }
      return marks;
    },
  };
}
