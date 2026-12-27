import sharp from 'sharp';
import { pictureViews, VIEW_SIDE } from './views.js';

const SCALES = [1, 0.9, 0.8];

// libvips caches decoded files by path; an upload path can be reused.
sharp.cache(false);

/**
 * An image is stored as pHashes of three views: the whole picture (borders
 * removed) and two tighter centre crops, so cropped and framed copies still
 * land near one of them.
 */
export async function extractImage(filePath, filename, config, options = {}) {
  const warnings = [];
  const probe = await sharp(filePath, { failOn: 'error', animated: false, pages: 1 }).metadata();
  const pages = probe.pages ?? 1;
  if (pages > 1) warnings.push('animated or multi-page image: only the first frame was fingerprinted');

  const base = sharp(filePath, {
    failOn: 'error',
    animated: false,
    pages: 1,
    limitInputPixels: 268402689,
  }).rotate().flatten({ background: { r: 255, g: 255, b: 255 } });

  const { data } = await base.resize(VIEW_SIDE, VIEW_SIDE, { fit: 'fill', kernel: 'lanczos3' }).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
  if (data.length !== VIEW_SIDE * VIEW_SIDE) throw new Error(`Unexpected picture buffer length: ${data.length}`);

  let width = probe.width ?? null;
  let height = probe.height ?? null;
  if ([5, 6, 7, 8].includes(probe.orientation)) [width, height] = [height, width];

  const views = pictureViews(data, SCALES);
  const flat = views.every((view) => view.fp === 0n);
  if (flat) warnings.push('flat image: approximate matching disabled, exact byte matching still applies');
  const chunks = views.map((view, index) => ({
    seq: index, offset: index, span: 1, fp: view.fp, aux: BigInt(index), mirror: view.mirror,
  }));

  return {
    kind: 'image',
    interval: views.length,
    intervalUnit: 'views',
    effectiveInterval: views.length,
    chunks,
    globalFp: 0n,
    meta: {
      extractor: 'phash-image',
      format: probe.format ?? null,
      width,
      height,
      views: views.length,
      pages,
      flat,
      chunkCount: chunks.length,
      warnings,
    },
  };
}
