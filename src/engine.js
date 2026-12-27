import fs from 'node:fs/promises';
import { existsSync, accessSync, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import {
  BINARY_ALGORITHM, ENGINE_NAME, ENGINE_VERSION, KINDS, publicDefaults, resolveConfig,
} from './config.js';
import { BooleanIndex } from './search.js';
import { encodeSignature, decodeSignature } from './binary.js';
import { createLabel, LABEL_PATTERN, kindFromLabel } from './labels.js';
import { extractContent, detectKind, supportedExtensions } from './extractors/index.js';
import { resolveFfmpegPath } from './extractors/media.js';
import { isByteMode, matchEntry } from './matcher.js';
import { INDEX_RADIUS, MATCH_RULES, ruleNotes } from './thresholds.js';
import { hex64, fromHex64 } from './fingerprint.js';
import { Store } from './store.js';
import { findYtDlp } from './ytdlp.js';
import {
  EngineError, round4, sanitizeFilename, sha256File, sha256Hex,
} from './util.js';

function validateInterval(kind, interval) {
  if (interval === undefined || interval === null || interval === '') return null;
  const value = Number(interval);
  const bad = (message) => new EngineError('INVALID_INTERVAL', message, 400);
  if (!Number.isInteger(value) || value <= 0) throw bad('interval must be a positive whole number in the unit for that file kind.');
  if (kind === 'video') {
    if (value < 200 || value > 3600000) throw bad('Video interval is in milliseconds and must be between 200 and 3600000.');
  } else if (kind === 'binary') {
    if (value < 1024 || value > 64 * 1024 * 1024) throw bad('Binary interval is a byte window and must be between 1024 and 67108864.');
  } else {
    throw bad(`The interval cannot be changed for ${kind} files.`);
  }
  return value;
}

function binaryToolStatus(binary) {
  if (!binary) return false;
  if (binary.includes('/') || binary.includes('\\')) {
    try {
      accessSync(binary, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  const result = spawnSync(binary, ['-version'], { windowsHide: true, timeout: 4000 });
  return result.status === 0;
}

const MAX_SHOWN_INTERVALS = 400;

function informativeCount(extraction) {
  return extraction.chunks.filter((c) => c.fp !== 0n).length;
}

function publicMatch(match) {
  if (!match) return null;
  const { matchedSeqs, ...rest } = match;
  return rest;
}

/** An evenly spaced sample of the picture (or other primary) records, for display. */
function publicIntervals(extraction, matchedSeqs) {
  const primary = extraction.kind === 'video' ? extraction.chunks.filter((c) => c.aux === 0n) : extraction.chunks;
  const step = Math.max(1, Math.ceil(primary.length / MAX_SHOWN_INTERVALS));
  return primary.filter((_, i) => i % step === 0).map((chunk) => ({
    seq: chunk.seq,
    offset: chunk.offset,
    span: chunk.span,
    fp: hex64(chunk.fp),
    aux: hex64(chunk.aux),
    matched: matchedSeqs.has(chunk.seq),
  }));
}

/**
 * The records an entry must keep in memory to verify a match. Phrase hashes and
 * audio landmarks live only in the index; the signature file has everything.
 */
function heldChunks(kind, meta, chunks) {
  if (kind === 'binary' || kind === 'image' || isByteMode(meta)) return chunks;
  return kind === 'video' ? chunks.filter((chunk) => chunk.aux !== 1n) : [];
}

export class AntispamEngine {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    this.entries = new Map();
    this.bySha = new Map();
    this.index = new BooleanIndex();
    this.rules = config.rules ?? MATCH_RULES;
    this.warnings = [];
    this.lockChain = Promise.resolve();
    this.tools = null;
  }

  static async open(options = {}) {
    const config = resolveConfig(options);
    await fs.mkdir(config.libraryDir, { recursive: true });
    await fs.mkdir(config.tmpDir, { recursive: true });
    const store = new Store(config.dbPath);
    const engine = new AntispamEngine(config, store);
    await engine.loadLibrary();
    return engine;
  }

  async loadLibrary() {
    this.entries = new Map();
    this.bySha = new Map();
    this.warnings = [];
    this.index = new BooleanIndex();
    for (const row of this.store.allLibraryRows()) {
      try {
        const binaryPath = path.join(this.config.libraryDir, row.binaryFile);
        const raw = await fs.readFile(binaryPath);
        const decoded = decodeSignature(raw);
        if (decoded.label !== row.label) throw new Error('label differs between database and signature binary');
        if (decoded.contentSha256 !== row.sha256) throw new Error('content hash differs between database and signature binary');
        const binarySha = sha256Hex(raw);
        if (row.binarySha256 && row.binarySha256 !== binarySha) throw new Error('signature binary checksum mismatch');
        if (row.kind !== decoded.kind) throw new Error('kind differs between database and signature binary');
        if (row.recordCount !== decoded.records.length) throw new Error('record count differs between database and signature binary');
        const kind = KINDS[row.kind] ? row.kind : kindFromLabel(row.label);
        if (!kind) throw new Error('unknown content kind');
        this.entries.set(row.label, {
          ...row,
          kind,
          globalFp: decoded.globalFp,
          chunks: decoded.records,
          binarySha256: binarySha,
        });
        this.bySha.set(row.sha256, row.label);
      } catch (error) {
        this.warnings.push(`Skipped library entry ${row.label}: ${error.message}`);
      }
    }
    this.index.clear();
    for (const entry of this.entries.values()) {
      this.index.addEntry(entry);
      entry.chunks = heldChunks(entry.kind, entry.meta, entry.chunks);
      entry.chunks = heldChunks(entry.kind, entry.meta, entry.chunks);
    }
  }

  #withLock(task) {
    const run = this.lockChain.then(task, task);
    this.lockChain = run.then(() => undefined, () => undefined);
    return run;
  }

  #toolStatus() {
    if (this.tools) return this.tools;
    const ffmpeg = resolveFfmpegPath(this.config);
    const ytDlp = findYtDlp();
    this.tools = {
      ffmpeg: { available: binaryToolStatus(ffmpeg), bundled: Boolean(ffmpeg && (ffmpeg.includes('/') || ffmpeg.includes('\\'))) },
      ytDlp: {
        available: Boolean(ytDlp),
        version: ytDlp?.version ?? null,
        local: Boolean(ytDlp?.local),
        optional: true,
      },
    };
    return this.tools;
  }

  /**
   * Totals for loaded signatures. Entries whose binary failed validation on
   * load are left out, so health, the library list, and the search index all
   * describe the same set of usable signatures.
   */
  #libraryStats() {
    const byKind = {};
    let labels = 0;
    let sourceBytes = 0;
    let intervals = 0;
    let binaryBytes = 0;
    for (const entry of this.entries.values()) {
      const bucket = byKind[entry.kind] ?? { labels: 0, sourceBytes: 0, intervals: 0, binaryBytes: 0 };
      const { recordCount } = entry;
      bucket.labels += 1;
      bucket.sourceBytes += entry.sizeBytes;
      bucket.intervals += recordCount;
      bucket.binaryBytes += entry.binaryBytes;
      byKind[entry.kind] = bucket;
      labels += 1;
      sourceBytes += entry.sizeBytes;
      intervals += recordCount;
      binaryBytes += entry.binaryBytes;
    }
    return { labels, sourceBytes, intervals, binaryBytes, byKind };
  }

  #librarySummary() {
    const stats = this.store.stats();
    return {
      ...this.#libraryStats(),
      scans: stats.scans.total,
    };
  }

  #libraryItem(row) {
    return {
      label: row.label,
      kind: row.kind,
      filename: row.filename,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      intervalValue: row.intervalValue,
      intervalUnit: row.intervalUnit,
      effectiveInterval: row.effectiveInterval,
      recordCount: row.recordCount,
      globalFp: typeof row.globalFp === 'bigint' ? hex64(row.globalFp) : row.globalFp,
      meta: row.meta,
      binary: {
        file: row.binaryFile,
        path: `library/${row.binaryFile}`,
        bytes: row.binaryBytes,
        sha256: row.binarySha256,
      },
      createdAt: row.createdAt,
    };
  }

  #evaluate(extraction, contentSha) {
    const kind = extraction.kind;
    const exactLabel = this.bySha.get(contentSha);

    if (exactLabel) {
      const entry = this.entries.get(exactLabel);
      if (entry) {
        const match = {
          label: entry.label,
          filename: entry.filename,
          kind: entry.kind,
          similarity: 1,
          coverage: 1,
          hamming: 0,
          method: 'sha256-exact',
          exact: true,
          matchedIntervals: extraction.chunks.length,
          totalIntervals: extraction.chunks.length,
          matchedSeqs: extraction.chunks.map((chunk) => chunk.seq),
          alignmentOffsetMs: null,
        };
        return { match, matchedSeqs: new Set(match.matchedSeqs), candidatesChecked: 1 };
      }
    }

    const byteMode = kind === 'binary' || isByteMode(extraction.meta);
    const hits = new Map(); // label -> [{ qIndex, ref }]
    const addHits = (qIndex, refs) => {
      for (const ref of refs) {
        if (!ref || ref.kind !== kind) continue;
        let list = hits.get(ref.label);
        if (!list) hits.set(ref.label, list = []);
        list.push({ qIndex, ref });
      }
    };

    for (let q = 0; q < extraction.chunks.length; q += 1) {
      const chunk = extraction.chunks[q];
      const landmark = kind === 'video' && chunk.aux === 1n;
      if (byteMode || kind === 'document' || kind === 'audio' || landmark) {
        addHits(q, this.index.probeExact(chunk.fp));
      } else {
        for (const fp of [chunk.fp, chunk.mirror]) if (fp) addHits(q, [...this.index.probeNear(fp)].map((id) => this.index.chunks[id]));
      }
    }

    let best = null;
    let candidatesChecked = 0;
    for (const [label, labelHits] of hits) {
      const entry = this.entries.get(label);
      if (!entry || entry.kind !== kind) continue;
      if (kind !== 'binary' && isByteMode(entry.meta) !== byteMode) continue;
      candidatesChecked += 1;
      const result = matchEntry(extraction, entry, this.rules, labelHits);
      if (!result || !result.duplicate) continue;
      const match = {
        label: entry.label,
        filename: entry.filename,
        kind: entry.kind,
        similarity: result.similarity,
        coverage: result.coverage,
        hamming: result.hamming,
        method: result.method,
        exact: false,
        matchedIntervals: result.matchedIntervals,
        totalIntervals: result.totalIntervals,
        matchedSeqs: result.matchedSeqs,
        alignmentOffsetMs: result.alignmentOffsetMs,
      };
      if (
        !best
        || match.similarity > best.similarity
        || (match.similarity === best.similarity && match.coverage > best.coverage)
        || (match.similarity === best.similarity && match.coverage === best.coverage && match.hamming < best.hamming)
      ) {
        best = match;
      }
    }

    if (!best) return { match: null, matchedSeqs: new Set(), candidatesChecked };
    return { match: best, matchedSeqs: new Set(best.matchedSeqs), candidatesChecked };
  }

  async #registerEntry({ extraction, kind, filename, sizeBytes, contentSha }) {
    const label = createLabel(kind, (candidate) => this.entries.has(candidate) || Boolean(this.store.getLibraryRow(candidate)));
    const createdAt = Date.now();
    const binary = encodeSignature({
      label,
      kind,
      createdAtMs: createdAt,
      contentSha256: contentSha,
      intervalValue: extraction.interval,
      globalFp: extraction.globalFp,
      records: extraction.chunks,
    });
    const binaryFile = `${label}.hza`;
    const binaryPath = path.join(this.config.libraryDir, binaryFile);
    const tmpPath = `${binaryPath}.tmp-${process.pid}-${Date.now()}`;
    const binarySha256 = sha256Hex(binary);

    try {
      await fs.writeFile(tmpPath, binary, { flag: 'wx' });
      await fs.rename(tmpPath, binaryPath);
    } catch (error) {
      await fs.unlink(tmpPath).catch(() => {});
      throw new EngineError('SIGNATURE_WRITE_FAILED', `Could not write signature binary: ${error.message}`, 500);
    }

    const entry = {
      label,
      kind,
      filename,
      sizeBytes,
      sha256: contentSha,
      intervalValue: extraction.interval,
      intervalUnit: extraction.intervalUnit,
      effectiveInterval: extraction.effectiveInterval,
      recordCount: extraction.chunks.length,
      globalFp: extraction.globalFp,
      meta: extraction.meta,
      binaryFile,
      binaryBytes: binary.length,
      binarySha256,
      createdAt,
      chunks: extraction.chunks,
    };

    try {
      this.store.insertLibrary(entry);
      this.entries.set(label, entry);
      this.bySha.set(contentSha, label);
      this.index.addEntry(entry);
    } catch (error) {
      await fs.unlink(binaryPath).catch(() => {});
      throw new EngineError('LIBRARY_WRITE_FAILED', `Could not register the signature: ${error.message}`, 500);
    }

    return {
      label,
      signature: {
        label,
        path: `library/${binaryFile}`,
        bytes: binary.length,
        sha256: binarySha256,
      },
    };
  }

  async #logScan(log, elapsedMs) {
    return this.store.addScan({ ...log, elapsedMs, createdAt: Date.now() });
  }

  /**
   * Scans one file. The content is always fingerprinted at intervals first,
   * then compared with the library. A matching upload is rejected and no new
   * signature is saved. An unmatched upload is registered as a new labeled
   * binary unless register is false.
   */
  async scanFile(filePath, options = {}) {
    const started = performance.now();
    const filename = sanitizeFilename(options.filename ?? path.basename(filePath));
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch (error) {
      throw new EngineError('FILE_NOT_FOUND', `Upload could not be read: ${error.message}`, 400);
    }
    if (!stat.isFile()) throw new EngineError('NOT_A_FILE', 'Upload is not a regular file.', 400);
    if (stat.size === 0) throw new EngineError('EMPTY_FILE', 'The file is empty. Upload a file with content.', 422);

    const kindHint = detectKind(filename);
    const intervalOverride = validateInterval(kindHint, options.interval);
    const register = options.register !== false;
    const contentSha = await sha256File(filePath);

    let extraction;
    try {
      extraction = await extractContent(filePath, filename, this.config, { intervalOverride });
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError('EXTRACTION_FAILED', `Could not read the file: ${error.message}`, 422);
    }

    const kind = extraction.kind;
    let audit;
    try {
      audit = await this.#withLock(async () => {
        const evaluation = this.#evaluate(extraction, contentSha);
        let label = null;
        let signature = null;
        let registered = false;
        const duplicate = Boolean(evaluation.match);

        if (duplicate) {
          label = evaluation.match.label;
        } else if (register) {
          const registration = await this.#registerEntry({
            extraction,
            kind,
            filename,
            sizeBytes: stat.size,
            contentSha,
          });
          label = registration.label;
          signature = registration.signature;
          registered = true;
        }

        const verdict = duplicate ? 'rejected' : (registered ? 'registered' : 'unique');
        const scan = {
          extractor: extraction.meta?.extractor ?? null,
          format: extraction.meta?.format ?? null,
          interval: extraction.interval,
          intervalUnit: extraction.intervalUnit,
          effectiveInterval: extraction.effectiveInterval,
          totalIntervals: extraction.chunks.length,
          informativeIntervals: informativeCount(extraction),
          globalFp: hex64(extraction.globalFp),
          contentSha256: contentSha,
          signature,
          meta: extraction.meta,
          intervals: publicIntervals(extraction, evaluation.matchedSeqs),
        };
        return {
          verdict,
          duplicate,
          registered,
          label,
          matchedLabel: duplicate ? label : null,
          kind,
          filename,
          sizeBytes: stat.size,
          match: publicMatch(evaluation.match),
          scan,
          candidatesChecked: evaluation.candidatesChecked,
          _log: {
            filename, kind, sizeBytes: stat.size, verdict, label,
            matchedLabel: duplicate ? label : null,
            similarity: evaluation.match?.similarity ?? null,
            matchedIntervals: evaluation.match?.matchedIntervals ?? null,
            totalIntervals: evaluation.match?.totalIntervals ?? null,
            method: evaluation.match?.method ?? null,
            exact: Boolean(evaluation.match?.exact),
          },
        };
      });
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError('SCAN_FAILED', `Scan failed: ${error.message}`, 500);
    }

    const { _log: log, ...result } = audit;
    const elapsedMs = Math.max(0, Math.round(performance.now() - started));
    const scanId = await this.#withLock(() => this.#logScan(log, elapsedMs));
    result.elapsedMs = elapsedMs;
    result.scanId = scanId;
    result.library = this.#librarySummary();
    return result;
  }

  async listLibrary({ kind = null, q = '' } = {}) {
    const rows = this.store.listLibraryRows({ kind, q }).filter((row) => this.entries.has(row.label));
    const stats = this.#libraryStats();
    return {
      items: rows.map((row) => this.#libraryItem(row)),
      total: rows.length,
      libraryTotal: stats.labels,
      counts: Object.fromEntries(Object.keys(KINDS).map((k) => [k, stats.byKind[k]?.labels ?? 0])),
    };
  }

  async getLibraryItem(label) {
    if (!LABEL_PATTERN.test(String(label))) return null;
    const entry = this.entries.get(label);
    if (!entry) return null;
    const item = this.#libraryItem(entry);
    return {
      ...item,
      records: decodeSignature(await fs.readFile(path.join(this.config.libraryDir, entry.binaryFile))).records.map((chunk) => ({
        seq: chunk.seq,
        offset: chunk.offset,
        span: chunk.span,
        fp: hex64(chunk.fp),
        aux: hex64(chunk.aux),
      })),
      usage: this.store.usageForLabel(label),
    };
  }

  getBinaryDescriptor(label) {
    if (!LABEL_PATTERN.test(String(label))) return null;
    const entry = this.entries.get(label);
    if (!entry) return null;
    return {
      absolutePath: path.join(this.config.libraryDir, entry.binaryFile),
      downloadName: entry.binaryFile,
      bytes: entry.binaryBytes,
    };
  }

  async removeLibrary(label) {
    return this.#withLock(async () => {
      const entry = this.entries.get(label);
      if (!entry) return false;
      const binaryPath = path.join(this.config.libraryDir, entry.binaryFile);
      this.store.deleteLibrary(label);
      this.entries.delete(label);
      if (this.bySha.get(entry.sha256) === label) this.bySha.delete(entry.sha256);
      try {
        await fs.unlink(binaryPath);
      } catch (error) {
        if (error.code !== 'ENOENT') this.warnings.push(`Signature file for ${label} could not be removed: ${error.message}`);
      }
      this.index.removeEntry(label);
      return true;
    });
  }

  async verifyLibrary() {
    const problems = [];
    let checked = 0;
    for (const [label, entry] of this.entries) {
      checked += 1;
      try {
        const raw = await fs.readFile(path.join(this.config.libraryDir, entry.binaryFile));
        const decoded = decodeSignature(raw);
        if (decoded.label !== label) problems.push(`${label}: binary label is ${decoded.label}`);
        if (decoded.contentSha256 !== entry.sha256) problems.push(`${label}: content hash mismatch`);
        if (decoded.kind !== entry.kind) problems.push(`${label}: kind mismatch`);
        if (decoded.records.length !== entry.recordCount) problems.push(`${label}: record count mismatch`);
        if (sha256Hex(raw) !== entry.binarySha256) problems.push(`${label}: binary checksum mismatch`);
        if (sha256Hex(raw) !== this.store.getLibraryRow(label)?.binarySha256) problems.push(`${label}: database checksum mismatch`);
      } catch (error) {
        problems.push(`${label}: ${error.message}`);
      }
    }
    for (const row of this.store.allLibraryRows()) {
      if (!this.entries.has(row.label)) problems.push(`${row.label}: listed in database but not loaded from its binary`);
    }
    return { ok: problems.length === 0, checked, problems, index: this.index.stats(), warnings: [...this.warnings] };
  }

  async recentScans(limit = 30) {
    return this.store.listScans(limit);
  }

  meta() {
    return {
      engine: ENGINE_NAME,
      version: ENGINE_VERSION,
      algorithm: BINARY_ALGORITHM,
      description: 'Interval fingerprinting engine. It registers a labeled binary signature for new content and rejects uploads that match an existing signature.',
      defaults: publicDefaults(this.config),
      matchRules: this.rules,
      ruleNotes: ruleNotes(this.rules),
      index: { type: 'boolean-inverted-index', bandBits: 16, bands: 4, probeRadius: INDEX_RADIUS, maxGuaranteedCandidateDistance: 15 },
      kinds: KINDS,
      supportedExtensions: supportedExtensions(),
      binaryFormat: {
        magic: 'HZAS',
        version: 1,
        headerBytes: 96,
        recordBytes: 32,
        extension: '.hza',
        fields: ['magic', 'version', 'kind', 'algorithm', 'headerSize', 'label', 'createdAt', 'contentSha256', 'interval', 'recordCount', 'globalFp', 'records[seq, offset, span, fp, aux, reserved]'],
      },
      tools: this.#toolStatus(),
      warnings: [...this.warnings],
    };
  }

  health() {
    const storeStats = this.store.stats();
    return {
      status: this.warnings.length === 0 ? 'ok' : 'degraded',
      engine: ENGINE_NAME,
      version: ENGINE_VERSION,
      time: new Date().toISOString(),
      library: this.#libraryStats(),
      scans: storeStats.scans,
      index: this.index.stats(),
      warnings: [...this.warnings],
    };
  }

  close() {
    this.store.close();
  }
}

export async function openEngine(options = {}) {
  return AntispamEngine.open(options);
}
