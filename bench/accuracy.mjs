// Measures accuracy on the test set from bench/corpus.mjs.
//   node bench/accuracy.mjs [--split test|tune] [--kind video] [--out file.json]
//
// caught: an altered copy of a registered item was rejected, naming that item.
// false rejects: an item that was never registered got rejected.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AntispamEngine } from '../src/engine.js';
import { MATCH_RULES } from '../src/thresholds.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS = path.join(ROOT, 'bench-data');
const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const split = flag('split', 'test');
const only = flag('kind', null);
const { hash, items } = JSON.parse(await fs.readFile(path.join(CORPUS, 'manifest.json'), 'utf8'));
// --set image.maxHamming=12 tries another threshold without editing the rules.
const rules = structuredClone(MATCH_RULES);
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] !== '--set') continue;
  const [path_, value] = process.argv[i + 1].split('=');
  const [group, name] = path_.split('.');
  rules[group][name] = Number(value);
}
const report = { corpus: hash.slice(0, 12), split, kinds: {}, misses: [], falseRejects: [] };

for (const kind of ['video', 'audio', 'image', 'document']) {
  if (only && kind !== only) continue;
  const mine = items.filter((i) => i.kind === kind && i.split === split);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hzas-bench-'));
  const engine = await AntispamEngine.open({ dataDir, rules });
  const started = Date.now();
  const scan = (item, register) => engine.scanFile(path.join(CORPUS, item.file), { register });
  const labels = new Map();
  const result = { library: 0, unseen: 0, falseRejects: 0, caught: {} };

  for (const item of mine.filter((i) => i.role === 'known' && i.transform === 'original')) {
    const outcome = await scan(item, true);
    result.library += 1;
    labels.set(item.source, outcome.label);
    // A new original rejected against a different one is also a false reject.
    if (outcome.duplicate) {
      result.falseRejects += 1;
      report.falseRejects.push({ file: item.file, matched: outcome.match.filename, method: outcome.match.method });
    }
  }
  for (const item of mine.filter((i) => i.role === 'unseen')) {
    const outcome = await scan(item, false);
    result.unseen += 1;
    if (outcome.duplicate) {
      result.falseRejects += 1;
      report.falseRejects.push({ file: item.file, matched: outcome.match.filename, method: outcome.match.method });
    }
  }
  for (const item of mine.filter((i) => i.role === 'known' && i.transform !== 'original')) {
    const outcome = await scan(item, false);
    const row = (result.caught[item.transform] ??= { hit: 0, of: 0 });
    row.of += 1;
    if (outcome.duplicate && outcome.matchedLabel === labels.get(item.source)) row.hit += 1;
    else report.misses.push({ file: item.file, rejectedAsOther: outcome.duplicate });
  }
  engine.close();
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });

  const rows = Object.values(result.caught);
  result.recall = rows.reduce((n, r) => n + r.hit, 0) / rows.reduce((n, r) => n + r.of, 0);
  result.seconds = Math.round((Date.now() - started) / 1000);
  report.kinds[kind] = result;
  console.log(`\n${kind}: caught ${(result.recall * 100).toFixed(1)}% of copies, false rejects ${result.falseRejects}/${result.library + result.unseen} (${result.seconds} s)`);
  for (const [name, row] of Object.entries(result.caught)) console.log(`  ${name.padEnd(10)} ${String(row.hit).padStart(3)}/${row.of}`);
}

const out = flag('out', null);
if (out) await fs.writeFile(path.resolve(out), `${JSON.stringify(report, null, 2)}\n`);
