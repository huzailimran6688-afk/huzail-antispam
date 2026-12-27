#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AntispamEngine } from '../src/engine.js';
import { startServer, closeServer } from '../src/server.js';
import { resolveFfmpegPath } from '../src/extractors/media.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'demo-files');
const YOUTUBE_DIR = path.join(FIXTURES, 'youtube');
let derivedDir = path.join(FIXTURES, 'youtube-derived');

function parse(argv) {
  const options = { dataDir: path.join(ROOT, 'demo-data'), skipYoutube: false, resultsPath: path.join(ROOT, 'docs', 'demo-results.json'), exclude: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--data') options.dataDir = path.resolve(argv[++i]);
    else if (argv[i] === '--skip-youtube') options.skipYoutube = true;
    else if (argv[i] === '--exclude') options.exclude = argv[++i]; // skip YouTube files whose name contains this
    else if (argv[i] === '--derived') derivedDir = path.resolve(argv[++i]);
    else if (argv[i] === '--results') options.resultsPath = path.resolve(argv[++i]);
  }
  return options;
}

async function makeDerivedCopies(youtubeFiles) {
  await fsp.rm(derivedDir, { recursive: true, force: true });
  await fsp.mkdir(derivedDir, { recursive: true });
  const ffmpeg = resolveFfmpegPath();
  const derived = [];
  for (const [index, file] of youtubeFiles.entries()) {
    const base = path.basename(file, path.extname(file));
    const reencoded = path.join(derivedDir, `${base}.reencoded.mp4`);
    execFileSync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', file,
      '-vf', 'scale=320:-2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
      '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', reencoded,
    ], { windowsHide: true });
    derived.push({ source: file, file: reencoded, filename: `${base} - re-encoded.mp4`, expected: 'rejected', note: 'YouTube video, resized to 320px wide and re-encoded (different bytes)' });
    if (index === 0) {
      const exact = path.join(derivedDir, `${base}.exact-copy.mp4`);
      await fsp.copyFile(file, exact);
      derived.push({ source: file, file: exact, filename: `${base} - exact copy.mp4`, expected: 'rejected', note: 'Byte-identical copy with a different filename' });
    }
  }
  return derived;
}

/**
 * Uploads one file and waits for its verdict. Uses node:http with a long
 * timeout instead of fetch because sampling a long 4K video decodes every
 * frame and can outlast the 5 minute response-header limit built into fetch.
 */
function postScan(baseUrl, filename, body) {
  const target = new URL(`/api/scan?filename=${encodeURIComponent(filename)}`, baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length },
      timeout: 30 * 60 * 1000,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          reject(new Error(`Scan response for ${filename} was not JSON (HTTP ${response.statusCode})`));
          return;
        }
        resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, payload });
      });
    });
    request.on('timeout', () => request.destroy(new Error(`Timed out waiting for the scan of ${filename}`)));
    request.on('error', reject);
    request.end(body);
  });
}

