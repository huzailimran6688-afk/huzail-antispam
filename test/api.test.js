import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { decodeSignature } from '../src/binary.js';
import { AntispamEngine } from '../src/engine.js';
import { closeServer, startServer } from '../src/server.js';
import { makeProse } from './helpers.js';

async function cleanupBase(base) {
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
}

function postScan(baseUrl, filename, body, params = {}) {
  const query = new URLSearchParams();
  if (filename !== null) query.set('filename', filename);
  for (const [key, value] of Object.entries(params)) query.set(key, String(value));
  const headers = { 'Content-Type': 'application/octet-stream', ...(params.headers ?? {}) };
  delete params.headers;
  return fetch(`${baseUrl}/api/scan?${query.toString()}`, { method: 'POST', headers, body });
}

describe('HTTP API', () => {
  let base;
  let dataDir;
  let engine;
  let server;
  let url;
  let guideLabel;
  let guideText;

  before(async () => {
    base = await fsp.mkdtemp(path.join(os.tmpdir(), 'hzas-api-'));
    dataDir = path.join(base, 'data');
    engine = await AntispamEngine.open({ dataDir });
    ({ server, url } = await startServer({ engine, host: '127.0.0.1', port: 0 }));
    guideText = makeProse(101, 14);
  });

  after(async () => {
    await closeServer(server);
    engine.close();
    await cleanupBase(base);
  });

  it('reports health and engine metadata', async () => {
    const healthResponse = await fetch(`${url}/api/health`);
    assert.equal(healthResponse.status, 200);
    assert.match(healthResponse.headers.get('content-type'), /application\/json/u);
    const health = await healthResponse.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.engine, 'Huzail Antispam');
    assert.equal(health.library.labels, 0);
    assert.equal(health.library.intervals, 0);
    assert.deepEqual(health.scans, { registered: 0, rejected: 0, unique: 0, total: 0 });
    assert.deepEqual(health.index, { chunksIndexed: 0, postings: 0 });
    assert.deepEqual(health.warnings, []);

    const meta = await (await fetch(`${url}/api/meta`)).json();
    assert.equal(meta.app, 'Huzail Antispam');
    assert.equal(meta.defaults.videoIntervalMs, 1000);
    assert.equal(meta.defaults.binaryChunkBytes, 1024 * 1024);
    assert.equal(meta.defaults.maxUploadBytes, 512 * 1024 * 1024);
    assert.equal(meta.matchRules.version, 2);
    assert.deepEqual(Object.keys(meta.ruleNotes).sort(), ['audio', 'binary', 'document', 'image', 'video']);
    assert.equal(meta.binaryFormat.magic, 'HZAS');
    assert.equal(meta.binaryFormat.version, 1);
    assert.equal(meta.binaryFormat.headerBytes, 96);
    assert.equal(meta.binaryFormat.recordBytes, 32);
    assert.equal(meta.binaryFormat.extension, '.hza');
    assert.equal(meta.index.type, 'boolean-inverted-index');
    assert.equal(meta.index.probeRadius, 3);
    assert.equal(meta.index.maxGuaranteedCandidateDistance, 15);
    assert.equal(meta.tools.ffmpeg.available, true);
    assert.equal(typeof meta.tools.ytDlp.available, 'boolean');
    assert.ok(meta.supportedExtensions.document.includes('.pdf'));
    assert.ok(meta.supportedExtensions.video.includes('.mp4'));
  });

  it('registers, rejects, and dry-runs raw uploads', async () => {
    const created = await postScan(url, 'api-guide.txt', guideText);
    assert.equal(created.status, 200);
    const first = await created.json();
    assert.equal(first.verdict, 'registered');
    assert.equal(first.kind, 'document');
    assert.equal(first.filename, 'api-guide.txt');
    assert.match(first.label, /^HZA-DOC-[0-9A-F]{12}$/u);
    assert.equal(first.matchedLabel, null);
    assert.equal(first.match, null);
    assert.equal(first.scan.signature.label, first.label);
    assert.equal(first.scan.signature.bytes, 96 + 32 * first.scan.totalIntervals);
    assert.equal(first.library.labels, 1);
    assert.equal(first.library.intervals, first.scan.totalIntervals);
    assert.equal(first.library.scans, 1);
    assert.equal(typeof first.scanId, 'number');
    assert.equal(typeof first.elapsedMs, 'number');
    guideLabel = first.label;

    const editedText = guideText.replace(/\b(ledger|specimen|blueprint|almanac|crate|manifest|journal|schematic)\b/gu, (word, _m, offset) => (offset % 11 === 0 ? 'register' : word));
    const rejected = await (await postScan(url, 'api-guide-copy.txt', editedText)).json();
    assert.equal(rejected.verdict, 'rejected');
    assert.equal(rejected.matchedLabel, guideLabel);
    assert.equal(rejected.match.method, 'winnow-phrases');
    assert.equal(rejected.scan.signature, null);
    assert.equal(rejected.library.labels, 1);

    const otherText = makeProse(202, 12);
    const dry = await (await postScan(url, 'api-other.txt', otherText, { register: 'false' })).json();
    assert.equal(dry.verdict, 'unique');
    assert.equal(dry.label, null);
    assert.equal(dry.scan.signature, null);
    assert.equal(dry.library.labels, 1);

    const stored = await (await postScan(url, 'api-other.txt', otherText)).json();
    assert.equal(stored.verdict, 'registered');
    assert.match(stored.label, /^HZA-DOC-[0-9A-F]{12}$/u);
    assert.notEqual(stored.label, guideLabel);
    assert.equal(stored.library.labels, 2);

    // register=0 and register=no are accepted as false too.
    for (const flag of ['0', 'no', 'FALSE']) {
      const response = await postScan(url, 'dry-run.txt', otherText, { register: flag });
      assert.equal((await response.json()).verdict, 'rejected', 'already stored content is still rejected on a dry run');
    }

    // x-file-name header carries a URI-encoded name when ?filename= is absent.
    const headerResponse = await fetch(`${url}/api/scan?register=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('café notes.txt') },
      body: makeProse(303, 10),
    });
    assert.equal(headerResponse.status, 200);
    const headerResult = await headerResponse.json();
    assert.equal(headerResult.filename, 'café notes.txt');
    assert.equal(headerResult.verdict, 'unique');

    const scans = await (await fetch(`${url}/api/scans?limit=3`)).json();
    assert.equal(scans.items.length, 3);
    assert.equal(scans.items[0].filename, 'café notes.txt');
    assert.equal(scans.items[0].verdict, 'unique');
    assert.ok(scans.items[0].id > scans.items[1].id);
    const allScans = await (await fetch(`${url}/api/scans?limit=200`)).json();
    assert.equal(allScans.items.length, 8);
    const copyLog = allScans.items.find((item) => item.filename === 'api-guide-copy.txt');
    assert.equal(copyLog.exact, false);
    assert.equal(copyLog.matchedLabel, guideLabel);
  });

  it('returns clear errors for bad uploads and cleans up temporary files', async () => {
    const noName = await postScan(url, null, 'hello');
    assert.equal(noName.status, 400);
    assert.equal((await noName.json()).error.code, 'FILENAME_REQUIRED');

    const empty = await postScan(url, 'empty.txt', Buffer.alloc(0));
    assert.equal(empty.status, 422);
    assert.equal((await empty.json()).error.code, 'EMPTY_FILE');

    const badInterval = await postScan(url, 'guide.txt', 'some words here', { interval: 3 });
    assert.equal(badInterval.status, 400);
    const badPayload = await badInterval.json();
    assert.equal(badPayload.error.code, 'INVALID_INTERVAL');
    assert.match(badPayload.error.message, /cannot be changed/u);

    const badIntervalText = await postScan(url, 'guide.txt', 'some words here', { interval: 'wide' });
    assert.equal(badIntervalText.status, 400);
    assert.equal((await badIntervalText.json()).error.code, 'INVALID_INTERVAL');

    const tmpFiles = await fsp.readdir(path.join(dataDir, 'tmp'));
    assert.deepEqual(tmpFiles, [], 'upload temp files are removed after success and failure');

    const unknownApi = await fetch(`${url}/api/nope`);
    assert.equal(unknownApi.status, 404);
    assert.equal((await unknownApi.json()).error.code, 'NOT_FOUND');
  });

  it('serves library listings, details, binary downloads, and deletes', async () => {
    const list = await (await fetch(`${url}/api/library`)).json();
    assert.equal(list.libraryTotal, 2);
    assert.equal(list.total, 2);
    assert.equal(list.counts.document, 2);
    assert.equal(list.counts.image, 0);
    assert.equal(list.items.length, 2);
    assert.ok(list.items.some((item) => item.label === guideLabel));
    const listed = list.items.find((item) => item.label === guideLabel);
    assert.equal(listed.filename, 'api-guide.txt');
    assert.equal(listed.intervalUnit, 'words');
    assert.equal(listed.binary.file, `${guideLabel}.hza`);
    assert.equal(listed.binary.path, `library/${guideLabel}.hza`);
    assert.match(listed.binary.sha256, /^[0-9a-f]{64}$/u);

    const filtered = await (await fetch(`${url}/api/library?kind=document&q=guide`)).json();
    assert.deepEqual(filtered.items.map((item) => item.label), [guideLabel]);
    assert.equal(filtered.total, 1);
    assert.equal(filtered.libraryTotal, 2);

    const none = await (await fetch(`${url}/api/library?kind=image`)).json();
    assert.equal(none.total, 0);
    assert.equal(none.items.length, 0);
    assert.equal(none.libraryTotal, 2);

    const invalidKind = await fetch(`${url}/api/library?kind=spreadsheet`);
    assert.equal(invalidKind.status, 400);
    assert.equal((await invalidKind.json()).error.code, 'INVALID_KIND');

    const detailResponse = await fetch(`${url}/api/library/${guideLabel}`);
    assert.equal(detailResponse.status, 200);
    const detail = await detailResponse.json();
    assert.equal(detail.label, guideLabel);
    assert.equal(detail.records.length, detail.recordCount);
    assert.match(detail.records[0].fp, /^[0-9a-f]{16}$/u);
    assert.equal(detail.usage.rejections, 1);
    assert.equal(detail.binary.file, `${guideLabel}.hza`);

    const missingDetail = await fetch(`${url}/api/library/HZA-DOC-000000000000`);
    assert.equal(missingDetail.status, 404);
    assert.equal((await missingDetail.json()).error.code, 'LABEL_NOT_FOUND');
    const malformed = await fetch(`${url}/api/library/not-a-label`);
    assert.equal(malformed.status, 404);

    const binaryResponse = await fetch(`${url}/api/library/${guideLabel}/binary`);
    assert.equal(binaryResponse.status, 200);
    assert.equal(binaryResponse.headers.get('content-type'), 'application/octet-stream');
    assert.equal(binaryResponse.headers.get('content-disposition'), `attachment; filename="${guideLabel}.hza"`);
    const bytes = Buffer.from(await binaryResponse.arrayBuffer());
    assert.equal(bytes.length, detail.binary.bytes);
    const decoded = decodeSignature(bytes);
    assert.equal(decoded.label, guideLabel);
    assert.equal(decoded.records.length, detail.recordCount);
    const missingBinary = await fetch(`${url}/api/library/HZA-DOC-000000000000/binary`);
    assert.equal(missingBinary.status, 404);

    const removed = await fetch(`${url}/api/library/${guideLabel}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const removal = await removed.json();
    assert.equal(removal.removed, true);
    assert.equal(removal.label, guideLabel);
    assert.equal(removal.library.labels, 1);

    assert.equal((await fetch(`${url}/api/library/${guideLabel}`)).status, 404);
    assert.equal((await fetch(`${url}/api/library/${guideLabel}/binary`)).status, 404);
    const secondDelete = await fetch(`${url}/api/library/${guideLabel}`, { method: 'DELETE' });
    assert.equal(secondDelete.status, 404);
    assert.equal((await secondDelete.json()).error.code, 'LABEL_NOT_FOUND');
    assert.deepEqual((await engine.verifyLibrary()).ok, true);

    // With the signature gone, the original guide registers under a fresh label.
    const again = await (await postScan(url, 'api-guide.txt', guideText)).json();
    assert.equal(again.verdict, 'registered');
    assert.notEqual(again.label, guideLabel);
    assert.equal(again.library.labels, 2);
  });

  it('serves the frontend with a strict CSP and no inline scripts', async () => {
    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/u);
    const csp = page.headers.get('content-security-policy');
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(csp.includes("style-src 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(!csp.includes("'unsafe-inline'"), 'no inline script or style allowance');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    const html = await page.text();
    assert.ok(html.includes('id="view"'));
    assert.ok(html.includes('src="/app.js"'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/iu.test(html), false, 'every script tag loads a file');
    assert.equal(/\sstyle="/iu.test(html), false, 'no inline style attributes in the page shell');
    assert.equal(/https?:\/\//u.test(html), false, 'no external URLs in the page shell');

    const assets = ['/app.js', '/theme.js', '/api.js', '/ui.js', '/detail.js', '/views/scan.js', '/views/library.js', '/views/activity.js', '/views/engine.js', '/styles.css', '/scan.css', '/data.css', '/engine.css', '/responsive.css', '/fonts/fraunces-latin-full-normal.woff2', '/fonts/instrument-sans-latin-wght-normal.woff2', '/fonts/ibm-plex-mono-latin-400-normal.woff2'];
    for (const asset of assets) {
      const response = await fetch(`${url}${asset}`);
      assert.equal(response.status, 200, `${asset} should be served`);
      assert.ok(Number(response.headers.get('content-length')) > 0, `${asset} should not be empty`);
    }
    const css = await (await fetch(`${url}/styles.css`)).text();
    assert.equal(/https?:\/\//u.test(css), false, 'no external URLs in the stylesheet');
    assert.equal(/@import/u.test(css), false, 'no stylesheet imports');

    const missing = await fetch(`${url}/no-such-page`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /text\/plain/u);
  });
});

describe('upload size limit', () => {
  it('rejects uploads above the configured limit before touching the library', async () => {
    const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'hzas-limit-'));
    const engine = await AntispamEngine.open({ dataDir: path.join(base, 'data'), maxUploadBytes: 2048 });
    const { server, url } = await startServer({ engine, host: '127.0.0.1', port: 0 });
    try {
      const tooBig = await fetch(`${url}/api/scan?filename=big.bin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.alloc(8192, 7),
      });
      assert.equal(tooBig.status, 413);
      const payload = await tooBig.json();
      assert.equal(payload.error.code, 'UPLOAD_TOO_LARGE');
      assert.match(payload.error.message, /limit/iu);
      assert.equal(engine.health().library.labels, 0);
      assert.equal((await engine.recentScans(10)).length, 0);
      assert.deepEqual(await fsp.readdir(path.join(base, 'data', 'tmp')), []);

      // A streamed body without a matching content-length is stopped mid-flight too.
      const stream = new ReadableStream({
        start(controller) {
          for (let i = 0; i < 8; i += 1) controller.enqueue(new Uint8Array(1024).fill(3));
          controller.close();
        },
      });
      const chunked = await fetch(`${url}/api/scan?filename=stream.bin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: stream,
        duplex: 'half',
      });
      assert.equal(chunked.status, 413);
      assert.equal(engine.health().library.labels, 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(await fsp.readdir(path.join(base, 'data', 'tmp')), []);

      // A file under the limit still scans and registers normally.
      const small = await postScan(url, 'small.txt', 'A short note that fits under the two kilobyte limit for this test.');
      assert.equal(small.status, 200);
      const result = await small.json();
      assert.equal(result.verdict, 'registered');
      assert.equal(result.kind, 'document');
      assert.equal(engine.health().library.labels, 1);
    } finally {
      await closeServer(server);
      engine.close();
      await cleanupBase(base);
    }
  });
});
