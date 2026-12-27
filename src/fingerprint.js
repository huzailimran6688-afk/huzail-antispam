import crypto from 'node:crypto';

export const MAX_UINT64 = (1n << 64n) - 1n;

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

export function hash64(input) {
  const digest = crypto.createHash('sha256').update(input).digest();
  return digest.readBigUInt64BE(0);
}

export function hex64(value) {
  return BigInt.asUintN(64, value).toString(16).padStart(16, '0');
}

export function fromHex64(value) {
  return BigInt(`0x${value}`);
}

export function popcount32(value) {
  let v = value >>> 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hamming64(a, b) {
  const x = BigInt.asUintN(64, a) ^ BigInt.asUintN(64, b);
  return popcount32(Number((x >> 32n) & 0xffffffffn)) + popcount32(Number(x & 0xffffffffn));
}

export function bands16(fp) {
  const value = BigInt.asUintN(64, fp);
  return [
    Number((value >> 48n) & 0xffffn),
    Number((value >> 32n) & 0xffffn),
    Number((value >> 16n) & 0xffffn),
    Number(value & 0xffffn),
  ];
}

export function tokenKey(prefix, band, value) {
  return `${prefix}:${band}:${value.toString(16).padStart(4, '0')}`;
}

/**
 * All 16-bit XOR masks of weight 0..3. Probing every band with these masks
 * guarantees a candidate whenever the full 64-bit Hamming distance is 15 or less
 * (pigeonhole principle over four bands): at least one band differs in at most
 * three bit positions. Verification always uses the real distance afterwards.
 */
export function buildProbeMasks(radius = 3) {
  const masks = [0];
  if (radius >= 1) {
    for (let i = 0; i < 16; i += 1) masks.push(1 << i);
  }
  if (radius >= 2) {
    for (let i = 0; i < 16; i += 1) {
      for (let j = i + 1; j < 16; j += 1) masks.push((1 << i) | (1 << j));
    }
  }
  if (radius >= 3) {
    for (let i = 0; i < 16; i += 1) {
      for (let j = i + 1; j < 16; j += 1) {
        for (let k = j + 1; k < 16; k += 1) masks.push((1 << i) | (1 << j) | (1 << k));
      }
    }
  }
  return Uint16Array.from(masks);
}

export const PROBE_MASKS_R3 = buildProbeMasks(3);

/**
 * 64-bit SimHash over string features. Each feature hashes to 64 bits and
 * votes on every output bit; the sign of each vote decides that bit.
 */
export function simhash64(features) {
  const votes = new Int32Array(64);
  for (const feature of features) {
    const h = hash64(feature);
    const lo = Number(h & 0xffffffffn) >>> 0;
    const hi = Number((h >> 32n) & 0xffffffffn) >>> 0;
    for (let i = 0; i < 32; i += 1) {
      votes[i] += ((lo >>> i) & 1) ? 1 : -1;
      votes[i + 32] += ((hi >>> i) & 1) ? 1 : -1;
    }
  }
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < 32; i += 1) {
    if (votes[i] > 0) lo = (lo | (1 << i)) >>> 0;
    if (votes[i + 32] > 0) hi = (hi | (1 << i)) >>> 0;
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

const DCT_N = 32;
const DCT_K = 8;
const DCT_COS = Array.from({ length: DCT_K }, (_, u) => {
  const row = new Float64Array(DCT_N);
  for (let x = 0; x < DCT_N; x += 1) {
    row[x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * DCT_N));
  }
  return row;
});

/**
 * 64-bit perceptual hash (pHash) from a 32x32 grayscale frame.
 * Low-frequency DCT coefficients are compared with their median.
 * A low-frequency-only DCT is used, so brightness and mild compression noise
 * barely move the bits.
 */
export function phashFromGray32(gray) {
  if (gray.length !== 1024) throw new Error('pHash expects 1024 grayscale samples (32x32).');
  const temp = new Float64Array(DCT_K * DCT_N);
  for (let u = 0; u < DCT_K; u += 1) {
    const cosU = DCT_COS[u];
    for (let y = 0; y < DCT_N; y += 1) {
      let sum = 0;
      const row = y * DCT_N;
      for (let x = 0; x < DCT_N; x += 1) sum += gray[row + x] * cosU[x];
      temp[u * DCT_N + y] = sum;
    }
  }
  const coeffs = new Float64Array(64);
  for (let u = 0; u < DCT_K; u += 1) {
    for (let v = 0; v < DCT_K; v += 1) {
      const cosV = DCT_COS[v];
      let sum = 0;
      for (let y = 0; y < DCT_N; y += 1) sum += temp[u * DCT_N + y] * cosV[y];
      coeffs[u * DCT_K + v] = sum;
    }
  }
  const sorted = Float64Array.from(coeffs).sort();
  const median = (sorted[31] + sorted[32]) / 2;
  let fp = 0n;
  for (let i = 0; i < 64; i += 1) {
    if (coeffs[i] > median) fp |= 1n << BigInt(i);
  }
  return fp;
}

/**
 * Difference hash for a 9x8 grayscale strip: each bit compares horizontal
 * neighbours. Eight rows x eight comparisons = 64 bits.
 */
export function dhashFromGray9x8(gray, rowOffset = 0) {
  if (gray.length < rowOffset + 72) throw new Error('dHash expects 72 grayscale samples (9x8).');
  let fp = 0n;
  for (let y = 0; y < 8; y += 1) {
    const base = rowOffset + y * 9;
    for (let x = 0; x < 8; x += 1) {
      if (gray[base + x] > gray[base + x + 1]) fp |= 1n << BigInt(y * 8 + x);
    }
  }
  return fp;
}

export function grayVariance(gray) {
  let sum = 0;
  for (let i = 0; i < gray.length; i += 1) sum += gray[i];
  const mean = sum / gray.length;
  let sq = 0;
  for (let i = 0; i < gray.length; i += 1) {
    const d = gray[i] - mean;
    sq += d * d;
  }
  return sq / gray.length;
}

// ---------- Audio spectral fingerprint ----------

const FFT_SIZE = 1024;
const FFT_HOP = 512;
const AUDIO_BANDS = 32;
const HANN = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));

