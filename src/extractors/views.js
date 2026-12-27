import { phashFromGray32, grayVariance } from '../../huzail/kernels.js';

export const VIEW_SIDE = 96;

/** Edges of the picture inside any flat border (letterbox, frame, padding). */
function content(gray) {
  const flat = (start, step) => {
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < VIEW_SIDE; i += 1) {
      const v = gray[start + i * step];
      sum += v;
      squares += v * v;
    }
    return squares / VIEW_SIDE - (sum / VIEW_SIDE) ** 2 < 30;
  };
  const limit = Math.floor(VIEW_SIDE * 0.3);
  let top = 0;
  let bottom = 0;
  let left = 0;
  let right = 0;
  while (top < limit && flat(top * VIEW_SIDE, 1)) top += 1;
  while (bottom < limit && flat((VIEW_SIDE - 1 - bottom) * VIEW_SIDE, 1)) bottom += 1;
  while (left < limit && flat(left, VIEW_SIDE)) left += 1;
  while (right < limit && flat(VIEW_SIDE - 1 - right, VIEW_SIDE)) right += 1;
  return { x: left, y: top, w: VIEW_SIDE - left - right, h: VIEW_SIDE - top - bottom };
}

/** Area-averages a rectangle of the square input down to 32x32. */
function shrink(gray, { x, y, w, h }) {
  const out = new Uint8Array(1024);
  for (let row = 0; row < 32; row += 1) {
    const y0 = y + (row * h) / 32;
    const y1 = y + ((row + 1) * h) / 32;
    for (let col = 0; col < 32; col += 1) {
      const x0 = x + (col * w) / 32;
      const x1 = x + ((col + 1) * w) / 32;
      let sum = 0;
      let area = 0;
      for (let j = Math.floor(y0); j < y1; j += 1) {
        const tall = Math.min(y1, j + 1) - Math.max(y0, j);
        for (let i = Math.floor(x0); i < x1; i += 1) {
          const part = tall * (Math.min(x1, i + 1) - Math.max(x0, i));
          sum += gray[j * VIEW_SIDE + i] * part;
          area += part;
        }
      }
      out[row * 32 + col] = Math.round(sum / area);
    }
  }
  return out;
}

const mirror = (small) => small.map((_, i) => small[(i & ~31) + 31 - (i & 31)]);

/**
 * Perceptual hashes of one picture: the bordered content, then tighter centre
 * crops of it. Each view also carries the hash of its mirror image, which is
 * used when searching and not stored. A nearly uniform view hashes to zero.
 */
export function pictureViews(gray, scales) {
  const box = content(gray);
  return scales.map((scale) => {
    const w = box.w * scale;
    const h = box.h * scale;
    const small = shrink(gray, { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h });
    if (grayVariance(small) < 30) return { fp: 0n, mirror: 0n };
    return { fp: phashFromGray32(small), mirror: phashFromGray32(mirror(small)) };
  });
}
