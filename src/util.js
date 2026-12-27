import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class EngineError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.status = status;
  }
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function sanitizeFilename(name) {
  const raw = String(name ?? '').replaceAll('\\', '/');
  const base = path.posix.basename(raw).replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  if (!base || base === '.' || base === '..') return 'unnamed';
  if (base.length <= 180) return base;
  const ext = path.extname(base).slice(0, 20);
  return `${base.slice(0, 180 - ext.length)}${ext}`;
}

export function round4(value) {
  return Math.round(value * 10000) / 10000;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
