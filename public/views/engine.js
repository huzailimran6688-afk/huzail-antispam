import { api } from '../api.js';
import {
  errorMarkup, esc, fmtInt, kindLabel, loadingMarkup, markStale,
} from '../ui.js';

function bootMarkup(text) {
  return `<div class="boot-line"><span class="interval-loader" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>${esc(text)}</span></div>`;
}

const ENDPOINTS = [
  ['POST', '/api/scan?filename=&interval=&register=', 'Raw upload body. Fingerprints, searches, then registers or rejects.'],
  ['GET', '/api/health', 'Engine status, library totals, scan counts, and index sizes.'],
  ['GET', '/api/meta', 'Rules, defaults, binary layout, supported tools, and index settings.'],
  ['GET', '/api/library?kind=&q=', 'List labeled signatures, filtered by kind or text.'],
  ['GET', '/api/library/:label', 'One signature with its interval records and rejection count.'],
  ['GET', '/api/library/:label/binary', 'Download the stored .hza binary for a label.'],
  ['DELETE', '/api/library/:label', 'Remove a signature, its binary file, and its index entries.'],
  ['GET', '/api/scans?limit=', 'Recent upload decisions, newest first.'],
];

const COMMANDS = [
  ['npm start', 'Serve this frontend and the API on http://127.0.0.1:4310.'],
  ['node bin/huzail-antispam.js scan <file>', 'Fingerprint files, reject copies, and register unmatched ones.'],
  ['node bin/huzail-antispam.js library --kind video', 'List stored labels, optionally filtered by kind.'],
  ['node bin/huzail-antispam.js show <label>', 'Print one signature, its records, and the copies it blocked.'],
  ['node bin/huzail-antispam.js verify', 'Recheck every binary against its database row and checksum.'],
  ['npm run demo:youtube', 'Download the demo videos with yt-dlp. Needs yt-dlp and network access.'],
];

function toolRow(name, info, description, missingText, optional = false) {
  const available = Boolean(info?.available);
  let tag;
  if (available) tag = '<span class="tag tag-ok">Ready</span>';
  else if (optional) tag = '<span class="tag">Optional</span>';
  else tag = '<span class="tag tag-bad">Missing</span>';
  let detail = description;
  if (available && name === 'yt-dlp') {
    detail = `Version ${info.version}${info.local ? ' · local install' : ' · found on PATH'}. Optional downloader for test videos.`;
  } else if (available) {
    detail = `${description} · ${info.bundled ? 'bundled binary' : 'found on PATH'}`;
  } else if (!available) {
    detail = missingText;
  }
  return `
    <li class="tool-row">
      <div><strong>${esc(name)}</strong><span>${esc(detail)}</span></div>
      ${tag}
    </li>
  `;
}

function pageHeadHtml(health) {
  return `
    <header class="page-head">
      <div class="page-head-copy">
        <p class="eyebrow">Engine reference</p>
        <h1>How the engine reads a file.</h1>
        <p class="lede">Huzail Antispam turns every upload into fixed-width binary records, one fingerprint per interval. A Boolean inverted index finds candidate copies, then each candidate is verified against the full fingerprints before a verdict is issued.</p>
      </div>
      <dl class="head-stats" aria-label="Index summary">
        <div class="head-stat"><dt>Intervals indexed</dt><dd id="eng-stat-intervals">${fmtInt(health?.index.chunksIndexed ?? 0)}</dd><small>in memory</small></div>
        <div class="head-stat"><dt>Posting lists</dt><dd id="eng-stat-postings">${fmtInt(health?.index.postings ?? 0)}</dd><small>Boolean terms</small></div>
      </dl>
    </header>
  `;
}

function runtimeHtml(meta, health) {
  const tools = meta.tools ?? {};
  const index = meta.index ?? {};
  const live = health.index ?? {};
  const warnings = [...new Set([...(health.warnings ?? []), ...(meta.warnings ?? [])])];
  return `
    <section class="panel" aria-labelledby="runtime-title">
      <div class="panel-head"><h2 class="panel-title" id="runtime-title">Runtime</h2><span class="panel-kicker">${esc(health.status === 'ok' ? 'All clear' : 'Needs attention')}</span></div>
      <div class="runtime-body">
        <ul class="tool-list">
          ${toolRow('ffmpeg', tools.ffmpeg, 'Reads video and audio files', 'Missing. Video and audio files fall back to byte windows.')}
          ${toolRow('yt-dlp', tools.ytDlp, '', 'Optional. Run npm run tools:ytdlp to install it, or download test videos yourself.', true)}
        </ul>
        <dl class="index-facts">
          <div><dt>Labels loaded</dt><dd data-live="labels">${fmtInt(health.library.labels)}</dd></div>
          <div><dt>Intervals indexed</dt><dd data-live="chunks">${fmtInt(live.chunksIndexed ?? 0)}</dd></div>
          <div><dt>Posting lists</dt><dd data-live="postings">${fmtInt(live.postings ?? 0)}</dd></div>
          <div><dt>Band layout</dt><dd>${fmtInt(index.bands ?? 4)} × ${fmtInt(index.bandBits ?? 16)} bits</dd></div>
          <div><dt>Probe radius</dt><dd>${fmtInt(index.probeRadius ?? 0)} bits per band</dd></div>
          <div><dt>Exact-candidate guarantee</dt><dd>Hamming distance ≤ ${fmtInt(index.maxGuaranteedCandidateDistance ?? 0)}</dd></div>
          <div><dt>Index type</dt><dd>${esc(index.type ?? 'boolean-inverted-index')}</dd></div>
        </dl>
        ${warnings.length ? `<div class="detail-warning"><strong>Library warnings:</strong> ${warnings.map(esc).join('; ')}</div>` : ''}
      </div>
    </section>
  `;
}

