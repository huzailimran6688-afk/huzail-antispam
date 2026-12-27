import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { decodeSignature } from '../src/binary.js';
import { AntispamEngine } from '../src/engine.js';
import { EngineError } from '../src/util.js';
import {
  deterministicBytes, makeProse, sharedMedia, writeImageFixtures,
} from './helpers.js';

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

async function rejectsWith(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof EngineError, `expected EngineError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status) assert.equal(error.status, status);
    return true;
  });
}

/** Opens an engine inside a fresh temp base folder and returns paths for cleanup. */
async function openInTempBase(prefix) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(base, 'data');
  const engine = await AntispamEngine.open({ dataDir });
  return { base, dataDir, engine };
}

async function cleanupBase(base) {
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
}

describe('document scanning', () => {
  let ctx;
  let files;

  before(async () => {
    ctx = await openInTempBase('hzas-docs-');
    const filesDir = path.join(ctx.base, 'files');
    await fsp.mkdir(filesDir, { recursive: true });
    const prose = makeProse(11, 16);
    const edited = prose.replace(/\b(ledger|specimen|blueprint|almanac|crate|manifest|journal|schematic)\b/gu, (word, _match, offset) => (
      // Swap roughly one noun in nine for a synonym so the prose stays recognisable.
      offset % 9 === 0 ? 'register' : word
    ));
    assert.notEqual(edited, prose);
    const html = `<!doctype html><html><head><title>Field handbook</title><style>p { color: #333; }</style></head><body>
      <h1>Field handbook</h1>${prose.split('\n\n').map((paragraph) => `<p>${paragraph}</p>`).join('\n')}</body></html>`;
    files = {
      original: path.join(filesDir, 'handbook.txt'),
      edited: path.join(filesDir, 'handbook-edited.txt'),
      html: path.join(filesDir, 'handbook.html'),
      unique: path.join(filesDir, 'compost.txt'),
      empty: path.join(filesDir, 'empty.txt'),
      renameCopy: path.join(filesDir, 'renamed-copy.txt'),
    };
    await fsp.writeFile(files.original, prose);
    await fsp.writeFile(files.edited, edited);
    await fsp.writeFile(files.html, html);
    await fsp.writeFile(files.unique, makeProse(29, 14));
    await fsp.writeFile(files.empty, '');
    await fsp.writeFile(files.renameCopy, prose);
  });

  after(async () => {
    ctx.engine.close();
    await cleanupBase(ctx.base);
  });

  let originalLabel;
  let originalRecords;

  it('registers a new document as a labeled binary with its interval records', async () => {
    const result = await ctx.engine.scanFile(files.original, { filename: 'Field Handbook.txt' });
    assert.equal(result.verdict, 'registered');
    assert.equal(result.registered, true);
    assert.equal(result.duplicate, false);
    assert.equal(result.kind, 'document');
    assert.equal(result.filename, 'Field Handbook.txt');
    assert.equal(result.matchedLabel, null);
    assert.equal(result.match, null);
    assert.match(result.label, /^HZA-DOC-[0-9A-F]{12}$/u);
    assert.equal(result.candidatesChecked, 0);

    const { scan, library } = result;
    assert.equal(scan.extractor, 'winnow-text');
    assert.equal(scan.intervalUnit, 'words');
    assert.equal(scan.interval, 4);
    assert.equal(scan.globalFp, '0000000000000000');
    assert.equal(scan.contentSha256, sha256(await fsp.readFile(files.original)));
    assert.ok(scan.totalIntervals >= 4, `expected several windows, got ${scan.totalIntervals}`);
    assert.equal(scan.intervals.length, scan.totalIntervals);
    assert.deepEqual(scan.intervals.map((interval) => interval.seq), scan.intervals.map((_, i) => i));
    assert.ok(scan.intervals.every((interval, i, all) => i === 0 || interval.offset > all[i - 1].offset), 'phrases are in reading order');
    assert.ok(scan.intervals.every((interval) => interval.matched === false));
    assert.match(scan.intervals[0].fp, /^[0-9a-f]{16}$/u);

    // The stored binary is a real HZAS file with one 32-byte record per interval.
    const expectedBytes = 96 + 32 * scan.totalIntervals;
    assert.equal(scan.signature.label, result.label);
    assert.equal(scan.signature.path, `library/${result.label}.hza`);
    assert.equal(scan.signature.bytes, expectedBytes);
    const binaryPath = path.join(ctx.dataDir, 'library', `${result.label}.hza`);
    const raw = await fsp.readFile(binaryPath);
    assert.equal(raw.length, expectedBytes);
    assert.equal(sha256(raw), scan.signature.sha256);
    const decoded = decodeSignature(raw);
    assert.equal(decoded.label, result.label);
    assert.equal(decoded.kind, 'document');
    assert.equal(decoded.intervalValue, 4);
    assert.equal(decoded.recordCount, scan.totalIntervals);
    assert.equal(decoded.records[0].fp.toString(16).padStart(16, '0'), scan.intervals[0].fp);
    assert.equal(decoded.contentSha256, scan.contentSha256);

    assert.equal(library.labels, 1);
    assert.equal(library.intervals, scan.totalIntervals);
    assert.equal(library.scans, 1);
    originalLabel = result.label;
    originalRecords = decoded.records.length;
  });

  it('rejects lightly edited, reformatted, and byte-identical copies without storing them', async () => {
    const before = ctx.engine.health().library;

    const edited = await ctx.engine.scanFile(files.edited, { filename: 'handbook-edited.txt' });
    assert.equal(edited.verdict, 'rejected');
    assert.equal(edited.registered, false);
    assert.equal(edited.duplicate, true);
    assert.equal(edited.label, originalLabel);
    assert.equal(edited.matchedLabel, originalLabel);
    assert.equal(edited.scan.signature, null);
    assert.equal(edited.match.method, 'winnow-phrases');
    assert.equal(edited.match.exact, false);
    assert.equal(edited.match.label, originalLabel);
    assert.equal(edited.match.filename, 'Field Handbook.txt');
    assert.ok(edited.match.similarity >= 0.25 && edited.match.similarity <= 1, `similarity ${edited.match.similarity}`);
    assert.ok(edited.match.coverage >= 0.25);
    assert.ok(edited.match.matchedIntervals >= 1);
    assert.equal(edited.match.totalIntervals, edited.scan.totalIntervals);
    assert.equal(edited.scan.intervals.filter((interval) => interval.matched).length, edited.match.matchedIntervals);
    assert.ok(edited.candidatesChecked >= 1);

    const html = await ctx.engine.scanFile(files.html, { filename: 'handbook.html' });
    assert.equal(html.verdict, 'rejected');
    assert.equal(html.matchedLabel, originalLabel);
    assert.equal(html.match.method, 'winnow-phrases');
    assert.equal(html.scan.format, 'html');
    assert.equal(html.match.coverage, 1, 'markup is stripped before tokenising');

    const exact = await ctx.engine.scanFile(files.renameCopy, { filename: 'renamed-copy.txt' });
    assert.equal(exact.verdict, 'rejected');
    assert.equal(exact.matchedLabel, originalLabel);
    assert.equal(exact.match.exact, true);
    assert.equal(exact.match.method, 'sha256-exact');
    assert.equal(exact.match.similarity, 1);
    assert.equal(exact.candidatesChecked, 1);
    assert.equal(exact.match.matchedIntervals, exact.scan.totalIntervals);

    const after = ctx.engine.health().library;
    assert.equal(after.labels, before.labels);
    assert.equal(after.intervals, before.intervals);
    assert.equal(after.binaryBytes, before.binaryBytes);
    assert.equal(ctx.engine.health().scans.rejected, 3);
  });

  it('supports dry runs and registers a distinct document when registration is on', async () => {
    const dry = await ctx.engine.scanFile(files.unique, { filename: 'compost.txt', register: false });
    assert.equal(dry.verdict, 'unique');
    assert.equal(dry.registered, false);
    assert.equal(dry.duplicate, false);
    assert.equal(dry.label, null);
    assert.equal(dry.matchedLabel, null);
    assert.equal(dry.scan.signature, null);
    assert.equal(ctx.engine.health().library.labels, 1);
    assert.equal(ctx.engine.health().scans.unique, 1);

    // A second dry run must not find the first one, because nothing was stored.
    const dryAgain = await ctx.engine.scanFile(files.unique, { filename: 'compost.txt', register: false });
    assert.equal(dryAgain.verdict, 'unique');

    const registered = await ctx.engine.scanFile(files.unique, { filename: 'compost.txt' });
    assert.equal(registered.verdict, 'registered');
    assert.match(registered.label, /^HZA-DOC-[0-9A-F]{12}$/u);
    assert.notEqual(registered.label, originalLabel);
    assert.equal(ctx.engine.health().library.labels, 2);
    assert.equal(ctx.engine.health().library.intervals, originalRecords + registered.scan.totalIntervals);

    // The first document still resolves to its original label, not the newer one.
    const again = await ctx.engine.scanFile(files.edited, { filename: 'handbook-edited.txt' });
    assert.equal(again.matchedLabel, originalLabel);
  });

  it('refuses an interval for documents and reports unreadable input clearly', async () => {
    await rejectsWith(ctx.engine.scanFile(files.unique, { filename: 'compost.txt', interval: 40 }), 'INVALID_INTERVAL', 400);
    await rejectsWith(ctx.engine.scanFile(files.unique, { filename: 'compost.txt', interval: 'abc' }), 'INVALID_INTERVAL', 400);

    await rejectsWith(ctx.engine.scanFile(files.empty, { filename: 'empty.txt' }), 'EMPTY_FILE', 422);
    await rejectsWith(ctx.engine.scanFile(path.join(ctx.base, 'does-not-exist.txt'), { filename: 'missing.txt' }), 'FILE_NOT_FOUND', 400);
  });

  it('records every decision in the scan log, newest first', async () => {
    const scans = await ctx.engine.recentScans(50);
    assert.ok(scans.length >= 8);
    for (let i = 1; i < scans.length; i += 1) assert.ok(scans[i - 1].id > scans[i].id, 'scans are newest first');
    const rejected = scans.find((scan) => scan.filename === 'renamed-copy.txt');
    assert.equal(rejected.verdict, 'rejected');
    assert.equal(rejected.method, 'sha256-exact');
    assert.equal(rejected.exact, true);
    assert.equal(rejected.matchedLabel, originalLabel);
    assert.equal(typeof rejected.createdAt, 'number');
    const limited = await ctx.engine.recentScans(2);
    assert.equal(limited.length, 2);
    assert.deepEqual(limited.map((scan) => scan.id), scans.slice(0, 2).map((scan) => scan.id));
  });
});

describe('image scanning', () => {
  let ctx;
  let media;

  before(async () => {
    ctx = await openInTempBase('hzas-img-');
    media = await writeImageFixtures(path.join(ctx.base, 'files'));
  });

  after(async () => {
    ctx.engine.close();
    await cleanupBase(ctx.base);
  });

  it('registers a poster, rejects resized and recompressed copies, and registers a distinct image', async () => {
    const original = await ctx.engine.scanFile(media.original, { filename: 'poster.png' });
    assert.equal(original.verdict, 'registered');
    assert.match(original.label, /^HZA-IMG-[0-9A-F]{12}$/u);
    assert.equal(original.kind, 'image');
    assert.equal(original.scan.intervalUnit, 'views');
    assert.equal(original.scan.interval, 3);
    assert.equal(original.scan.totalIntervals, 3);
    assert.equal(original.scan.meta.width, 900);
    assert.equal(original.scan.meta.height, 620);
    assert.equal(original.scan.intervals.length, 3);

    const resized = await ctx.engine.scanFile(media.resized, { filename: 'poster-small.jpg' });
    assert.equal(resized.kind, 'image');
    assert.equal(resized.verdict, 'rejected');
    assert.equal(resized.matchedLabel, original.label);
    assert.equal(resized.match.method, 'phash-whole');
    assert.equal(resized.match.exact, false);
    assert.equal(resized.match.matchedIntervals, resized.match.totalIntervals);
    assert.ok(resized.match.similarity >= 0.8, `resized poster similarity ${resized.match.similarity}`);
    assert.equal(resized.scan.meta.format, 'jpeg');

    const recompressed = await ctx.engine.scanFile(media.recompressed, { filename: 'poster-brighter.jpg' });
    assert.equal(recompressed.verdict, 'rejected');
    assert.equal(recompressed.matchedLabel, original.label);
    assert.ok(recompressed.match.similarity >= 0.8);

    const unique = await ctx.engine.scanFile(media.unique, { filename: 'garden.png' });
    assert.equal(unique.verdict, 'registered');
    assert.match(unique.label, /^HZA-IMG-[0-9A-F]{12}$/u);
    assert.notEqual(unique.label, original.label);
    assert.equal(ctx.engine.health().library.labels, 2);
  });
});

describe('binary scanning', () => {
  let ctx;
  let files;

  before(async () => {
    ctx = await openInTempBase('hzas-bin-');
    const filesDir = path.join(ctx.base, 'files');
    await fsp.mkdir(filesDir, { recursive: true });
    const archive = deterministicBytes(7, 2 * 1024 * 1024 + 400 * 1024);
    const altered = Buffer.from(archive);
    altered[altered.length - 1] ^= 0xff;
    const rewritten = Buffer.from(archive);
    rewritten[10] ^= 0xff;
    rewritten[rewritten.length - 10] ^= 0xff;
    const small = deterministicBytes(21, 64 * 1024);
    const smallAltered = Buffer.from(small);
    smallAltered[100] ^= 0x55;
    files = {
      archive: path.join(filesDir, 'archive.bin'),
      exact: path.join(filesDir, 'archive-copy.bin'),
      altered: path.join(filesDir, 'archive-altered.bin'),
      rewritten: path.join(filesDir, 'archive-rewritten.bin'),
      small: path.join(filesDir, 'notes.dat'),
      smallAltered: path.join(filesDir, 'notes-altered.dat'),
      medium: path.join(filesDir, 'medium.bin'),
    };
    await fsp.writeFile(files.archive, archive);
    await fsp.writeFile(files.exact, archive);
    await fsp.writeFile(files.altered, altered);
    await fsp.writeFile(files.rewritten, rewritten);
    await fsp.writeFile(files.small, small);
    await fsp.writeFile(files.smallAltered, smallAltered);
    await fsp.writeFile(files.medium, deterministicBytes(33, 300 * 1024));
  });

  after(async () => {
    ctx.engine.close();
    await cleanupBase(ctx.base);
  });

  it('fingerprints unknown files in exact byte windows and rejects partially altered copies', async () => {
    const original = await ctx.engine.scanFile(files.archive, { filename: 'archive.bin' });
    assert.equal(original.verdict, 'registered');
    assert.match(original.label, /^HZA-BIN-[0-9A-F]{12}$/u);
    assert.equal(original.kind, 'binary');
    assert.equal(original.scan.extractor, 'byte-interval');
    assert.equal(original.scan.intervalUnit, 'bytes');
    assert.equal(original.scan.interval, 1024 * 1024);
    assert.equal(original.scan.effectiveInterval, 1024 * 1024);
    assert.equal(original.scan.totalIntervals, 3);

    const exact = await ctx.engine.scanFile(files.exact, { filename: 'archive-copy.bin' });
    assert.equal(exact.verdict, 'rejected');
    assert.equal(exact.match.method, 'sha256-exact');
    assert.equal(exact.match.exact, true);
    assert.equal(exact.matchedLabel, original.label);

    const altered = await ctx.engine.scanFile(files.altered, { filename: 'archive-altered.bin' });
    assert.equal(altered.verdict, 'rejected');
    assert.equal(altered.matchedLabel, original.label);
    assert.equal(altered.match.method, 'byte-window-exact');
    assert.equal(altered.match.exact, false);
    assert.equal(altered.match.matchedIntervals, 2);
    assert.equal(altered.match.totalIntervals, 3);
    assert.equal(altered.match.similarity, 0.6667);
    assert.deepEqual(altered.scan.intervals.map((interval) => interval.matched), [true, true, false]);
  });

  it('registers files whose matching byte windows fall below the coverage floor', async () => {
    const before = ctx.engine.health().library.labels;
    const rewritten = await ctx.engine.scanFile(files.rewritten, { filename: 'archive-rewritten.bin' });
    assert.equal(rewritten.verdict, 'registered', 'only 1 of 3 byte windows still matches');
    assert.match(rewritten.label, /^HZA-BIN-[0-9A-F]{12}$/u);
    assert.equal(rewritten.matchedLabel, null);
    assert.equal(ctx.engine.health().library.labels, before + 1);

    const small = await ctx.engine.scanFile(files.small, { filename: 'notes.dat' });
    assert.equal(small.verdict, 'registered');
    assert.equal(small.scan.totalIntervals, 1);
    const smallAltered = await ctx.engine.scanFile(files.smallAltered, { filename: 'notes-altered.dat' });
    assert.equal(smallAltered.scan.totalIntervals, 1);
    assert.equal(smallAltered.verdict, 'registered', 'a single altered window is not a copy');
  });

  it('honours a custom byte-window interval and validates its range', async () => {
    const custom = await ctx.engine.scanFile(files.medium, { filename: 'medium.bin', interval: 128 * 1024, register: false });
    assert.equal(custom.verdict, 'unique');
    assert.equal(custom.scan.interval, 128 * 1024);
    assert.equal(custom.scan.effectiveInterval, 128 * 1024);
    assert.equal(custom.scan.totalIntervals, 3);
    await rejectsWith(ctx.engine.scanFile(files.medium, { filename: 'medium.bin', interval: 512 }), 'INVALID_INTERVAL', 400);
  });
});

describe('audio scanning', () => {
  let ctx;
  let media;

  before(async () => {
    media = await sharedMedia();
    ctx = await openInTempBase('hzas-audio-');
  });

  after(async () => {
    ctx.engine.close();
    await cleanupBase(ctx.base);
  });

  it('registers a recording, rejects its re-encoded MP3, and registers a different recording', async () => {
    const original = await ctx.engine.scanFile(media.audioOriginal, { filename: 'field-recording.wav' });
    assert.equal(original.verdict, 'registered');
    assert.match(original.label, /^HZA-AUD-[0-9A-F]{12}$/u);
    assert.equal(original.kind, 'audio');
    assert.equal(original.scan.intervalUnit, 'pairs');
    assert.equal(original.scan.extractor, 'audio-landmarks');
    assert.ok(original.scan.totalIntervals >= 12, `expected landmarks, got ${original.scan.totalIntervals}`);
    assert.ok(original.scan.meta.durationMs >= 7000);

    const reencoded = await ctx.engine.scanFile(media.audioReencoded, { filename: 'field-recording.mp3' });
    assert.equal(reencoded.kind, 'audio');
    assert.equal(reencoded.verdict, 'rejected');
    assert.equal(reencoded.matchedLabel, original.label);
    assert.equal(reencoded.match.method, 'audio-landmarks');
    assert.equal(reencoded.match.exact, false);
    assert.ok(reencoded.match.similarity >= 0.3, `audio similarity ${reencoded.match.similarity}`);
    assert.ok(reencoded.match.matchedIntervals >= 12);
    assert.equal(reencoded.scan.meta.format, 'mp3');

    const unique = await ctx.engine.scanFile(media.audioUnique, { filename: 'other-recording.wav' });
    assert.equal(unique.verdict, 'registered');
    assert.match(unique.label, /^HZA-AUD-[0-9A-F]{12}$/u);
    assert.notEqual(unique.label, original.label);
    assert.equal(ctx.engine.health().library.labels, 2);
  });
});

describe('video scanning', () => {
  let ctx;
  let media;

  before(async () => {
    media = await sharedMedia();
    ctx = await openInTempBase('hzas-video-');
  });

  after(async () => {
    ctx.engine.close();
    await cleanupBase(ctx.base);
  });

  it('registers a clip, rejects a resized re-encode, and does not reject a different clip with a similar rhythm', async () => {
    const original = await ctx.engine.scanFile(media.videoOriginal, { filename: 'work-clip.mp4' });
    assert.equal(original.verdict, 'registered');
    assert.match(original.label, /^HZA-VID-[0-9A-F]{12}$/u);
    assert.equal(original.kind, 'video');
    assert.equal(original.scan.extractor, 'phash-video');
    assert.equal(original.scan.intervalUnit, 'ms');
    assert.equal(original.scan.interval, 1000);
    assert.equal(original.scan.meta.hasAudio, true);
    assert.equal(original.scan.meta.frameCount, 8);
    assert.equal(original.scan.totalIntervals, 16 + original.scan.meta.landmarks, 'two views per frame plus sound');

    const reencoded = await ctx.engine.scanFile(media.videoReencoded, { filename: 'work-clip-reencoded.mp4' });
    assert.equal(reencoded.kind, 'video');
    assert.equal(reencoded.verdict, 'rejected');
    assert.equal(reencoded.matchedLabel, original.label);
    assert.equal(reencoded.match.method, 'frame+audio');
    assert.equal(reencoded.match.exact, false);
    assert.ok(reencoded.match.similarity >= 0.6, `video similarity ${reencoded.match.similarity}`);
    assert.ok(reencoded.match.matchedIntervals >= 3);

    const unique = await ctx.engine.scanFile(media.videoUnique, { filename: 'other-clip.mp4' });
    assert.equal(unique.kind, 'video');
    assert.equal(unique.verdict, 'registered', 'unrelated frames must not be rejected on audio rhythm alone');
    assert.match(unique.label, /^HZA-VID-[0-9A-F]{12}$/u);
    assert.notEqual(unique.label, original.label);
    assert.equal(ctx.engine.health().library.labels, 2);
  });
});

describe('library management, verification, and persistence', () => {
  it('lists, filters, searches, downloads, removes, and re-registers after removal', async () => {
    const ctx = await openInTempBase('hzas-mgmt-');
    try {
      const docPath = path.join(ctx.base, 'notes.txt');
      const docText = makeProse(41, 12);
      await fsp.writeFile(docPath, docText);
      const images = await writeImageFixtures(path.join(ctx.base, 'images'));

      const doc = await ctx.engine.scanFile(docPath, { filename: 'Tool notes.txt' });
      const image = await ctx.engine.scanFile(images.unique, { filename: 'Garden day.png' });
      assert.equal(doc.verdict, 'registered');
      assert.equal(image.verdict, 'registered');

      // Reproduce the document through a rename so it shows up as rejected.
      const copyPath = path.join(ctx.base, 'notes-renamed.txt');
      await fsp.writeFile(copyPath, docText);
      const copy = await ctx.engine.scanFile(copyPath, { filename: 'notes-renamed.txt' });
      assert.equal(copy.verdict, 'rejected');

      const all = await ctx.engine.listLibrary();
      assert.equal(all.libraryTotal, 2);
      assert.equal(all.total, 2);
      assert.equal(all.counts.document, 1);
      assert.equal(all.counts.image, 1);
      assert.equal(all.counts.video, 0);
      assert.equal(all.counts.audio, 0);
      assert.equal(all.counts.binary, 0);
      assert.deepEqual(all.items.map((item) => item.label).sort(), [doc.label, image.label].sort());
      const listed = all.items.find((item) => item.label === doc.label);
      assert.equal(listed.filename, 'Tool notes.txt');
      assert.equal(listed.kind, 'document');
      assert.equal(listed.intervalUnit, 'words');
      assert.equal(listed.binary.file, `${doc.label}.hza`);
      assert.equal(listed.binary.path, `library/${doc.label}.hza`);
      assert.equal(listed.binary.bytes, doc.scan.signature.bytes);
      assert.equal(listed.binary.sha256, doc.scan.signature.sha256);
      assert.equal(listed.meta.shingleWords, 4);

      const docsOnly = await ctx.engine.listLibrary({ kind: 'document' });
      assert.deepEqual(docsOnly.items.map((item) => item.label), [doc.label]);
      assert.equal(docsOnly.libraryTotal, 2);
      assert.equal(docsOnly.total, 1);
      const byName = await ctx.engine.listLibrary({ q: 'garden' });
      assert.deepEqual(byName.items.map((item) => item.label), [image.label]);
      const byLabel = await ctx.engine.listLibrary({ q: doc.label.slice(0, 12) });
      assert.deepEqual(byLabel.items.map((item) => item.label), [doc.label]);
      const byKindAndText = await ctx.engine.listLibrary({ kind: 'document', q: 'garden' });
      assert.equal(byKindAndText.total, 0);
      const wildcard = await ctx.engine.listLibrary({ q: '%' });
      assert.equal(wildcard.total, 0, 'LIKE wildcards are treated as literal text');

      const detail = await ctx.engine.getLibraryItem(doc.label);
      assert.equal(detail.label, doc.label);
      assert.equal(detail.records.length, doc.scan.totalIntervals);
      assert.equal(detail.records[0].fp, doc.scan.intervals[0].fp);
      assert.equal(detail.records[0].aux, '0000000000000000');
      assert.equal(detail.usage.rejections, 1);
      assert.equal(typeof detail.usage.lastRejectedAt, 'number');
      assert.equal(await ctx.engine.getLibraryItem('HZA-DOC-000000000000'), null);
      assert.equal(await ctx.engine.getLibraryItem('../../etc/passwd'), null);

      const descriptor = ctx.engine.getBinaryDescriptor(doc.label);
      assert.equal(descriptor.downloadName, `${doc.label}.hza`);
      assert.equal(descriptor.bytes, doc.scan.signature.bytes);
      const stored = await fsp.readFile(descriptor.absolutePath);
      assert.equal(stored.length, doc.scan.signature.bytes);
      assert.equal(decodeSignature(stored).label, doc.label);
      assert.equal(ctx.engine.getBinaryDescriptor('HZA-DOC-000000000000'), null);

      const verified = await ctx.engine.verifyLibrary();
      assert.equal(verified.ok, true);
      assert.equal(verified.checked, 2);
      assert.deepEqual(verified.problems, []);

      // Removing a signature deletes its binary and frees the content to be registered again.
      assert.equal(await ctx.engine.removeLibrary('HZA-DOC-000000000000'), false);
      assert.equal(await ctx.engine.removeLibrary(doc.label), true);
      assert.equal(await ctx.engine.removeLibrary(doc.label), false);
      await assert.rejects(fsp.access(descriptor.absolutePath));
      assert.equal(await ctx.engine.getLibraryItem(doc.label), null);
      assert.equal(ctx.engine.getBinaryDescriptor(doc.label), null);
      assert.equal(ctx.engine.health().library.labels, 1);
      assert.equal((await ctx.engine.listLibrary({ kind: 'document' })).total, 0);
      assert.equal((await ctx.engine.verifyLibrary()).ok, true);

      const again = await ctx.engine.scanFile(copyPath, { filename: 'notes-renamed.txt' });
      assert.equal(again.verdict, 'registered', 'after removal the same content registers as new');
      assert.match(again.label, /^HZA-DOC-[0-9A-F]{12}$/u);
      assert.notEqual(again.label, doc.label);
      assert.equal(ctx.engine.health().library.labels, 2);
      assert.equal(ctx.engine.index.slotOf.has(doc.label), false, 'old index entries are gone');
      assert.equal(ctx.engine.health().index.chunksIndexed, image.scan.totalIntervals + again.scan.totalIntervals);
    } finally {
      ctx.engine.close();
      await cleanupBase(ctx.base);
    }
  });

  it('reloads signatures from disk after a restart and rejects copies against them', async () => {
    const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'hzas-restart-'));
    const dataDir = path.join(base, 'data');
    const docPath = path.join(base, 'plan.txt');
    await fsp.writeFile(docPath, makeProse(53, 12));
    try {
      const first = await AntispamEngine.open({ dataDir });
      const registered = await first.scanFile(docPath, { filename: 'plan.txt' });
      assert.equal(registered.verdict, 'registered');
      first.close();

      const second = await AntispamEngine.open({ dataDir });
      try {
        assert.equal(second.health().status, 'ok');
        assert.equal(second.health().library.labels, 1);
        assert.equal(second.health().library.intervals, registered.scan.totalIntervals);
        assert.equal(second.health().index.chunksIndexed, registered.scan.totalIntervals);
        const copy = await second.scanFile(docPath, { filename: 'plan-renamed.txt' });
        assert.equal(copy.verdict, 'rejected');
        assert.equal(copy.matchedLabel, registered.label);
        assert.equal(copy.match.method, 'sha256-exact');
        assert.equal((await second.verifyLibrary()).ok, true);
        assert.equal((await second.recentScans(10)).length, 2);
      } finally {
        second.close();
      }
    } finally {
      await cleanupBase(base);
    }
  });

  it('quarantines tampered binaries on load and reports the library as degraded', async () => {
    const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'hzas-tamper-'));
    const dataDir = path.join(base, 'data');
    const docPath = path.join(base, 'memo.txt');
    await fsp.writeFile(docPath, makeProse(67, 10));
    try {
      const first = await AntispamEngine.open({ dataDir });
      const good = await first.scanFile(docPath, { filename: 'memo.txt' });
      const goodBinary = path.join(dataDir, 'library', `${good.label}.hza`);
      const saved = await fsp.readFile(goodBinary);
      first.close();

      // Flip one byte inside the stored fingerprint records, leaving the header valid.
      const tampered = Buffer.from(saved);
      tampered[tampered.length - 8] ^= 0x01;
      await fsp.writeFile(goodBinary, tampered);

      const second = await AntispamEngine.open({ dataDir });
      try {
        const health = second.health();
        assert.equal(health.status, 'degraded');
        assert.equal(health.warnings.length, 1);
        assert.match(health.warnings[0], /Skipped library entry HZA-DOC-/u);
        assert.equal(health.library.labels, 0);
        assert.equal(health.index.chunksIndexed, 0);
        const verification = await second.verifyLibrary();
        assert.equal(verification.ok, false);
        assert.ok(verification.problems.some((problem) => problem.includes('not loaded from its binary')));
        assert.deepEqual(second.meta().warnings, health.warnings);

        // With the bad entry out of the index, the same content registers cleanly again.
        const retry = await second.scanFile(docPath, { filename: 'memo.txt' });
        assert.equal(retry.verdict, 'registered');
        assert.notEqual(retry.label, good.label);
        assert.equal(second.health().status, 'degraded', 'the warning stays until the server restarts');
      } finally {
        second.close();
      }

      // Restoring the original binary brings the first entry back on the next start.
      await fsp.writeFile(goodBinary, saved);
      const third = await AntispamEngine.open({ dataDir });
      try {
        assert.equal(third.health().status, 'ok');
        assert.equal(third.health().library.labels, 2);
        assert.equal((await third.verifyLibrary()).ok, true);
      } finally {
        third.close();
      }
    } finally {
      await cleanupBase(base);
    }
  });

  it('serialises concurrent scans so identical new uploads register only once', async () => {
    const ctx = await openInTempBase('hzas-race-');
    try {
      const files = [];
      for (let i = 0; i < 5; i += 1) {
        const file = path.join(ctx.base, `copy-${i}.txt`);
        await fsp.writeFile(file, makeProse(79, 12));
        files.push(file);
      }
      const results = await Promise.all(files.map((file, i) => ctx.engine.scanFile(file, { filename: `copy-${i}.txt` })));
      const registered = results.filter((result) => result.verdict === 'registered');
      const rejected = results.filter((result) => result.verdict === 'rejected');
      assert.equal(registered.length, 1);
      assert.equal(rejected.length, 4);
      assert.ok(rejected.every((result) => result.matchedLabel === registered[0].label));
      assert.equal(ctx.engine.health().library.labels, 1);
      assert.equal(ctx.engine.health().scans.total, 5);
      assert.equal(ctx.engine.health().index.chunksIndexed, registered[0].scan.totalIntervals);
      const libraryFiles = await fsp.readdir(path.join(ctx.dataDir, 'library'));
      assert.equal(libraryFiles.length, 1);
      assert.equal(
        sha256(await fsp.readFile(path.join(ctx.dataDir, 'library', libraryFiles[0]))),
        registered[0].scan.signature.sha256,
      );
    } finally {
      ctx.engine.close();
      await cleanupBase(ctx.base);
    }
  });
});
