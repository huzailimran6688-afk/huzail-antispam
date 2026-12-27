#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');

function blockTokens(block) {
  const tokens = {};
  for (const match of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/giu)) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}

const lightBlock = /:root\s*\{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
const darkBlock = /\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
const light = blockTokens(lightBlock);
const dark = { ...light, ...blockTokens(darkBlock) };

function luminance(hex) {
  const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS = [
  ['ink', 'bg'], ['ink', 'bg-top'], ['ink', 'surface'], ['ink', 'surface-2'],
  ['ink-soft', 'surface'], ['ink-soft', 'bg-top'], ['ink-soft', 'surface-2'], ['ink-soft', 'surface-3'], ['ink-soft', 'bg'],
  ['ink-faint', 'surface'], ['ink-faint', 'bg'], ['ink-faint', 'bg-top'], ['ink-faint', 'surface-2'],
  ['ok', 'surface'], ['ok', 'bg-top'], ['ok', 'ok-bg'], ['ok', 'bg'],
  ['bad', 'surface'], ['bad', 'bg-top'], ['bad', 'bad-bg'], ['bad', 'bg'], ['bad', 'rail-active-bg'],
  ['button-fg', 'button-bg'], ['danger-fg', 'danger-bg'],
  ['rail-fg', 'rail-bg'], ['rail-soft', 'rail-bg'], ['rail-active-fg', 'rail-active-bg'], ['rail-ok', 'rail-bg'], ['rail-bad', 'rail-bg'],
  ['code-fg', 'code-bg'], ['toast-fg', 'toast-bg'],
];

const fixedPairs = [
  ['#fff9f4', '#9d341e', 'binary byte-strip hash segment'],
  ['#a9c7b9', '#15211c', 'code comments on light code surface'],
  ['#a9c7b9', '#0d1512', 'code comments on dark code surface'],
  ['#f3b28f', '#15211c', 'code keys on light code surface'],
  ['#f3b28f', '#0d1512', 'code keys on dark code surface'],
];

function checkTheme(name, tokens) {
  const rows = [];
  let failed = 0;
  for (const [fg, bg] of PAIRS) {
    if (!tokens[fg] || !tokens[bg]) {
      rows.push({ theme: name, pair: `${fg} on ${bg}`, ratio: null, pass: false, note: 'missing token' });
      failed += 1;
      continue;
    }
    const ratio = contrastRatio(tokens[fg], tokens[bg]);
    const pass = ratio >= 4.5;
    if (!pass) failed += 1;
    rows.push({ theme: name, pair: `${fg} on ${bg}`, ratio: Math.round(ratio * 100) / 100, pass });
  }
  return { rows, failed };
}

function main() {
  const results = [checkTheme('light', light), checkTheme('dark', dark)];
  const fixed = fixedPairs.map(([fg, bg, label]) => {
    const ratio = contrastRatio(fg, bg);
    return { theme: 'shared', pair: label, ratio: Math.round(ratio * 100) / 100, pass: ratio >= 4.5 };
  });
  const all = [...results.flatMap((r) => r.rows), ...fixed];
  const failed = all.filter((row) => !row.pass);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ passed: all.length - failed.length, total: all.length, failed, rows: all }, null, 2));
  } else {
    for (const row of all) {
      if (!row.pass || process.argv.includes('--verbose')) {
        console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${row.theme.padEnd(6)}  ${String(row.ratio).padStart(5)}:1  ${row.pair}`);
      }
    }
    const min = all.reduce((lowest, row) => (row.ratio < lowest.ratio ? row : lowest), all[0]);
    console.log(`\nContrast gate: ${all.length - failed.length}/${all.length} pairs at or above 4.5:1. Lowest: ${min.ratio}:1 (${min.theme}, ${min.pair}).`);
  }
  if (failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
