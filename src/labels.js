import crypto from 'node:crypto';
import { KINDS } from './config.js';

export const LABEL_PATTERN = /^HZA-(VID|AUD|IMG|DOC|BIN)-[0-9A-F]{12}$/u;

export function kindFromLabel(label) {
  const match = LABEL_PATTERN.exec(label);
  if (!match) return null;
  return Object.entries(KINDS).find(([, meta]) => meta.prefix === match[1])?.[0] ?? null;
}

/**
 * Labels are human-manageable and type-aware:
 * HZA-VID-3F9A2C1B7D4E is a video signature, HZA-DOC-... a document, and so on.
 */
export function createLabel(kind, exists) {
  const meta = KINDS[kind];
  if (!meta) throw new Error(`Unknown kind: ${kind}`);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const id = crypto.randomBytes(6).toString('hex').toUpperCase();
    const label = `HZA-${meta.prefix}-${id}`;
    if (!exists(label)) return label;
  }
  throw new Error('Could not allocate a unique label.');
}
