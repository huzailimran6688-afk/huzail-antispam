import { api } from '../api.js';
import {
  debounce, errorMarkup, esc, fmtBytes, fmtDate, fmtInt, fmtShortDate, intervalValueText,
  kindLabel, loadingMarkup, markStale, unitLabel,
} from '../ui.js';

const TABS = [
  ['all', 'All'],
  ['video', 'Video'],
  ['audio', 'Audio'],
  ['image', 'Image'],
  ['document', 'Document'],
  ['binary', 'Binary'],
];

function bootMarkup(text) {
  return `<div class="boot-line"><span class="interval-loader" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>${esc(text)}</span></div>`;
}

function pageHeadHtml(health) {
  return `
    <header class="page-head">
      <div class="page-head-copy">
        <p class="eyebrow">Signature library</p>
        <h1>Every stored signature, with a name.</h1>
        <p class="lede">Each new upload gets a type-aware label such as HZA-VID-2F91AEB27CDE and a fixed-width .hza binary. Open any row to inspect its interval records, copy hashes, download the binary, or remove it.</p>
      </div>
      <dl class="head-stats" aria-label="Library totals">
        <div class="head-stat"><dt>Signatures</dt><dd id="lib-stat-labels">${fmtInt(health?.library.labels ?? 0)}</dd><small>labeled binaries</small></div>
        <div class="head-stat"><dt>Intervals</dt><dd id="lib-stat-intervals">${fmtInt(health?.library.intervals ?? 0)}</dd><small>fingerprint records</small></div>
        <div class="head-stat"><dt>Binary size</dt><dd id="lib-stat-binary">${esc(fmtBytes(health?.library.binaryBytes ?? 0))}</dd><small>on this machine</small></div>
      </dl>
    </header>
  `;
}

function itemStep(item) {
  if (item.intervalUnit === 'ms') return `every ${intervalValueText(item.effectiveInterval, 'ms')}`;
  if (item.intervalUnit === 'words') return `${fmtInt(item.intervalValue)}-word phrases`;
  if (item.intervalUnit === 'views') return `${fmtInt(item.intervalValue)} views`;
  if (item.intervalUnit === 'pairs') return 'peak pairs';
  if (item.intervalUnit === 'bytes') return `${fmtBytes(item.effectiveInterval)} chunks`;
  return `${fmtInt(item.effectiveInterval)} ${esc(unitLabel(item.intervalUnit))}`;
}

function shellHtml(health) {
  const tabs = TABS.map(([value, label]) => `
    <button type="button" data-kind="${value}" aria-pressed="${value === 'all'}">${esc(label)} <span class="tab-count" data-count-for="${value}">0</span></button>
  `).join('');
  return `
    ${pageHeadHtml(health)}
    <section class="panel ledger-panel" aria-labelledby="ledger-title">
      <div class="panel-head">
        <h2 class="panel-title" id="ledger-title">Signature ledger</h2>
        <span class="panel-kicker">Newest first</span>
      </div>
      <div class="ledger-toolbar">
        <div class="kind-tabs" role="group" aria-label="Filter by file kind">${tabs}</div>
        <div class="search-cluster">
          <div class="search-field">
            <label for="library-search">Find by label or filename</label>
            <input class="input" id="library-search" type="search" placeholder="HZA-DOC or handbook" autocomplete="off" spellcheck="false">
          </div>
          <button class="btn btn-quiet btn-sm ledger-clear" id="library-clear" type="button" data-action="clear-filters" hidden>Clear filters</button>
        </div>
      </div>
      <div class="ledger-summary" id="library-summary">Reading signatures...</div>
      <div id="library-body">${loadingMarkup('Reading the signature library...')}</div>
    </section>
  `;
}

