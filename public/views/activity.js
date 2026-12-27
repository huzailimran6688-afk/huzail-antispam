import { api } from '../api.js';
import {
  errorMarkup, esc, fmtBytes, fmtClock, fmtDate, fmtInt, fmtPct, kindLabel,
  loadingMarkup, markStale, methodLabel,
} from '../ui.js';

function bootMarkup(text) {
  return `<div class="boot-line"><span class="interval-loader" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>${esc(text)}</span></div>`;
}

function headHtml() {
  return `
    <header class="page-head">
      <div class="page-head-copy">
        <p class="eyebrow">Activity ledger</p>
        <h1>Every check leaves a line.</h1>
        <p class="lede">Each upload is recorded after it is fingerprinted: what the engine decided, which signature matched, how closely the intervals lined up, and how long the check took. The newest checks sit at the top.</p>
      </div>
    </header>
  `;
}

function stripHtml(scans) {
  const counts = scans ?? { registered: 0, rejected: 0, unique: 0, total: 0 };
  return `
    <dl class="panel activity-strip" aria-label="Check totals">
      <div class="activity-stat"><dt>Registered</dt><dd class="ok">${fmtInt(counts.registered)}</dd><small>new signatures stored</small></div>
      <div class="activity-stat"><dt>Rejected</dt><dd class="bad">${fmtInt(counts.rejected)}</dd><small>matching uploads blocked</small></div>
      <div class="activity-stat"><dt>Dry runs</dt><dd>${fmtInt(counts.unique)}</dd><small>unique, not stored</small></div>
      <div class="activity-stat"><dt>Total checks</dt><dd>${fmtInt(counts.total)}</dd><small>uploads fingerprinted</small></div>
    </dl>
  `;
}

function verdictText(verdict) {
  if (verdict === 'rejected') return 'Rejected';
  if (verdict === 'registered') return 'Registered';
  return 'Unique';
}

function similarityHtml(scan) {
  if (scan.verdict === 'rejected' && scan.similarity !== null && scan.similarity !== undefined) {
    // Width is expressed as a 5% bucket so no inline style attribute is needed.
    const bucket = Math.max(1, Math.min(20, Math.round(Number(scan.similarity) * 20)));
    const detail = scan.exact
      ? 'exact bytes'
      : `${fmtInt(scan.matchedIntervals)} of ${fmtInt(scan.totalIntervals)} intervals`;
    return `
      <div class="similarity-cell" data-verdict="rejected">
        <span class="cell-num">${esc(fmtPct(scan.similarity))}</span>
        <span class="sim-bar" aria-hidden="true"><i data-bucket="${bucket}"></i></span>
        <small>${esc(detail)}</small>
      </div>
    `;
  }
  return '<span class="muted">No match</span>';
}

function signatureCell(scan) {
  if (scan.label) {
    return `
      <div class="cell-label">
        <button class="label-link mono" type="button" data-action="open-detail" data-label="${esc(scan.label)}">${esc(scan.label)}</button>
        <small>${scan.verdict === 'rejected' ? 'matched signature' : 'new signature'}</small>
      </div>
    `;
  }
  return '<span class="muted">Not stored</span>';
}

