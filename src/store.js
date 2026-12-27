import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS library (
  label TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  interval_value INTEGER NOT NULL,
  interval_unit TEXT NOT NULL,
  effective_interval INTEGER NOT NULL,
  record_count INTEGER NOT NULL,
  global_fp TEXT NOT NULL DEFAULT '0000000000000000',
  meta_json TEXT NOT NULL DEFAULT '{}',
  binary_file TEXT NOT NULL,
  binary_bytes INTEGER NOT NULL,
  binary_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_library_sha ON library(sha256);
CREATE INDEX IF NOT EXISTS idx_library_kind ON library(kind);
CREATE INDEX IF NOT EXISTS idx_library_created ON library(created_at DESC);

CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  kind TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  verdict TEXT NOT NULL,
  label TEXT,
  matched_label TEXT,
  similarity REAL,
  matched_intervals INTEGER,
  total_intervals INTEGER,
  method TEXT,
  exact INTEGER NOT NULL DEFAULT 0,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scans_created ON scans(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_scans_matched ON scans(matched_label);
PRAGMA user_version = 1;
`;

function escapeLike(value) {
  return value.replace(/[\\%_]/gu, '\\$&');
}

function mapLibraryRow(row) {
  if (!row) return null;
  let meta = {};
  try {
    meta = JSON.parse(row.meta_json || '{}');
  } catch {
    meta = {};
  }
  return {
    label: row.label,
    kind: row.kind,
    filename: row.filename,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    intervalValue: Number(row.interval_value),
    intervalUnit: row.interval_unit,
    effectiveInterval: Number(row.effective_interval),
    recordCount: Number(row.record_count),
    globalFp: row.global_fp,
    meta,
    binaryFile: row.binary_file,
    binaryBytes: Number(row.binary_bytes),
    binarySha256: row.binary_sha256,
    createdAt: Number(row.created_at),
  };
}

function mapScanRow(row) {
  return {
    id: Number(row.id),
    filename: row.filename,
    kind: row.kind,
    sizeBytes: Number(row.size_bytes),
    verdict: row.verdict,
    label: row.label,
    matchedLabel: row.matched_label,
    similarity: row.similarity === null ? null : Number(row.similarity),
    matchedIntervals: row.matched_intervals === null ? null : Number(row.matched_intervals),
    totalIntervals: row.total_intervals === null ? null : Number(row.total_intervals),
    method: row.method,
    exact: Boolean(row.exact),
    elapsedMs: Number(row.elapsed_ms),
    createdAt: Number(row.created_at),
  };
}

export class Store {
  constructor(dbPath) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.statements = {
      insertLibrary: this.db.prepare(`
        INSERT INTO library (
          label, kind, filename, size_bytes, sha256, interval_value, interval_unit,
          effective_interval, record_count, global_fp, meta_json, binary_file,
          binary_bytes, binary_sha256, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      getLibrary: this.db.prepare('SELECT * FROM library WHERE label = ?'),
      deleteLibrary: this.db.prepare('DELETE FROM library WHERE label = ?'),
      allLibrary: this.db.prepare('SELECT * FROM library ORDER BY created_at DESC, label ASC'),
      insertScan: this.db.prepare(`
        INSERT INTO scans (
          filename, kind, size_bytes, verdict, label, matched_label, similarity,
          matched_intervals, total_intervals, method, exact, elapsed_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      listScans: this.db.prepare('SELECT * FROM scans ORDER BY id DESC LIMIT ?'),
      usage: this.db.prepare(`
        SELECT COUNT(*) AS rejections, MAX(created_at) AS last_rejected_at
        FROM scans WHERE verdict = 'rejected' AND matched_label = ?
      `),
    };
  }

  insertLibrary(entry) {
    const globalFp = typeof entry.globalFp === 'bigint'
      ? BigInt.asUintN(64, entry.globalFp).toString(16).padStart(16, '0')
      : String(entry.globalFp ?? '0000000000000000');
    this.statements.insertLibrary.run(
      entry.label,
      entry.kind,
      entry.filename,
      entry.sizeBytes,
      entry.sha256,
      entry.intervalValue,
      entry.intervalUnit,
      entry.effectiveInterval,
      entry.recordCount,
      globalFp,
      JSON.stringify(entry.meta ?? {}),
      entry.binaryFile,
      entry.binaryBytes,
      entry.binarySha256,
      entry.createdAt,
    );
  }

  getLibraryRow(label) {
    return mapLibraryRow(this.statements.getLibrary.get(label));
  }

  allLibraryRows() {
    return this.statements.allLibrary.all().map(mapLibraryRow);
  }

  listLibraryRows({ kind = null, q = '' } = {}) {
    const where = [];
    const params = [];
    if (kind && kind !== 'all') {
      where.push('kind = ?');
      params.push(kind);
    }
    const search = String(q ?? '').trim();
    if (search) {
      where.push("(label LIKE ? ESCAPE '\\' OR filename LIKE ? ESCAPE '\\')");
      const pattern = `%${escapeLike(search)}%`;
      params.push(pattern, pattern);
    }
    const sql = `SELECT * FROM library ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, label ASC`;
    return this.db.prepare(sql).all(...params).map(mapLibraryRow);
  }

  deleteLibrary(label) {
    return this.statements.deleteLibrary.run(label).changes > 0;
  }

  addScan(scan) {
    const result = this.statements.insertScan.run(
      scan.filename,
      scan.kind,
      scan.sizeBytes,
      scan.verdict,
      scan.label ?? null,
      scan.matchedLabel ?? null,
      scan.similarity ?? null,
      scan.matchedIntervals ?? null,
      scan.totalIntervals ?? null,
      scan.method ?? null,
      scan.exact ? 1 : 0,
      scan.elapsedMs,
      scan.createdAt,
    );
    return Number(result.lastInsertRowid);
  }

  listScans(limit = 30) {
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 30, 1), 200);
    return this.statements.listScans.all(safeLimit).map(mapScanRow);
  }

  usageForLabel(label) {
    const row = this.statements.usage.get(label);
    return {
      rejections: Number(row?.rejections ?? 0),
      lastRejectedAt: row?.last_rejected_at == null ? null : Number(row.last_rejected_at),
    };
  }

  stats() {
    const kindRows = this.db.prepare(`
      SELECT kind, COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes,
             COALESCE(SUM(record_count), 0) AS intervals,
             COALESCE(SUM(binary_bytes), 0) AS binary_bytes
      FROM library GROUP BY kind
    `).all();
    const byKind = {};
    let labels = 0;
    let sourceBytes = 0;
    let intervals = 0;
    let binaryBytes = 0;
    for (const row of kindRows) {
      byKind[row.kind] = {
        labels: Number(row.count),
        sourceBytes: Number(row.bytes),
        intervals: Number(row.intervals),
        binaryBytes: Number(row.binary_bytes),
      };
      labels += Number(row.count);
      sourceBytes += Number(row.bytes);
      intervals += Number(row.intervals);
      binaryBytes += Number(row.binary_bytes);
    }
    const scanRows = this.db.prepare('SELECT verdict, COUNT(*) AS count FROM scans GROUP BY verdict').all();
    const scans = { registered: 0, rejected: 0, unique: 0, total: 0 };
    for (const row of scanRows) {
      const count = Number(row.count);
      if (row.verdict in scans) scans[row.verdict] = count;
      scans.total += count;
    }
    return { labels, sourceBytes, intervals, binaryBytes, byKind, scans };
  }

  close() {
    this.db.close();
  }
}