const FFT_STAGES = (() => {
  const stages = [];
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const cos = new Float64Array(half);
    const sin = new Float64Array(half);
    for (let j = 0; j < half; j += 1) {
      cos[j] = Math.cos((-2 * Math.PI * j) / len);
      sin[j] = Math.sin((-2 * Math.PI * j) / len);
    }
    stages.push({ len, half, cos, sin });
  }
  return stages;
})();

export function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (const { len, half, cos, sin } of FFT_STAGES) {
    for (let i = 0; i < n; i += len) {
      for (let j = 0; j < half; j += 1) {
        const a = i + j;
        const b = a + half;
        const vr = re[b] * cos[j] - im[b] * sin[j];
        const vi = re[b] * sin[j] + im[b] * cos[j];
        re[b] = re[a] - vr;
        im[b] = im[a] - vi;
        re[a] += vr;
        im[a] += vi;
      }
    }
  }
}

const AUDIO_BAND_RANGES = (() => {
  const sampleRate = 8000;
  const minHz = 80;
  const maxHz = 3500;
  const edges = [];
  for (let b = 0; b <= AUDIO_BANDS; b += 1) {
    const hz = minHz * (maxHz / minHz) ** (b / AUDIO_BANDS);
    edges.push(Math.round((hz * FFT_SIZE) / sampleRate));
  }
  const ranges = [];
  for (let b = 0; b < AUDIO_BANDS; b += 1) {
    let start = Math.max(1, Math.min(FFT_SIZE / 2, edges[b]));
    let end = Math.max(1, Math.min(FFT_SIZE / 2, edges[b + 1]));
    if (end <= start) end = Math.min(FFT_SIZE / 2, start + 1);
    ranges.push([start, end]);
  }
  return ranges;
})();

/**
 * 64-bit audio interval signature.
 *
 * The interval (about two seconds) is split into three equal time slices.
 * For each of 32 log-spaced frequency bands, bits record whether energy rises
 * from slice one to two, and from slice two to three. Volume changes cancel
 * out, while the temporal shape of the spectrum survives re-encoding.
 */
export function audioFingerprint(pcm, sampleRate = 8000) {
  const len = pcm.length;
  if (len < 256) return 0n;

  let sumAbs = 0;
  for (let i = 0; i < len; i += 1) sumAbs += Math.abs(pcm[i]);
  if (sumAbs / len < 8) return 0n; // effectively silent

  const thirdLen = Math.ceil(len / 3);
  const bandAvg = [new Float64Array(AUDIO_BANDS), new Float64Array(AUDIO_BANDS), new Float64Array(AUDIO_BANDS)];
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);

  for (let t = 0; t < 3; t += 1) {
    const start = t * thirdLen;
    const end = Math.min(len, start + thirdLen);
    if (end - start < 64) continue;

    const starts = [];
    for (let f = start; f + FFT_SIZE <= end; f += FFT_HOP) starts.push(f);
    if (starts.length === 0) starts.push(start);

    for (const frameStart of starts) {
      for (let i = 0; i < FFT_SIZE; i += 1) {
        const sample = frameStart + i < end ? pcm[frameStart + i] : 0;
        re[i] = (sample / 32768) * HANN[i];
        im[i] = 0;
      }
      fftInPlace(re, im);
      for (let b = 0; b < AUDIO_BANDS; b += 1) {
        const [lo, hi] = AUDIO_BAND_RANGES[b];
        let mag = 0;
        for (let k = lo; k < hi; k += 1) mag += Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        bandAvg[t][b] += mag / (hi - lo);
      }
    }
    for (let b = 0; b < AUDIO_BANDS; b += 1) bandAvg[t][b] /= starts.length;
  }

  let fp = 0n;
  for (let b = 0; b < AUDIO_BANDS; b += 1) {
    if (bandAvg[1][b] > bandAvg[0][b]) fp |= 1n << BigInt(b * 2);
    if (bandAvg[2][b] > bandAvg[1][b]) fp |= 1n << BigInt(b * 2 + 1);
  }
  return fp;
}