function rulesHtml(meta) {
  const notes = meta.ruleNotes ?? {};
  const rules = meta.matchRules ?? {};
  const index = meta.index ?? {};
  const rows = Object.entries(notes).map(([kind, note]) => `
    <div class="rule-row"><dt>${esc(kindLabel(kind))}</dt><dd>${esc(note)}</dd></div>
  `).join('');
  return `
    <section class="panel" aria-labelledby="rules-title">
      <div class="panel-head"><h2 class="panel-title" id="rules-title">Match rules</h2><span class="panel-kicker">Rule version ${fmtInt(rules.version ?? 1)}</span></div>
      <div class="rules-body">
        <p class="rules-note">Picture hashes are split into four 16-bit bands. Each 64-bit query probes every band within Hamming radius ${fmtInt(index.probeRadius ?? 3)}, so any stored fingerprint within ${fmtInt(index.maxGuaranteedCandidateDistance ?? 15)} bits is guaranteed to appear as a candidate. Phrase hashes, audio landmarks and byte chunks are looked up exactly. A verdict is issued only after the verifier checks the full fingerprint, alignment, and coverage.</p>
        <dl class="rule-list">${rows}</dl>
      </div>
    </section>
  `;
}

function formatHtml(meta) {
  const format = meta.binaryFormat ?? {};
  const headerBytes = format.headerBytes ?? 96;
  const recordBytes = format.recordBytes ?? 32;
  const headerCode = `<span class="c">; header, 96 bytes, big-endian</span>
<span class="k">0000</span>  "HZAS" 01 01 01 60   <span class="c">magic, format, kind, algorithm, header size</span>
<span class="k">0008</span>  label[32]              <span class="c">ASCII label, NUL padded</span>
<span class="k">0028</span>  created_at (uint64)    <span class="c">unix milliseconds</span>
<span class="k">0030</span>  source_sha256[32]     <span class="c">SHA-256 of the original file</span>
<span class="k">0050</span>  interval (uint32)      <span class="c">base interval for the kind</span>
<span class="k">0054</span>  record_count (uint32)  <span class="c">32-byte records that follow</span>
<span class="k">0058</span>  global_fp (uint64)     <span class="c">reserved, zero</span>`;
  const recordCode = `<span class="c">; record, 32 bytes, repeated record_count times</span>
<span class="k">+00</span>  seq (uint32)       <span class="c">interval number</span>
<span class="k">+04</span>  offset (uint32)    <span class="c">ms, word index, view number, or byte offset</span>
<span class="k">+08</span>  span (uint32)      <span class="c">interval length in the same unit</span>
<span class="k">+0C</span>  fp (uint64)        <span class="c">primary fingerprint</span>
<span class="k">+14</span>  aux (uint64)       <span class="c">video/image view, or upper 64 bits for chunks</span>
<span class="k">+1C</span>  reserved (uint32)  <span class="c">zero</span>`;
  return `
    <section class="panel format-panel" aria-labelledby="format-title">
      <div class="panel-head">
        <h2 class="panel-title" id="format-title">The signature binary</h2>
        <span class="panel-kicker">${esc(format.magic ?? 'HZAS')} · version ${fmtInt(format.version ?? 1)} · .hza</span>
      </div>
      <div class="format-body">
        <p class="format-lead">Every unmatched upload is stored as one .hza binary: a ${fmtInt(headerBytes)}-byte header followed by one ${fmtInt(recordBytes)}-byte record per interval. The layout is fixed-width and big-endian, so a signature can be written and read without a JSON parser or a database row.</p>
        <div class="byte-strip" aria-hidden="true">
          <span class="seg-magic">HZAS</span>
          <span class="seg-flag">01 01 01 60</span>
          <span class="seg-label">label · 32</span>
          <span class="seg-created">created · 8</span>
          <span class="seg-hash">source SHA-256 · 32</span>
          <span class="seg-int">int · 4</span>
          <span class="seg-count">n · 4</span>
          <span class="seg-global">global · 8</span>
        </div>
        <div class="format-legend" aria-hidden="true">
          <span>4 magic</span><span>4 flags</span><span>32 label</span><span>8 created</span><span>32 source hash</span><span>4 interval</span><span>4 count</span><span>8 global fp</span>
        </div>
        <div class="format-columns">
          <div class="format-block">
            <h3>Header, ${fmtInt(headerBytes)} bytes</h3>
            <p>Written once per signature. The label is repeated here so the filename and the binary can be checked against each other at load time.</p>
            <pre class="code-block" tabindex="0" aria-label="Header byte layout">${headerCode}</pre>
          </div>
          <div class="format-block">
            <h3>Record, ${fmtInt(recordBytes)} bytes each</h3>
            <p>One record holds the primary fingerprint most extractors use, plus an auxiliary word that says which view or channel it is, or holds the upper half of a 128-bit byte-chunk hash.</p>
            <pre class="code-block" tabindex="0" aria-label="Record byte layout">${recordCode}</pre>
          </div>
        </div>
      </div>
    </section>
  `;
}