function tableHtml(items) {
  const rows = items.map((item) => `
    <tr>
      <td>
        <div class="cell-label">
          <span class="tag">${esc(kindLabel(item.kind))}</span>
          <button class="label-button label-link mono" type="button" data-action="open-detail" data-label="${esc(item.label)}">${esc(item.label)}</button>
          <small>${esc(fmtShortDate(item.createdAt))}</small>
        </div>
      </td>
      <td>
        <div class="cell-file">
          <button class="label-button" type="button" data-action="open-detail" data-label="${esc(item.label)}" title="${esc(item.filename)}">${esc(item.filename)}</button>
          <small>${esc(fmtBytes(item.sizeBytes))} · SHA ${esc(item.sha256.slice(0, 12))}…</small>
        </div>
      </td>
      <td>
        <div class="cell-label">
          <span class="cell-num">${fmtInt(item.recordCount)}</span>
          <small>${esc(itemStep(item))}</small>
        </div>
      </td>
      <td>
        <div class="cell-label">
          <span class="cell-num">${esc(fmtBytes(item.binary.bytes))}</span>
          <small>HZAS · ${esc(item.binary.sha256.slice(0, 10))}…</small>
        </div>
      </td>
      <td class="cell-nowrap">
        <button class="btn btn-secondary btn-sm" type="button" data-action="open-detail" data-label="${esc(item.label)}">Open</button>
      </td>
    </tr>
  `).join('');
  return `
    <div class="table-scroll">
      <table class="data-table library-table">
        <thead>
          <tr>
            <th scope="col">Signature</th>
            <th scope="col">Source file</th>
            <th scope="col">Intervals</th>
            <th scope="col">Binary</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function cardsHtml(items) {
  return `<div class="card-list">${items.map((item) => `
    <article class="data-card">
      <div class="data-card-top">
        <span class="tag">${esc(kindLabel(item.kind))}</span>
        <span class="panel-note">${esc(fmtDate(item.createdAt))}</span>
      </div>
      <button class="data-card-title" type="button" data-action="open-detail" data-label="${esc(item.label)}">${esc(item.filename)}</button>
      <dl class="data-card-facts">
        <div><dt>Label</dt><dd><button class="label-link mono" type="button" data-action="open-detail" data-label="${esc(item.label)}">${esc(item.label)}</button></dd></div>
        <div><dt>Intervals</dt><dd>${fmtInt(item.recordCount)} · ${esc(itemStep(item))}</dd></div>
        <div><dt>Binary</dt><dd>${esc(fmtBytes(item.binary.bytes))} .hza</dd></div>
        <div><dt>Source</dt><dd>${esc(fmtBytes(item.sizeBytes))}</dd></div>
      </dl>
      <div class="data-card-foot">
        <span class="panel-note mono">binary ${esc(item.binary.sha256.slice(0, 10))}…</span>
        <button class="btn btn-secondary btn-sm" type="button" data-action="open-detail" data-label="${esc(item.label)}">Open signature</button>
      </div>
    </article>
  `).join('')}</div>`;
}

function emptyHtml({ libraryTotal, query, kind }) {
  if (libraryTotal === 0) {
    return `
      <div class="empty-block">
        <span class="empty-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
        <span class="panel-kicker">Empty library</span>
        <h2>No signatures on file yet.</h2>
        <p>Scan a file on the intake desk. New content gets a type-aware label and a binary signature here, ready to reject later copies.</p>
        <a class="btn btn-primary" href="#/scan">Go to Scan</a>
      </div>
    `;
  }
  const filterBits = [];
  if (kind !== 'all') filterBits.push(`${kindLabel(kind).toLowerCase()} files`);
  if (query) filterBits.push(`matching "${query}"`);
  return `
    <div class="empty-block">
      <span class="empty-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
      <span class="panel-kicker">No matches</span>
      <h2>No signatures match that filter.</h2>
      <p>Nothing in the library fits ${esc(filterBits.join(' and ') || 'the current filter')}. Try a different kind, a shorter search, or clear the filters.</p>
      <button class="btn btn-secondary" type="button" data-action="clear-filters">Clear filters</button>
    </div>
  `;
}

export async function mountLibrary(root, ctx, token) {
  const controller = new AbortController();
  const { signal } = controller;
  let kind = 'all';
  let query = '';
  let bodySeq = 0;
  let initialized = false;

  const stale = () => markStale(root, token, ctx);

  function updateHeader(health) {
    const labels = root.querySelector('#lib-stat-labels');
    const intervals = root.querySelector('#lib-stat-intervals');
    const binary = root.querySelector('#lib-stat-binary');
    if (labels) labels.textContent = fmtInt(health?.library.labels ?? 0);
    if (intervals) intervals.textContent = fmtInt(health?.library.intervals ?? 0);
    if (binary) binary.textContent = fmtBytes(health?.library.binaryBytes ?? 0);
  }

  function syncTabs() {
    for (const button of root.querySelectorAll('.kind-tabs [data-kind]')) {
      button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
    }
    // The toolbar offers its own Clear filters control whenever a filter is active,
    // so a non-empty result set can be reset without first emptying it.
    const clear = root.querySelector('#library-clear');
    if (clear) clear.hidden = kind === 'all' && query.trim() === '';
  }

  function updateCounts(data) {
    const counts = { ...(data.counts ?? {}), all: data.libraryTotal ?? 0 };
    for (const [value] of TABS) {
      const node = root.querySelector(`[data-count-for="${value}"]`);
      if (node) node.textContent = fmtInt(counts[value] ?? 0);
    }
  }

  function updateSummary(data) {
    const summary = root.querySelector('#library-summary');
    if (!summary) return;
    const filtered = kind !== 'all' || query.trim() !== '';
    const shown = fmtInt(data.total);
    const total = fmtInt(data.libraryTotal);
    const pieces = [];
    if (filtered) {
      pieces.push(`Showing <strong>${shown}</strong> of ${total} signature${data.libraryTotal === 1 ? '' : 's'}`);
      if (kind !== 'all') pieces.push(`<span class="tag tag-outline">${esc(kindLabel(kind))}</span>`);
      if (query.trim()) pieces.push(`<span>search: "${esc(query.trim())}"</span>`);
      summary.innerHTML = `<span>${pieces.join(' ')}</span>`;
    } else {
      summary.innerHTML = `<span>Showing <strong>${shown}</strong> signature${data.total === 1 ? '' : 's'}, newest first.</span><span class="mono">${fmtInt(data.items.reduce((sum, item) => sum + item.recordCount, 0))} interval records in this view</span>`;
    }
  }

  function paintData(data) {
    const body = root.querySelector('#library-body');
    if (!body) return;
    updateCounts(data);
    updateSummary(data);
    if (data.items.length === 0) {
      body.innerHTML = emptyHtml({ libraryTotal: data.libraryTotal, query: query.trim(), kind });
    } else {
      body.innerHTML = tableHtml(data.items) + cardsHtml(data.items);
    }
  }

  async function refreshBody() {
    const id = ++bodySeq;
    const body = root.querySelector('#library-body');
    const summary = root.querySelector('#library-summary');
    if (!body) return;
    body.innerHTML = loadingMarkup('Reading matching signatures...');
    if (summary) summary.textContent = `Reading ${kind === 'all' ? 'all signatures' : `${kindLabel(kind).toLowerCase()} signatures`}...`;
    try {
      const data = await api.library({ kind: kind === 'all' ? null : kind, q: query.trim() });
      if (stale() || id !== bodySeq) return;
      paintData(data);
    } catch (error) {
      if (stale() || id !== bodySeq) return;
      if (summary) summary.textContent = 'The ledger could not be loaded';
      body.innerHTML = errorMarkup({
        kicker: 'Library unavailable',
        title: 'Could not read the signature library',
        message: error?.message || 'The engine did not respond.',
        action: 'Try again',
        actionAttr: 'data-action="retry-library"',
      });
    }
  }

  const debouncedSearch = debounce(() => {
    if (!stale()) refreshBody();
  }, 220);

  async function init() {
    root.innerHTML = bootMarkup('Reading the signature library...');
    try {
      const [health, data] = await Promise.all([api.health(), api.library({ kind: null, q: '' })]);
      if (stale()) return;
      ctx.setHealth(health);
      initialized = true;
      root.innerHTML = shellHtml(health);
      kind = 'all';
      query = '';
      syncTabs();
      paintData(data);
    } catch (error) {
      if (stale()) return;
      initialized = true;
      root.innerHTML = shellHtml(ctx.state.health);
      const body = root.querySelector('#library-body');
      const summary = root.querySelector('#library-summary');
      if (summary) summary.textContent = 'The ledger could not be loaded';
      if (body) {
        body.innerHTML = errorMarkup({
          kicker: 'Library unavailable',
          title: 'Could not read the signature library',
          message: error?.message || 'The engine did not respond.',
          action: 'Try again',
          actionAttr: 'data-action="retry-library"',
        });
      }
    }
  }

  root.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-kind]');
    if (tab && root.contains(tab)) {
      const next = tab.dataset.kind;
      if (next && next !== kind) {
        kind = next;
        debouncedSearch.cancel();
        syncTabs();
        refreshBody();
      }
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'open-detail') {
      ctx.openDetail(target.dataset.label);
    } else if (action === 'retry-library' || action === 'retry-init') {
      if (initialized) refreshBody();
      else init();
    } else if (action === 'clear-filters') {
      kind = 'all';
      query = '';
      debouncedSearch.cancel();
      const input = root.querySelector('#library-search');
      if (input) input.value = '';
      syncTabs();
      refreshBody();
      if (input) input.focus();
    }
  }, { signal });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'library-search') {
      query = event.target.value;
      syncTabs();
      debouncedSearch();
    }
  }, { signal });

  window.addEventListener('antispam:library-changed', () => {
    if (stale() || !initialized) return;
    refreshBody();
    ctx.refreshHealth().then((health) => {
      if (health && !stale()) updateHeader(health);
    });
  }, { signal });

  await init();
  return () => {
    debouncedSearch.cancel();
    controller.abort();
  };
}
