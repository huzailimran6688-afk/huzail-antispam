import fs from 'node:fs/promises';
import path from 'node:path';
import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { hash64 } from '../fingerprint.js';
import { extractByteIntervals } from './binary.js';

export const HTML_EXTENSIONS = new Set(['.html', '.htm', '.xhtml']);
export const PLAIN_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.rst', '.csv', '.tsv', '.json', '.jsonl', '.xml',
  '.rtf', '.tex', '.log', '.yaml', '.yml', '.srt', '.vtt', '.ini', '.conf',
]);

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '-', mdash: '-', hellip: '...', copy: '(c)', reg: '(R)', trade: 'TM',
  lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', middot: '.', bull: ' ',
};

export function decodeTextBuffer(buffer) {
  let text;
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    text = new TextDecoder('utf-8').decode(buffer.subarray(3));
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(buffer.subarray(2));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(buffer.subarray(2));
  } else {
    text = new TextDecoder('utf-8').decode(buffer);
    const bad = (text.match(/\ufffd/gu) ?? []).length;
    if (bad > Math.max(3, text.length * 0.02)) {
      try {
        text = new TextDecoder('windows-1252').decode(buffer);
      } catch {
        // Keep the UTF-8 decoding if the fallback decoder is unavailable.
      }
    }
  }
  return text.replace(/\u0000/gu, '');
}

function decodeEntity(entity, body) {
  if (body[0] === '#') {
    const code = body[1] === 'x' || body[1] === 'X'
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
      try {
        return String.fromCodePoint(code);
      } catch {
        return ' ';
      }
    }
    return ' ';
  }
  return NAMED_ENTITIES[body.toLowerCase()] ?? ' ';
}

export function stripHtml(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|pre|td|th)\s*>/giu, '\n')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, decodeEntity);
}

export function stripRtf(rtf) {
  return String(rtf)
    .replace(/\\par[d]?/gu, '\n')
    .replace(/\\tab/gu, ' ')
    .replace(/\\'([0-9a-f]{2})/giu, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\[a-z]+-?\d* ?/giu, '')
    .replace(/[{}]/gu, '');
}

/**
 * Word-level tokenizer. CJK characters become individual tokens, while other
 * scripts are split into letter/number runs. NFKC and lowercasing make trivial
 * formatting differences irrelevant.
 */
export function tokenize(text) {
  const normalized = String(text).normalize('NFKC').toLowerCase();
  return normalized.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+/gu) ?? [];
}

const SHINGLE = 4; // words per hashed phrase
const WINDOW = 8; // one phrase is kept from every run of this many
const KEEP_ALL_BELOW = 40; // short texts keep every phrase

/**
 * Winnowing (Schleimer, Wilkerson, Aiken 2003): hash every run of four words and
 * keep the smallest hash in each window. The choice depends only on the words
 * nearby, so edits, insertions, excerpts and reordering leave the rest intact.
 */
export function winnow(tokens) {
  if (tokens.length === 0) return [];
  const size = Math.min(SHINGLE, tokens.length);
  const hashes = Array.from({ length: tokens.length - size + 1 }, (_, i) => hash64(tokens.slice(i, i + size).join(' ')));
  const kept = [];
  if (hashes.length <= KEEP_ALL_BELOW) {
    hashes.forEach((fp, i) => kept.push(i));
  } else {
    let last = -1;
    for (let start = 0; start + WINDOW <= hashes.length; start += 1) {
      let best = start;
      for (let i = start + 1; i < start + WINDOW; i += 1) if (hashes[i] <= hashes[best]) best = i;
      if (best !== last) kept.push(best);
      last = best;
    }
  }
  return kept.map((at, seq) => ({ seq, offset: at, span: size, fp: hashes[at], aux: 0n }));
}

export async function extractPdfText(filePath) {
  const data = new Uint8Array(await fs.readFile(filePath));
  const loadingTask = getDocument({
    data,
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  const pages = pdf.numPages;
  try {
    const parts = [];
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let pageText = '';
      for (const item of content.items) {
        if (!item || typeof item.str !== 'string') continue;
        pageText += item.str;
        pageText += item.hasEOL ? '\n' : ' ';
      }
      parts.push(pageText);
      page.cleanup();
    }
    return { text: parts.join('\n\f\n'), pages };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // The loading task may already be closed after a parse failure.
    }
  }
}

/**
 * Extracts text from documents and fingerprints it as winnowed word phrases.
 *
 * A PDF or DOCX with no extractable text (for example, a scanned image-only
 * PDF) falls back to byte-window fingerprints instead of failing the upload.
 */
export async function extractDocument(filePath, filename, config, options = {}) {
  const ext = path.extname(filename).toLowerCase();
  const warnings = [];
  let text = '';
  let format = 'text';
  let pages = null;

  if (ext === '.pdf') {
    format = 'pdf';
    const result = await extractPdfText(filePath);
    text = result.text;
    pages = result.pages;
  } else if (ext === '.docx') {
    format = 'docx';
    const buffer = await fs.readFile(filePath);
    const result = await mammoth.extractRawText({ buffer });
    text = result.value ?? '';
  } else if (HTML_EXTENSIONS.has(ext)) {
    format = 'html';
    text = stripHtml(decodeTextBuffer(await fs.readFile(filePath)));
  } else if (ext === '.rtf') {
    format = 'rtf';
    text = stripRtf(decodeTextBuffer(await fs.readFile(filePath)));
  } else {
    format = ext ? ext.slice(1) : 'text';
    text = decodeTextBuffer(await fs.readFile(filePath));
  }

  const tokens = tokenize(text);
  if (tokens.length === 0) {
    warnings.push('no-extractable-text; used byte-window fallback');
    return extractByteIntervals(filePath, {
      chunkBytes: config.binaryChunkBytes,
      kind: 'document',
      warnings,
    });
  }

  const chunks = winnow(tokens);
  return {
    kind: 'document',
    interval: SHINGLE,
    intervalUnit: 'words',
    effectiveInterval: SHINGLE,
    chunks,
    globalFp: 0n,
    meta: {
      extractor: 'winnow-text',
      format,
      pages,
      wordCount: tokens.length,
      shingleWords: SHINGLE,
      windowPhrases: WINDOW,
      chunkCount: chunks.length,
      warnings,
    },
  };
}
