#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AntispamEngine } from '../src/engine.js';
import { startServer, closeServer } from '../src/server.js';
import { ENGINE_NAME, ENGINE_VERSION, KINDS } from '../src/config.js';
import { downloadYoutube, findYtDlp } from '../src/ytdlp.js';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const name = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[name] = next;
          i += 1;
        } else {
          flags[name] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function engineOptions(flags) {
  const options = {};
  if (typeof flags.data === 'string') options.dataDir = flags.data;
  if (typeof flags.port === 'string') options.port = Number(flags.port);
  if (typeof flags.host === 'string') options.host = flags.host;
  return options;
}

function pct(value) {
  return value === null || value === undefined ? 'n/a' : `${(Number(value) * 100).toFixed(1)}%`;
}

function iso(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function bytesLabel(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function printScan(result) {
  if (result.duplicate) {
    const m = result.match;
    console.log(`REJECTED    ${result.filename}`);
    console.log(`            copy of ${m.label} (${m.filename}) | similarity ${pct(m.similarity)} | intervals ${m.matchedIntervals}/${m.totalIntervals} | ${m.method}${m.exact ? ' (exact bytes)' : ''} | ${result.elapsedMs} ms`);
  } else if (result.registered) {
    console.log(`REGISTERED  ${result.filename}`);
    console.log(`            ${result.label} | ${result.scan.totalIntervals} intervals | signature ${result.scan.signature.path} (${result.scan.signature.bytes} bytes) | ${result.elapsedMs} ms`);
  } else {
    console.log(`UNIQUE      ${result.filename}`);
    console.log(`            not registered (dry run) | ${result.scan.totalIntervals} intervals | ${result.elapsedMs} ms`);
  }
  if (result.scan.meta?.warnings?.length) {
    for (const warning of result.scan.meta.warnings) console.log(`            note: ${warning}`);
  }
}

function usage() {
  console.log(`${ENGINE_NAME} ${ENGINE_VERSION}

Usage:
  huzail-antispam serve [--port 4310] [--host 127.0.0.1] [--data DIR]
  huzail-antispam scan <file>... [--data DIR] [--interval N] [--no-register] [--json]
  huzail-antispam library [--data DIR] [--kind KIND] [--json]
  huzail-antispam show <label> [--data DIR] [--json]
  huzail-antispam remove <label> [--data DIR] [--json]
  huzail-antispam verify [--data DIR] [--json]
  huzail-antispam fetch <url>... [--out DIR] [--max-height 480] [--json]
  huzail-antispam doctor [--data DIR] [--json]
  huzail-antispam help | version

Kinds: ${Object.keys(KINDS).join(', ')}
Data directory defaults to ./data (or HUZAIL_ANTISPAM_DATA_DIR).`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0] ?? 'help';

  if (command === 'help' || command === '--help' || command === '-h') {
    usage();
    return 0;
  }
  if (command === 'version' || command === '--version' || command === '-v') {
    console.log(`${ENGINE_NAME} ${ENGINE_VERSION}`);
    return 0;
  }

  if (command === 'fetch') {
    const urls = positional.slice(1);
    if (urls.length === 0) throw new Error('Provide at least one video URL.');
    const outDir = typeof flags.out === 'string' ? flags.out : path.join(process.cwd(), 'demo-files', 'youtube');
    if (!flags.json) console.log(`Downloading ${urls.length} URL(s) with yt-dlp into ${path.resolve(outDir)} ...`);
    const result = await downloadYoutube(urls, {
      outDir,
      maxHeight: typeof flags['max-height'] === 'string' ? Number(flags['max-height']) : 480,
    });
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const file of result.files) console.log(`DOWNLOADED  ${file}`);
    }
    return 0;
  }

  const engine = await AntispamEngine.open(engineOptions(flags));
  try {
    if (command === 'serve') {
      const started = await startServer({ engine, host: engine.config.host, port: engine.config.port });
      console.log(`${ENGINE_NAME} ${ENGINE_VERSION}`);
      console.log(`Frontend and API: ${started.url}`);
      console.log(`Data directory:   ${engine.config.dataDir}`);
      console.log(`Library:          ${engine.entries.size} labeled signature(s)`);
      console.log('Press Ctrl+C to stop.');
      let closing = false;
      const shutdown = async () => {
        if (closing) return;
        closing = true;
        await closeServer(started.server);
        engine.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return null;
    }

    if (command === 'scan') {
      const files = positional.slice(1);
      if (files.length === 0) throw new Error('Provide at least one file to scan.');
      const results = [];
      for (const file of files) {
        const absolute = path.resolve(file);
        const result = await engine.scanFile(absolute, {
          filename: path.basename(file),
          interval: typeof flags.interval === 'string' ? flags.interval : undefined,
          register: !flags['no-register'],
        });
        results.push(result);
        if (!flags.json) printScan(result);
      }
      if (flags.json) console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
      return 0;
    }

    if (command === 'library') {
      const kind = typeof flags.kind === 'string' ? flags.kind : null;
      const result = await engine.listLibrary({ kind });
      if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.items.length === 0) {
        console.log('The library has no signatures yet. Register one with: huzail-antispam scan <file>');
      } else {
        console.log(`${result.items.length} of ${result.libraryTotal} signature(s)`);
        for (const item of result.items) {
          console.log(`${item.label}  ${String(item.kind).padEnd(8)}  ${String(item.recordCount).padStart(4)} intervals  ${bytesLabel(item.binary.bytes).padStart(9)}  ${iso(item.createdAt)}  ${item.filename}`);
        }
      }
      return 0;
    }

    if (command === 'show') {
      const label = positional[1];
      if (!label) throw new Error('Provide a label, for example: huzail-antispam show HZA-DOC-0123456789AB');
      const item = await engine.getLibraryItem(label);
      if (!item) throw new Error(`No library signature has the label ${label}.`);
      if (flags.json) {
        console.log(JSON.stringify(item, null, 2));
      } else {
        console.log(`Label:       ${item.label}`);
        console.log(`Kind:        ${item.kind}`);
        console.log(`File:        ${item.filename} (${bytesLabel(item.sizeBytes)})`);
        console.log(`Registered:  ${iso(item.createdAt)}`);
        console.log(`Interval:    ${item.intervalValue} ${item.intervalUnit} (effective ${item.effectiveInterval})`);
        console.log(`Records:     ${item.recordCount} | global fp ${item.globalFp}`);
        console.log(`Binary:      ${item.binary.path} (${item.binary.bytes} bytes, sha256 ${item.binary.sha256.slice(0, 16)}...)`);
        console.log(`Copies blocked: ${item.usage.rejections}`);
        if (item.records.length > 0) {
          console.log('Records:');
          for (const record of item.records.slice(0, 40)) {
            console.log(`  #${String(record.seq).padStart(3)}  offset ${String(record.offset).padStart(9)}  span ${String(record.span).padStart(6)}  fp ${record.fp}${record.aux !== '0000000000000000' ? `  aux ${record.aux}` : ''}`);
          }
          if (item.records.length > 40) console.log(`  ... ${item.records.length - 40} more record(s)`);
        }
      }
      return 0;
    }

    if (command === 'remove') {
      const label = positional[1];
      if (!label) throw new Error('Provide a label to remove.');
      const removed = await engine.removeLibrary(label);
      if (!removed) throw new Error(`No library signature has the label ${label}.`);
      if (flags.json) console.log(JSON.stringify({ removed: true, label }, null, 2));
      else console.log(`Removed ${label} and its signature binary.`);
      return 0;
    }

    if (command === 'verify') {
      const result = await engine.verifyLibrary();
      if (flags.json) console.log(JSON.stringify(result, null, 2));
      else if (result.ok) console.log(`OK: ${result.checked} signature(s) verified against their binaries and database rows.`);
      else {
        console.log(`FAILED: ${result.problems.length} problem(s) found.`);
        for (const problem of result.problems) console.log(`  - ${problem}`);
      }
      return result.ok ? 0 : 1;
    }

    if (command === 'doctor') {
      const meta = engine.meta();
      const ytDlp = findYtDlp();
      const health = engine.health();
      const report = {
        engine: `${ENGINE_NAME} ${ENGINE_VERSION}`,
        dataDir: engine.config.dataDir,
        library: health.library,
        index: health.index,
        tools: {
          ffmpeg: meta.tools.ffmpeg.available,
          ytDlp: ytDlp ? `${ytDlp.version} (${ytDlp.path})` : null,
        },
        warnings: health.warnings,
      };
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`Engine:     ${report.engine}`);
        console.log(`Data:       ${report.dataDir}`);
        console.log(`Library:    ${report.library.labels} label(s), ${report.library.intervals} interval(s)`);
        console.log(`Index:      ${report.index.postings} posting lists, ${report.index.chunksIndexed} indexed interval(s)`);
        console.log(`ffmpeg:     ${report.tools.ffmpeg ? 'ready' : 'missing (video/audio falls back to byte windows)'}`);
        console.log(`yt-dlp:     ${report.tools.ytDlp ?? 'not installed (optional, run: npm run tools:ytdlp)'}`);
        for (const warning of report.warnings) console.log(`warning:    ${warning}`);
      }
      return 0;
    }

    usage();
    return 2;
  } finally {
    if (command !== 'serve') engine.close();
  }
}

main().then((code) => {
  if (typeof code === 'number') process.exitCode = code;
}).catch((error) => {
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
});