function endpointsHtml() {
  return `
    <section class="panel" aria-labelledby="api-title">
      <div class="panel-head"><h2 class="panel-title" id="api-title">HTTP API</h2><span class="panel-kicker">JSON responses</span></div>
      <div class="endpoint-body">
        <div class="endpoint-list">
          ${ENDPOINTS.map(([method, path, description]) => `
            <div class="endpoint-row">
              <span class="endpoint-method" data-method="${esc(method)}">${esc(method)}</span>
              <div class="endpoint-copy"><code>${esc(path)}</code><span>${esc(description)}</span></div>
            </div>
          `).join('')}
        </div>
      </div>
    </section>
  `;
}

function commandsHtml() {
  return `
    <section class="panel" aria-labelledby="commands-title">
      <div class="panel-head"><h2 class="panel-title" id="commands-title">Terminal commands</h2><span class="panel-kicker">Run from the project folder</span></div>
      <div class="commands-body">
        ${COMMANDS.map(([command, description]) => `
          <div class="command-row">
            <div><code>${esc(command)}</code><small>${esc(description)}</small></div>
            <button class="btn btn-secondary btn-sm" type="button" data-action="copy-command" data-copy="${esc(command)}" aria-label="Copy command: ${esc(command)}">Copy</button>
          </div>
        `).join('')}
        <p class="commands-note">Terminal commands use the same data folder as this server. Stop the server before changing the library from a terminal, so the in-memory index reloads cleanly the next time it starts. The engine binds to 127.0.0.1 by default and has no user accounts or authentication, so keep it on a trusted machine or put it behind your own access proxy before exposing it.</p>
      </div>
    </section>
  `;
}

function paint(meta, health) {
  return `
    ${pageHeadHtml(health)}
    <div class="engine-grid">
      ${runtimeHtml(meta, health)}
      ${rulesHtml(meta)}
    </div>
    ${formatHtml(meta)}
    <div class="engine-grid engine-grid-even">
      ${endpointsHtml()}
      ${commandsHtml()}
    </div>
  `;
}

export async function mountEngine(root, ctx, token) {
  const controller = new AbortController();
  const { signal } = controller;
  let meta = null;

  const stale = () => markStale(root, token, ctx);

  function updateLiveHealth(health) {
    if (!health) return;
    const setText = (selector, value) => {
      for (const node of root.querySelectorAll(selector)) node.textContent = fmtInt(value);
    };
    setText('#eng-stat-intervals', health.index.chunksIndexed ?? 0);
    setText('#eng-stat-postings', health.index.postings ?? 0);
    setText('[data-live="labels"]', health.library.labels ?? 0);
    setText('[data-live="chunks"]', health.index.chunksIndexed ?? 0);
    setText('[data-live="postings"]', health.index.postings ?? 0);
  }

  async function init() {
    root.innerHTML = bootMarkup('Checking tools, rules, and the binary layout...');
    try {
      const [metaResult, health] = await Promise.all([api.meta(), api.health()]);
      if (stale()) return;
      meta = metaResult;
      ctx.setHealth(health);
      root.innerHTML = paint(meta, health);
    } catch (error) {
      if (stale()) return;
      root.innerHTML = `
        ${pageHeadHtml(ctx.state.health)}
        <div class="panel">${errorMarkup({
          kicker: 'Engine details unavailable',
          title: 'Could not read the engine reference',
          message: error?.message || 'The engine did not respond.',
          action: 'Try again',
          actionAttr: 'data-action="retry-init"',
        })}</div>
      `;
    }
  }

  root.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-action]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'retry-init') {
      init();
    } else if (action === 'copy-command') {
      const text = target.dataset.copy ?? '';
      const ok = await ctx.copyText(text);
      if (!ok) {
        ctx.showToast('Could not copy the command. Select it and copy manually.', 'bad');
        return;
      }
      const original = target.textContent;
      target.textContent = 'Copied';
      ctx.showToast('Command copied', 'ok');
      window.setTimeout(() => {
        if (target.isConnected) target.textContent = original;
      }, 1500);
    }
  }, { signal });

  window.addEventListener('antispam:library-changed', () => {
    if (stale()) return;
    ctx.refreshHealth().then((health) => {
      if (health && !stale()) updateLiveHealth(health);
    });
  }, { signal });

  await init();
  return () => controller.abort();
}