async function main() {
  const options = parse(process.argv.slice(2));
  await fsp.rm(options.dataDir, { recursive: true, force: true });
  await fsp.mkdir(options.dataDir, { recursive: true });

  const manifest = JSON.parse(await fsp.readFile(path.join(FIXTURES, 'manifest.json'), 'utf8'));
  const plan = manifest.files.map((item) => ({
    file: path.join(FIXTURES, item.file),
    filename: path.basename(item.file),
    expected: item.expected,
    note: item.note,
  }));

  if (!options.skipYoutube) {
    let youtubeFiles = [];
    if (fs.existsSync(YOUTUBE_DIR)) {
      const entries = await fsp.readdir(YOUTUBE_DIR, { withFileTypes: true });
      youtubeFiles = entries
        .filter((entry) => entry.isFile() && !(options.exclude && entry.name.includes(options.exclude)) && /\.(mp4|mkv|webm|mov)$/iu.test(entry.name))
        .map((entry) => path.join(YOUTUBE_DIR, entry.name));
      youtubeFiles = (await Promise.all(youtubeFiles.map(async (file) => ({ file, size: (await fsp.stat(file)).size }))))
        .sort((a, b) => a.size - b.size)
        .map((item) => item.file);
    }
    if (youtubeFiles.length === 0) {
      throw new Error('No downloaded YouTube videos found. Run "npm run demo:youtube" first, or pass --skip-youtube.');
    }
    for (const file of youtubeFiles) {
      plan.push({ file, filename: path.basename(file), expected: 'registered', note: 'Downloaded from YouTube with yt-dlp' });
    }
    const derived = await makeDerivedCopies(youtubeFiles);
    for (const item of derived) plan.push(item);
  }

  const engine = await AntispamEngine.open({ dataDir: options.dataDir });
  const { server, url } = await startServer({ engine, host: '127.0.0.1', port: 0 });
  const results = [];
  let failures = 0;

  try {
    for (const item of plan) {
      const body = await fsp.readFile(item.file);
      const response = await postScan(url, item.filename, body);
      const payload = response.payload;
      if (!response.ok) throw new Error(`Scan failed for ${item.filename}: ${payload?.error?.message || response.status}`);
      const pass = payload.verdict === item.expected;
      if (!pass) failures += 1;
      results.push({
        filename: item.filename,
        sourcePath: path.relative(ROOT, item.file).replaceAll('\\', '/'),
        kind: payload.kind,
        expected: item.expected,
        verdict: payload.verdict,
        pass,
        label: payload.label,
        matchedLabel: payload.matchedLabel,
        match: payload.match,
        intervals: payload.scan.totalIntervals,
        informativeIntervals: payload.scan.informativeIntervals,
        candidatesChecked: payload.candidatesChecked,
        elapsedMs: payload.elapsedMs,
        note: item.note,
      });
      const verdict = payload.verdict.toUpperCase().padEnd(10);
      const mark = pass ? 'PASS' : 'FAIL';
      const detail = payload.match
        ? `copy of ${payload.match.label} (${(payload.match.similarity * 100).toFixed(1)}%, ${payload.match.matchedIntervals}/${payload.match.totalIntervals}, ${payload.match.method})`
        : `new ${payload.label} (${payload.scan.totalIntervals} intervals, ${payload.scan.signature.bytes}-byte binary)`;
      console.log(`${mark}  ${verdict}  ${item.filename}  ->  ${detail}  [${payload.elapsedMs} ms]`);
      if (payload.scan.meta?.warnings?.length) {
        for (const warning of payload.scan.meta.warnings) console.log(`      note: ${warning}`);
      }
    }

    const verify = await engine.verifyLibrary();
    const health = await (await fetch(`${url}/api/health`)).json();
    const library = await (await fetch(`${url}/api/library`)).json();
    const scans = await (await fetch(`${url}/api/scans?limit=200`)).json();
    const summary = {
      generatedAt: new Date().toISOString(),
      api: url,
      dataDir: path.relative(ROOT, options.dataDir),
      total: results.length,
      passed: results.length - failures,
      failed: failures,
      registered: results.filter((item) => item.verdict === 'registered').length,
      rejected: results.filter((item) => item.verdict === 'rejected').length,
      verify,
      health,
      libraryCount: library.libraryTotal,
      scanLogCount: scans.items.length,
      results,
    };
    await fsp.mkdir(path.dirname(options.resultsPath), { recursive: true });
    await fsp.writeFile(options.resultsPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`\n${summary.passed}/${summary.total} checks passed | library ${library.libraryTotal} labels | scans ${scans.items.length} | index ${health.index.postings} posting lists | verify ${verify.ok ? 'OK' : 'FAILED'}`);
    console.log(`Results written to ${path.relative(ROOT, options.resultsPath)}`);
    if (failures > 0 || !verify.ok) process.exitCode = 1;
  } finally {
    await closeServer(server);
    engine.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
