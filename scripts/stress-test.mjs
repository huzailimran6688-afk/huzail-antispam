// Loads the engine far past normal use and checks it stays correct and alive.
//   node --expose-gc scripts/stress-test.mjs [--docs 5000] [--out docs/stress.json]
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { AntispamEngine } from '../src/engine.js';
import { resolveFfmpegPath } from '../src/extractors/media.js';
import { closeServer, startServer } from '../src/server.js';

const run = promisify(execFile);
const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const DOCS = Number(flag('docs', 5000));
const report = { machine: `${os.cpus()[0].model.trim()}, ${os.cpus().length} threads, Node ${process.version}`, checks: [], numbers: {} };
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures += 1;
  report.checks.push({ name, ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
};
const rssMb = () => {
  globalThis.gc?.();
  return Math.round(process.memoryUsage().rss / 2 ** 20);
};
const percentile = (times, p) => times.toSorted((a, b) => a - b)[Math.floor((times.length - 1) * p)];

let state = 1;
const random = () => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return state / 2 ** 32;
};
const WORDS = Array.from({ length: 4000 }, (_, i) => `w${(i * 7919).toString(36)}`);
// Hash output, not a seeded generator: two seeds must never share a run of words.
const prose = (seed, length = 400) => {
  const bytes = crypto.createHash('shake256', { outputLength: length * 2 }).update(String(seed)).digest();
  return Array.from({ length }, (_, i) => WORDS[bytes.readUInt16LE(i * 2) % WORDS.length]).join(' ');
};

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hzas-stress-'));
const files = path.join(root, 'files');
await fs.mkdir(files);
const write = async (name, content) => {
  const file = path.join(files, name);
  await fs.writeFile(file, content);
  return file;
};
const ffmpeg = (args) => run(resolveFfmpegPath(), ['-y', '-v', 'error', '-nostdin', ...args], { windowsHide: true });