function tableHtml(items) {
  const rows = items.map((scan) => `
    <tr>
      <td>
        <div class="cell-label">
          <span class="verdict-tag" data-verdict="${esc(scan.verdict)}">${esc(verdictText(scan.verdict))}</span>
          <small>${esc(methodLabel(scan.method))}</small>
        </div>
      </td>
      <td>
        <div class="cell-file">
          <span class="file-name">${esc(scan.filename)}</span>
          <small>${esc(fmtBytes(scan.sizeBytes))} · ${fmtInt(scan.elapsedMs)} ms</small>
        </div>
      </td>
      <td><span class="tag">${esc(kindLabel(scan.kind))}</span></td>
      <td>${similarityHtml(scan)}</td>
      <td>${signatureCell(scan)}</td>
      <td class="cell-nowrap cell-num">${esc(fmtDate(scan.createdAt))}</td>
    </tr>
  `).join('');
  return `
    <div class="table-scroll">
      <table class="data-table activity-table">
        <thead>
          <tr>
            <th scope="col">Decision</th>
            <th scope="col">File</th>
            <th scope="col">Kind</th>
            <th scope="col">Similarity</th>
            <th scope="col">Signature</th>
            <th scope="col">Checked</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function cardsHtml(items) {
  return `<div class="card-list">${items.map((scan) => `
    <article class="data-card">
      <div class="data-card-top">
        <span class="verdict-tag" data-verdict="${esc(scan.verdict)}">${esc(verdictText(scan.verdict))}</span>
        <span class="panel-note">${esc(fmtDate(scan.createdAt))}</span>
      </div>
      <span class="file-name">${esc(scan.filename)}</span>
      <dl class="data-card-facts">
        <div><dt>Kind</dt><dd>${esc(kindLabel(scan.kind))} · ${esc(fmtBytes(scan.sizeBytes))}</dd></div>
        <div><dt>Result</dt><dd>${scan.verdict === 'rejected' ? `${esc(fmtPct(scan.similarity))}${scan.exact ? ', exact bytes' : `, ${fmtInt(scan.matchedIntervals)} of ${fmtInt(scan.totalIntervals)} intervals`}` : 'No match'}</dd></div>
        <div><dt>Method</dt><dd>${esc(methodLabel(scan.method))} · ${fmtInt(scan.elapsedMs)} ms</dd></div>
        <div><dt>Signature</dt><dd>${scan.label ? `<button class="label-link mono" type="button" data-action="open-detail" data-label="${esc(scan.label)}">${esc(scan.label)}</button>` : '<span class="muted">Not stored</span>'}</dd></div>
      </dl>
    </article>
  `).join('')}</div>`;
}

function emptyHtml() {
  return `
    <div class="empty-block">
      <span class="empty-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
      <span class="panel-kicker">No checks yet</span>
      <h2>No uploads have been checked.</h2>
      <p>Scan your first file on the intake desk. Its verdict, signature label, and timing will be written here.</p>
      <a class="btn btn-primary" href="#/scan">Go to Scan</a>
    </div>
  `;
}

export async function mountActivity(root, ctx, token) {
  const controller = new AbortController();
  const { signal } = controller;
  let scans = [];
  let health = null;
  let updatedAt = Date.now();
  let ready = false;

  const stale = () => markStale(root, token, ctx);

  function summaryText() {
    if (health?.scans.total > scans.length) {
      return `Latest <strong>${fmtInt(scans.length)}</strong> of ${fmtInt(health.scans.total)} checks`;
    }
    return `Showing <strong>${fmtInt(scans.length)}</strong> check${scans.length === 1 ? '' : 's'}`;
  }

  function paint() {
    root.innerHTML = `
      ${headHtml()}
      <div id="activity-strip">${stripHtml(health?.scans)}</div>
      <section class="panel ledger-panel" aria-labelledby="activity-title">
        <div class="panel-head">
          <h2 class="panel-title" id="activity-title">Check ledger</h2>
          <span class="panel-kicker">Newest first</span>
        </div>
        <div class="activity-toolbar">
          <span id="activity-summary">${summaryText()}</span>
          <div class="activity-refresh">
            <span id="activity-updated">Updated ${esc(fmtClock(updatedAt))}</span>
            <button class="btn btn-secondary btn-sm" type="button" data-action="refresh-activity">Refresh ledger</button>
          </div>
        </div>
        <div id="activity-body">${scans.length === 0 ? emptyHtml() : tableHtml(scans) + cardsHtml(scans)}</div>
      </section>
    `;
    ready = true;
  }

  async function init() {
    root.innerHTML = bootMarkup('Reading the activity ledger...');
    try {
      const [scanResult, healthResult] = await Promise.all([api.scans(100), api.health()]);
      if (stale()) return;
      scans = scanResult.items;
      health = healthResult;
      updatedAt = Date.now();
      ctx.setHealth(health);
      paint();
    } catch (error) {
      if (stale()) return;
      ready = false;
      root.innerHTML = `
        ${headHtml()}
        <div class="panel">${errorMarkup({
          kicker: 'Ledger unavailable',
          title: 'Could not read the activity ledger',
          message: error?.message || 'The engine did not respond.',
          action: 'Try again',
          actionAttr: 'data-action="retry-init"',
        })}</div>
      `;
    }
  }

  async function refresh() {
    const button = root.querySelector('[data-action="refresh-activity"]');
    const body = root.querySelector('#activity-body');
    if (button) {
      button.disabled = true;
      button.textContent = 'Refreshing...';
    }
    if (body) body.innerHTML = loadingMarkup('Reading recent checks...');
    try {
      const [scanResult, healthResult] = await Promise.all([api.scans(100), api.health()]);
      if (stale()) return;
      scans = scanResult.items;
      health = healthResult;
      updatedAt = Date.now();
      ctx.setHealth(health);
      paint();
      root.querySelector('[data-action="refresh-activity"]')?.focus({ preventScroll: true });
      ctx.announce(`Ledger refreshed. ${scans.length} recent checks shown.`);
    } catch (error) {
      if (stale()) return;
      if (!ready) {
        await init();
        return;
      }
      if (button) {
        button.disabled = false;
        button.textContent = 'Refresh ledger';
      }
      if (body) {
        body.innerHTML = errorMarkup({
          kicker: 'Refresh failed',
          title: 'Could not refresh the ledger',
          message: error?.message || 'The engine did not respond.',
          action: 'Try again',
          actionAttr: 'data-action="refresh-activity"',
        });
      }
      ctx.showToast('Could not refresh the ledger', 'bad');
    }
  }

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'open-detail') ctx.openDetail(target.dataset.label);
    else if (action === 'refresh-activity') refresh();
    else if (action === 'retry-init') init();
  }, { signal });

  await init();
  return () => controller.abort();
}
