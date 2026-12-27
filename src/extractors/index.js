import path from 'node:path';
import { extractDocument, HTML_EXTENSIONS, PLAIN_TEXT_EXTENSIONS } from './document.js';
import { extractImage } from './image.js';
import { extractVideo, extractAudio } from './media.js';
import { extractByteIntervals } from './binary.js';

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.flv', '.wmv', '.mpg', '.mpeg',
  '.ts', '.m2ts', '.mts', '.3gp', '.3g2', '.ogv', '.vob',
]);
const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.wav', '.flac', '.aac', '.ogg', '.oga', '.opus', '.m4a', '.wma', '.aiff', '.aif', '.amr', '.mka',
]);
const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif', '.heic', '.heif', '.svg', '.ico',
]);
const DOCUMENT_EXTENSIONS = new Set([
  '.pdf', '.docx', ...HTML_EXTENSIONS, ...PLAIN_TEXT_EXTENSIONS,
]);

export function detectKind(filename) {
  const ext = path.extname(String(filename ?? '')).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (DOCUMENT_EXTENSIONS.has(ext)) return 'document';
  return 'binary';
}

export function supportedExtensions() {
  return {
    video: [...VIDEO_EXTENSIONS].sort(),
    audio: [...AUDIO_EXTENSIONS].sort(),
    image: [...IMAGE_EXTENSIONS].sort(),
    document: [...DOCUMENT_EXTENSIONS].sort(),
    binary: ['any other file type (byte-window fallback)'],
  };
}

async function fallbackFor(kind, config, options, error, filePath) {
  const note = `${kind} extractor fallback: ${String(error?.message || error).slice(0, 240)}`;
  const chunkBytes = kind === 'binary' && options.intervalOverride ? options.intervalOverride : config.binaryChunkBytes;
  try {
    return await extractByteIntervals(filePath, {
      chunkBytes,
      kind,
      warnings: [note],
    });
  } catch (fallbackError) {
    if (fallbackError?.code === 'EMPTY_FILE') throw fallbackError;
    throw error;
  }
}

/**
 * Detects the content kind from the filename, then runs the matching extractor.
 * If a specialized decoder fails (broken or unsupported encoding), the file is
 * kept under its original kind but fingerprinted with byte windows, so exact
 * copies can still be rejected instead of the upload failing.
 */
export async function extractContent(filePath, filename, config, options = {}) {
  const kind = detectKind(filename);
  try {
    if (kind === 'video') return await extractVideo(filePath, filename, config, options);
    if (kind === 'audio') return await extractAudio(filePath, filename, config, options);
    if (kind === 'image') return await extractImage(filePath, filename, config, options);
    if (kind === 'document') return await extractDocument(filePath, filename, config, options);
    return await extractByteIntervals(filePath, {
      chunkBytes: options.intervalOverride ?? config.binaryChunkBytes,
      kind: 'binary',
    });
  } catch (error) {
    return fallbackFor(kind, config, options, error, filePath);
  }
}