try {
  // 1. A large library, then remove half of it.
  const dataDir = path.join(root, 'data');
  let engine = await AntispamEngine.open({ dataDir });
  const emptyRss = rssMb();
  const labels = [];
  const windows = [];
  let started = performance.now();
  for (let i = 0; i < DOCS; i += 1) {
    const file = await write(`d${i}.txt`, prose(i + 1));
    const at = performance.now();
    const result = await engine.scanFile(file, { filename: `d${i}.txt` });
    windows.push(performance.now() - at);
    labels.push(result.label);
    if (result.duplicate) console.log(`      d${i} was rejected as ${result.matchedLabel} (d${labels.indexOf(result.matchedLabel)})`, result.match.method, result.match.coverage, result.match.matchedIntervals);
    await fs.rm(file);
  }
  report.numbers.documents = DOCS;
  report.numbers.registerSeconds = Math.round((performance.now() - started) / 1000);
  report.numbers.registerFirst500Ms = +percentile(windows.slice(0, 500), 0.5).toFixed(2);
  report.numbers.registerLast500Ms = +percentile(windows.slice(-500), 0.5).toFixed(2);
  report.numbers.records = engine.health().index.chunksIndexed;
  report.numbers.memoryForLibraryMb = rssMb() - emptyRss;
  check(`registered ${DOCS} documents, none mistaken for another`, new Set(labels).size === DOCS, `${new Set(labels).size}/${DOCS}`);

  const lookup = async (i, expected) => {
    const file = await write('q.txt', `${prose(i + 1)} added tail words`);
    const at = performance.now();
    const result = await engine.scanFile(file, { register: false });
    return { ms: performance.now() - at, ok: result.matchedLabel === expected };
  };
  const sample = Array.from({ length: 200 }, (_, i) => Math.floor((i * DOCS) / 200));
  let found = 0;
  const times = [];
  for (const i of sample) {
    const { ms, ok } = await lookup(i, labels[i]);
    times.push(ms);
    if (ok) found += 1;
  }
  report.numbers.lookupMedianMs = +percentile(times, 0.5).toFixed(2);
  report.numbers.lookupP99Ms = +percentile(times, 0.99).toFixed(2);
  check('every edited copy is still found in the large library', found === sample.length, `${found}/${sample.length}`);

  started = performance.now();
  for (let i = 0; i < DOCS; i += 2) await engine.removeLibrary(labels[i]);
  report.numbers.removeMs = +((performance.now() - started) / (DOCS / 2)).toFixed(2);
  let gone = 0;
  let kept = 0;
  for (const i of sample) {
    if (i % 2 === 0 && (await lookup(i, null)).ok) gone += 1;
    if (i % 2 === 1 && (await lookup(i, labels[i])).ok) kept += 1;
  }
  const even = sample.filter((i) => i % 2 === 0).length;
  check('removed documents stop matching', gone === even, `${gone}/${even}`);
  check('the rest still match after removing half', kept === sample.length - even, `${kept}/${sample.length - even}`);
  engine.close();

  started = performance.now();
  engine = await AntispamEngine.open({ dataDir });
  report.numbers.restartSeconds = +((performance.now() - started) / 1000).toFixed(1);
  check('restart reloads the library cleanly', engine.health().status === 'ok' && engine.health().library.labels === Math.floor(DOCS / 2), engine.health().library.labels);
  engine.close();

  // 2. Hostile and broken files.
  engine = await AntispamEngine.open({ dataDir: path.join(root, 'data2') });
  const { server, url } = await startServer({ engine, host: '127.0.0.1', port: 0 });
  const post = async (name, body) => {
    const response = await fetch(`${url}/api/scan?filename=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body, signal: AbortSignal.timeout(120000),
    });
    return { status: response.status, body: await response.json() };
  };
  const real = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#397' } }).png().toBuffer();
  const hostile = [];
  for (const ext of ['mp4', 'mp3', 'png', 'jpg', 'pdf', 'docx', 'html', 'txt', 'bin', 'gif', 'svg', 'webp']) {
    hostile.push([`random.${ext}`, crypto.randomBytes(64 * 1024)]);
    hostile.push([`tiny.${ext}`, Buffer.from([0])]);
  }
  hostile.push(['truncated.png', real.subarray(0, 60)]);
  hostile.push(['huge-canvas.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"/>']);
  hostile.push(['remote.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="http://192.0.2.1/x.png"/></svg>']);
  hostile.push(['../../../escape.txt', prose(900001)]);
  hostile.push(['CON.txt', prose(900002)]);
  hostile.push([`${'long'.repeat(100)}.txt`, prose(900003)]);
  hostile.push(['deep.html', `${'<div>'.repeat(100000)}hello there friend${'</div>'.repeat(100000)}`]);
  hostile.push(['playlist.mp4', '#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n']);
  const statuses = {};
  let crashed = 0;
  let serverErrors = 0;
  for (const [name, body] of hostile) {
    try {
      const { status } = await post(name, body);
      statuses[status] = (statuses[status] ?? 0) + 1;
      if (status >= 500) {
        serverErrors += 1;
        console.log('      server error on', name);
      }
    } catch (error) {
      crashed += 1;
      console.log('      no answer for', name, error.message);
    }
  }
  check(`${hostile.length} hostile files all answered`, crashed === 0, JSON.stringify(statuses));
  check('none caused an internal server error', serverErrors === 0, serverErrors);
  const leftovers = await fs.readdir(path.join(root, 'data2', 'tmp'));
  check('no temporary files left behind', leftovers.length === 0, leftovers.length);
  const outside = await fs.access(path.join(root, 'escape.txt')).then(() => true, () => false);
  check('file names cannot write outside the data folder', !outside);

  // 3. Concurrency: 40 different documents, each sent 5 times at once.
  const before = engine.health().library.labels;
  started = performance.now();
  const answers = await Promise.all(Array.from({ length: 200 }, (_, i) => post(`c${i}.txt`, prose(500000 + (i % 40)))));
  report.numbers.concurrentUploadsSeconds = +((performance.now() - started) / 1000).toFixed(1);
  check('200 simultaneous uploads all succeed', answers.every((a) => a.status === 200), answers.filter((a) => a.status !== 200).length);
  check('each distinct file is registered exactly once', engine.health().library.labels - before === 40, engine.health().library.labels - before);
  check('server is still healthy', (await (await fetch(`${url}/api/health`)).json()).status === 'ok');

  // 4. Soak: scan and remove repeatedly, watching memory.
  const file = path.join(files, 'soak.png');
  const soak = async (rounds, offset) => {
    for (let i = 0; i < rounds; i += 1) {
      const pixels = Buffer.alloc(64 * 64);
      state = offset + i;
      for (let p = 0; p < pixels.length; p += 1) pixels[p] = random() * 255;
      await sharp(pixels, { raw: { width: 64, height: 64, channels: 1 } }).resize(256, 256).png().toFile(file);
      const image = await engine.scanFile(file, { filename: 'soak.png' });
      const text = await write('soak.txt', prose(700000 + offset + i, 2000));
      const doc = await engine.scanFile(text, { filename: 'soak.txt' });
      for (const result of [image, doc]) if (result.label) await engine.removeLibrary(result.label);
    }
  };
  await soak(300, 1);
  const warm = rssMb();
  await soak(1500, 1000);
  const after = rssMb();
  report.numbers.soakScans = 3600;
  report.numbers.soakMemoryGrowthMb = after - warm;
  check('memory stays level over 3,000 further scans and removals', after - warm < 80, `${warm} MB -> ${after} MB`);
  await closeServer(server);
  engine.close();

  // 5. One long recording.
  engine = await AntispamEngine.open({ dataDir: path.join(root, 'data3') });
  const long = path.join(files, 'long.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15:duration=1800', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.4:seed=3:duration=1800', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', long]);
  const base = rssMb();
  started = performance.now();
  const first = await engine.scanFile(long, { filename: 'long.mp4' });
  report.numbers.longVideoMinutes = 30;
  report.numbers.longVideoScanSeconds = Math.round((performance.now() - started) / 1000);
  report.numbers.longVideoRecords = first.scan.totalIntervals;
  report.numbers.longVideoMemoryMb = rssMb() - base;
  report.numbers.longVideoSignatureMb = +(first.scan.signature.bytes / 2 ** 20).toFixed(1);
  const cut = path.join(files, 'cut.mp4');
  await ffmpeg(['-ss', '600', '-t', '1200', '-i', long, '-c', 'copy', cut]);
  const second = await engine.scanFile(cut, { register: false });
  check('a 20-minute piece cut from a 30-minute video is rejected', second.matchedLabel === first.label, second.match?.coverage);
  engine.close();
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
}

console.log(report.numbers);
console.log(failures ? `${failures} check(s) FAILED` : 'all checks passed');
const out = flag('out', null);
if (out) await fs.writeFile(path.resolve(out), `${JSON.stringify(report, null, 2)}\n`);
process.exitCode = failures ? 1 : 0;
