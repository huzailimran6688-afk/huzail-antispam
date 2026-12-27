import { api } from '../api.js';
import {
  detectKind, errorMarkup, esc, fmtBytes, fmtDate, fmtInt, fmtPct, formatIntervalHint,
  intervalValueText, kindLabel, loadingMarkup, markStale, methodLabel, rulerAxis, rulerLabel,
  stepText, timeAgo,
} from '../ui.js';

const BAR_HEIGHTS = [42, 68, 35, 84, 56, 92, 48, 74, 38, 64, 98, 58, 44, 80, 52, 88, 36, 70, 60, 96, 46, 76, 40, 86, 54, 90, 50, 66, 34, 72, 62, 82];

function bootMarkup(text) {
  return `<div class="boot-line"><span class="interval-loader" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>${esc(text)}</span></div>`;
}

function pageHeadHtml(health) {
  return `
    <header class="page-head">
      <div class="page-head-copy">
        <p class="eyebrow">Intake desk</p>
        <h1>Catch the copy. Name the original.</h1>
        <p class="lede">Drop in a video, document, image, audio file, or unknown binary. Huzail Antispam samples it at fixed intervals, searches a Boolean signature index, and rejects the upload if it matches a stored binary. New content gets a labeled .hza signature.</p>
      </div>
      <dl class="head-stats" aria-label="Library summary">
        <div class="head-stat"><dt>Labels</dt><dd id="stat-labels">${fmtInt(health?.library.labels ?? 0)}</dd><small>stored signatures</small></div>
        <div class="head-stat"><dt>Copies blocked</dt><dd id="stat-blocked">${fmtInt(health?.scans.rejected ?? 0)}</dd><small>matching uploads</small></div>
      </dl>
    </header>
  `;
}

function defaultPlaceholder(meta, kind) {
  if (kind === 'video') return String(meta.defaults.videoIntervalMs);
  if (kind === 'binary') return String(meta.defaults.binaryChunkBytes);
  return kind ? 'Not used' : 'Use default';
}

function defaultStep(meta, kind) {
  if (!kind) return 'Set by type';
  if (kind === 'video') return `${fmtInt(meta.defaults.videoIntervalMs)} ms`;
  if (kind === 'audio') return 'Peak pairs';
  if (kind === 'document') return '4-word phrases';
  if (kind === 'image') return '3 views';
  return fmtBytes(meta.defaults.binaryChunkBytes);
}

function recentItemHtml(scan) {
  const label = scan.verdict === 'rejected' ? scan.matchedLabel : scan.label;
  const stateText = scan.verdict === 'rejected' ? 'Rejected' : scan.verdict === 'registered' ? 'Registered' : 'Unique';
  const subParts = [];
  if (label) subParts.push(`<span>${esc(label)}</span>`);
  if (scan.similarity !== null && scan.similarity !== undefined) subParts.push(`<span>${fmtPct(scan.similarity, 0)}</span>`);
  subParts.push(`<span>${esc(timeAgo(scan.createdAt))}</span>`);
  return `
    <li class="recent-item" data-verdict="${esc(scan.verdict)}">
      <span class="recent-mark" aria-hidden="true"></span>
      <div class="recent-main">
        <span class="recent-name" title="${esc(scan.filename)}">${esc(scan.filename)}</span>
        <span class="recent-sub">${subParts.join('')}</span>
      </div>
      <span class="recent-state">${esc(stateText)}</span>
    </li>
  `;
}

function reportHtml(result) {
  if (!result) return '';
  const rejected = result.verdict === 'rejected';
  const registered = result.verdict === 'registered';
  const match = result.match;
  const scan = result.scan;
  const label = result.label;
  const labelButton = label
    ? `<button class="label-link" type="button" data-action="open-detail" data-label="${esc(label)}">${esc(label)}</button>`
    : '';
  const verdictWord = rejected ? 'Copy rejected' : registered ? 'Registered' : 'Unique file';
  const kicker = rejected ? 'Verdict / Copy rejected' : registered ? 'Verdict / New signature registered' : 'Verdict / No match, dry run';

  let sub;
  if (rejected && match) {
    const how = match.exact
      ? 'The bytes are identical to the registered source.'
      : `${fmtInt(match.matchedIntervals)} of ${fmtInt(match.totalIntervals)} intervals matched the stored signature.`;
    sub = `<strong>${esc(result.filename)}</strong> matches ${labelButton} (${esc(match.filename)}). ${how} The upload was not added to the library.`;
  } else if (registered && scan.signature) {
    const records = fmtInt(scan.totalIntervals);
    sub = `<strong>${esc(result.filename)}</strong> is new to the library. It is stored as ${labelButton}. Its ${records} interval fingerprint${scan.totalIntervals === 1 ? ' was' : 's were'} packed into a ${esc(fmtBytes(scan.signature.bytes))} binary.`;
  } else {
    sub = `<strong>${esc(result.filename)}</strong> did not match any stored signature. Registration was turned off, so no binary was saved.`;
  }

  const facts = [
    ['Kind', esc(kindLabel(result.kind))],
    ['Intervals', `${fmtInt(scan.totalIntervals)} total`],
    ['Step', esc(stepText(scan))],
  ];
  if (match) {
    facts.push(['Similarity', `${fmtPct(match.similarity)} <span class="muted">(${fmtInt(match.matchedIntervals)} of ${fmtInt(match.totalIntervals)} intervals)</span>`]);
    facts.push(['Method', `${esc(methodLabel(match.method))} <span class="muted mono">${esc(match.method)}</span>`]);
  } else if (scan.signature) {
    facts.push(['Binary', `${fmtBytes(scan.signature.bytes)} <span class="muted">HZAS v1</span>`]);
    facts.push(['Binary SHA-256', `<span title="${esc(scan.signature.sha256)}">${esc(scan.signature.sha256.slice(0, 16))}…</span>`]);
  }
  const searchText = match?.exact
    ? 'SHA-256 match checked before the index'
    : `Checked ${fmtInt(result.candidatesChecked)} candidate${result.candidatesChecked === 1 ? '' : 's'} via the Boolean index`;
  facts.push(['Search', esc(searchText)]);
  facts.push(['Elapsed', `${fmtInt(result.elapsedMs)} ms`]);

  const factsHtml = facts.map(([name, value]) => `<div class="fact"><dt>${esc(name)}</dt><dd>${value}</dd></div>`).join('');
  const intervals = scan.intervals ?? [];
  const axis = rulerAxis(result);
  const ticks = intervals.map((interval) => {
    const offset = formatOffsetForTitle(scan.intervalUnit, interval.offset);
    const raw = `#${interval.seq + 1}, ${offset}, fp ${interval.fp}${interval.aux !== '0000000000000000' ? `, aux ${interval.aux}` : ''}`;
    return `<i class="ruler-tick" data-matched="${interval.matched}" title="${esc(raw)}"></i>`;
  }).join('');

  let legend;
  if (rejected) {
    legend = '<span><i class="ruler-swatch" aria-hidden="true"></i>Matched interval</span><span><i class="ruler-swatch" data-kind="miss" aria-hidden="true"></i>Unmatched interval</span>';
  } else {
    legend = `<span><i class="ruler-swatch" data-kind="stored" aria-hidden="true"></i>${registered ? 'Stored interval' : 'Fingerprinted interval'}</span>`;
  }

  let actions = '';
  if (rejected) {
    actions = `
      <button class="btn btn-primary" type="button" data-action="open-detail" data-label="${esc(label)}">Open matching signature</button>
      <button class="btn btn-secondary" type="button" data-action="scan-again">Scan another file</button>
    `;
  } else if (registered) {
    actions = `
      <button class="btn btn-primary" type="button" data-action="open-detail" data-label="${esc(label)}">Open signature</button>
      <a class="btn btn-secondary" href="/api/library/${encodeURIComponent(label)}/binary" download="${esc(label)}.hza">Download binary</a>
      <button class="btn btn-quiet" type="button" data-action="scan-again">Scan another file</button>
    `;
  } else {
    actions = '<button class="btn btn-primary" type="button" data-action="scan-again">Scan another file</button>';
  }

  return `
    <section class="report" id="scan-report" data-verdict="${esc(result.verdict)}" tabindex="-1" aria-labelledby="verdict-title">
      <div class="report-top">
        <span class="report-kicker">${esc(kicker)}</span>
        <span class="report-stamp">Scanned ${esc(fmtDate(Date.now()))}</span>
      </div>
      <div class="report-main">
        <div class="verdict-copy">
          <h2 class="verdict-word" id="verdict-title">${esc(verdictWord)}</h2>
          <p class="verdict-sub">${sub}</p>
          <div class="actions">${actions}</div>
        </div>
        <dl class="report-facts" aria-label="Scan facts">${factsHtml}</dl>
      </div>
      <div class="report-ruler">
        <div class="ruler-head">
          <strong>Interval trace</strong>
          <span>${esc(rulerLabel(result))} · one bar per fingerprint record</span>
        </div>
        <div class="ruler" aria-hidden="true">${ticks || '<i class="ruler-tick"></i>'}</div>
        <div class="ruler-axis" aria-hidden="true"><span>${esc(axis.start)}</span><span>${esc(axis.end)}</span></div>
        <div class="ruler-legend">${legend}</div>
      </div>
    </section>
  `;
}

function formatOffsetForTitle(unit, offset) {
  const value = Number(offset) || 0;
  if (unit === 'ms') {
    const total = Math.round(value / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }
  return `${fmtInt(value)} ${unit}`;
}

export async function mountScan(root, ctx, token) {
  const controller = new AbortController();
  const { signal } = controller;
  let meta = null;
  let scans = [];
  let selectedFile = null;
  let busy = false;
  let scanningFile = null;
  let scanError = null;
  let uploadPct = 0;
  let phase = 'upload';
  let intervalValue = '';
  let registerValue = true;
  let report = ctx.state.lastScan ?? null;

  const stale = () => markStale(root, token, ctx);
  const selectedKind = () => (selectedFile ? detectKind(selectedFile.name) : null);

  async function fetchSideData() {
    const [metaResult, scansResult, healthResult] = await Promise.all([api.meta(), api.scans(6), api.health()]);
    if (stale()) return false;
    meta = metaResult;
    scans = scansResult.items;
    ctx.setHealth(healthResult);
    return true;
  }

  function updateHeadStats() {
    const health = ctx.state.health;
    const labels = root.querySelector('#stat-labels');
    const blocked = root.querySelector('#stat-blocked');
    if (labels) labels.textContent = fmtInt(health?.library.labels ?? 0);
    if (blocked) blocked.textContent = fmtInt(health?.scans.rejected ?? 0);
  }

  function setupHtml() {
    const kind = selectedKind();
    const defaults = meta.defaults;
    const disabled = busy ? 'disabled' : '';
    const hint = formatIntervalHint(kind, defaults);
    return `
      <section class="panel setup-panel" aria-labelledby="setup-title">
        <div class="panel-head"><h2 class="panel-title" id="setup-title">Scan settings</h2><span class="panel-kicker">${kind ? `${esc(kindLabel(kind))} file` : 'Optional'}</span></div>
        <div class="setup-body">
          <div class="field">
            <label class="field-label" for="interval-input">Interval override <span>${kind ? esc(defaultStep(meta, kind)) + ' default' : 'AUTO'}</span></label>
            <input class="input" id="interval-input" type="number" inputmode="numeric" min="1" step="1" placeholder="${esc(defaultPlaceholder(meta, kind))}" value="${esc(intervalValue)}" aria-describedby="interval-hint" ${disabled}>
            <p class="field-hint" id="interval-hint">${esc(hint)}</p>
          </div>
          <div class="check-row">
            <input id="register-input" type="checkbox" ${registerValue ? 'checked' : ''} ${disabled}>
            <label for="register-input">Register new signatures<span class="field-hint">When no match is found, store a labeled .hza binary. Uncheck this for a dry run that saves nothing.</span></label>
          </div>
          <dl class="defaults" aria-label="Default intervals">
            <div><dt>Video</dt><dd>${esc(defaultStep(meta, 'video'))}</dd></div>
            <div><dt>Audio</dt><dd>${esc(defaultStep(meta, 'audio'))}</dd></div>
            <div><dt>Documents</dt><dd>${esc(defaultStep(meta, 'document'))}</dd></div>
            <div><dt>Images</dt><dd>${esc(defaultStep(meta, 'image'))}</dd></div>
            <div><dt>Binary</dt><dd>${esc(defaultStep(meta, 'binary'))}</dd></div>
          </dl>
        </div>
      </section>
    `;
  }

  function recentHtml() {
    if (scans.length === 0) {
      return `
        <section class="panel recent-panel" aria-labelledby="recent-title">
          <div class="panel-head"><h2 class="panel-title" id="recent-title">Recent decisions</h2><span class="panel-kicker">Latest 6</span></div>
          <p class="recent-empty">No uploads have been checked yet. Your first scan will appear here.</p>
        </section>
      `;
    }
    return `
      <section class="panel recent-panel" aria-labelledby="recent-title">
        <div class="panel-head"><h2 class="panel-title" id="recent-title">Recent decisions</h2><span class="panel-kicker">Latest ${fmtInt(scans.length)}</span></div>
        <ul class="recent-list">${scans.map(recentItemHtml).join('')}</ul>
        <div class="recent-foot"><a class="text-link" href="#/activity">Open activity ledger</a></div>
      </section>
    `;
  }

  function scanningHtml() {
    const kind = detectKind(scanningFile?.name ?? '');
    // Bar heights live in scan.css (32 nth-child rules), keeping markup free of inline styles.
    const bars = Array.from({ length: BAR_HEIGHTS.length }, () => '<i></i>').join('');
    return `
      <div class="scanning" role="status" aria-live="polite">
        <div class="scanning-file"><span class="tag tag-ok">${esc(kindLabel(kind))}</span><strong>${esc(scanningFile?.name ?? '')}</strong><span class="nowrap">${esc(fmtBytes(scanningFile?.size ?? 0))}</span></div>
        <div class="scanning-bars" aria-hidden="true">${bars}</div>
        <h2 id="scanning-title">Sending the file to the engine</h2>
        <p id="scanning-copy">Copying the upload into the local engine. It is deleted from the temp folder after scanning.</p>
      </div>
    `;
  }

  function updateScanningCopy() {
    if (phase !== 'scan' && uploadPct > 0) {
      const title = root.querySelector('#scanning-title');
      if (title) title.textContent = `Uploading ${Math.round(uploadPct * 100)}%`;
    }
  }

  function fileStageHtml() {
    const kind = selectedKind();
    const errorBlock = scanError
      ? `<div class="banner-error file-stage-error" role="alert"><strong>Scan failed</strong><p>${esc(scanError)}</p></div>`
      : '';
    return `
      <div class="file-stage">
        <div class="file-card">
          <div class="file-glyph" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
          <div class="file-card-body">
            <span class="tag tag-ok">${esc(kindLabel(kind))} detected</span>
            <h2>${esc(selectedFile.name)}</h2>
            <div class="file-meta">
              <span>${esc(fmtBytes(selectedFile.size))}</span>
              <span>${fmtInt(selectedFile.size)} bytes</span>
              <span>Step: ${esc(defaultStep(meta, kind))}${intervalValue.trim() !== '' ? ' unless overridden' : ''}</span>
            </div>
            <div class="actions">
              <button class="btn btn-primary" type="button" data-action="scan-now">Scan this file</button>
              <button class="btn btn-secondary" type="button" data-action="pick-file">Choose different file</button>
            </div>
          </div>
        </div>
        ${errorBlock}
      </div>
    `;
  }

  function dropzoneHtml() {
    return `
      <div class="dropzone" id="dropzone" role="button" tabindex="0" data-action="pick-file" aria-label="Choose a file to scan, or drop a file here">
        <div class="drop-ruler" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <h2>Drop a file on the desk</h2>
        <p>Video, audio, documents, images, or any other binary. Each file is fingerprinted at fixed intervals and checked before anything is stored.</p>
        <span class="btn btn-primary" aria-hidden="true">Choose a file</span>
        <span class="dropzone-note">Up to ${esc(fmtBytes(meta.defaults.maxUploadBytes))} · original upload removed after scanning</span>
      </div>
    `;
  }

  function layoutHtml() {
    let stage;
    if (busy) stage = scanningHtml();
    else if (selectedFile) stage = fileStageHtml();
    else stage = dropzoneHtml();

    const tray = `
      <section class="panel tray" aria-label="Scan tray">
        <div class="tray-top"><span class="panel-kicker">Upload file</span><span class="panel-kicker">Any format</span></div>
        <div class="tray-stage">${stage}</div>
        <div class="tray-foot">
          <span>Signatures stay in the local data folder.</span>
          <span>${busy ? 'Keep this tab open while the scan runs.' : 'Exact files, edited copies, and re-encoded media are checked.'}</span>
        </div>
      </section>
    `;
    return `
      ${pageHeadHtml(ctx.state.health)}
      <div id="report-slot">${reportHtml(report)}</div>
      <div class="scan-layout">
        ${tray}
        <aside class="side-stack" aria-label="Scan settings and recent decisions">
          ${setupHtml()}
          ${recentHtml()}
        </aside>
      </div>
      <input class="visually-hidden" id="scan-file-input" type="file" tabindex="-1" aria-hidden="true">
    `;
  }

  function bindDropzone() {
    const zone = root.querySelector('#dropzone');
    if (!zone) return;
    zone.addEventListener('dragenter', (event) => {
      event.preventDefault();
      zone.dataset.dragging = 'true';
    });
    zone.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      zone.dataset.dragging = 'true';
    });
    zone.addEventListener('dragleave', (event) => {
      if (!zone.contains(event.relatedTarget)) zone.dataset.dragging = 'false';
    });
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      zone.dataset.dragging = 'false';
      const file = event.dataTransfer?.files?.[0];
      if (file) selectFile(file);
    });
  }

  function paint() {
    if (stale()) return;
    root.innerHTML = layoutHtml();
    bindDropzone();
  }

  function pickFile() {
    if (busy) return;
    const input = root.querySelector('#scan-file-input');
    if (!input) return;
    input.value = '';
    input.click();
  }

  function selectFile(file) {
    if (busy || !file) return;
    selectedFile = file;
    scanError = null;
    paint();
    const next = root.querySelector('[data-action="scan-now"]');
    if (next) next.focus({ preventScroll: true });
    ctx.announce(`Selected ${file.name}, ${fmtBytes(file.size)}. Ready to scan.`);
  }

  function scanLogEntry(result) {
    return {
      id: result.scanId,
      filename: result.filename,
      kind: result.kind,
      sizeBytes: result.sizeBytes,
      verdict: result.verdict,
      label: result.label,
      matchedLabel: result.matchedLabel,
      similarity: result.match?.similarity ?? null,
      matchedIntervals: result.match?.matchedIntervals ?? null,
      totalIntervals: result.match?.totalIntervals ?? null,
      method: result.match?.method ?? null,
      exact: Boolean(result.match?.exact),
      elapsedMs: result.elapsedMs,
      createdAt: Date.now(),
    };
  }

  function verdictAnnouncement(result) {
    if (result.verdict === 'rejected') {
      return `Copy rejected. ${result.filename} matches ${result.label} with ${fmtPct(result.match.similarity)} similarity.`;
    }
    if (result.verdict === 'registered') {
      return `Registered. ${result.filename} is stored as ${result.label} with ${result.scan.totalIntervals} intervals.`;
    }
    return `No match. ${result.filename} is unique. Registration was off, so nothing was saved.`;
  }

  async function startScan() {
    if (busy || !selectedFile) return;
    const file = selectedFile;
    if (file.size === 0) {
      scanError = 'The file is empty. Choose a file with content.';
      paint();
      return;
    }
    const rawInterval = intervalValue.trim();
    const interval = rawInterval === '' ? null : Number(rawInterval);
    if (rawInterval !== '' && (!Number.isInteger(interval) || interval <= 0)) {
      scanError = 'Interval override must be a positive whole number in the units shown.';
      paint();
      return;
    }
    scanningFile = file;
    busy = true;
    uploadPct = 0;
    phase = 'upload';
    scanError = null;
    paint();

    try {
      const result = await api.scanFile(file, {
        interval,
        register: registerValue,
        onProgress: (fraction) => {
          if (stale() || phase !== 'upload') return;
          uploadPct = fraction;
          updateScanningCopy();
        },
        onUploaded: () => {
          if (stale()) return;
          phase = 'scan';
          const title = root.querySelector('#scanning-title');
          const copy = root.querySelector('#scanning-copy');
          if (title) title.textContent = 'Fingerprinting and checking the library';
          if (copy) copy.textContent = `Sampling ${kindLabel(detectKind(file.name))} intervals, then searching the Boolean index. Large videos can take a few seconds.`;
        },
      });
      if (stale()) return;
      report = result;
      ctx.state.lastScan = result;
      scans = [scanLogEntry(result), ...scans].slice(0, 6);
      busy = false;
      scanningFile = null;
      selectedFile = null;
      intervalValue = '';
      scanError = null;
      paint();
      const reportEl = root.querySelector('#report-slot .report');
      if (reportEl) {
        reportEl.focus({ preventScroll: true });
        reportEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
      ctx.announce(verdictAnnouncement(result));
      ctx.refreshHealth().then((health) => {
        if (health && !stale()) updateHeadStats();
      });
    } catch (error) {
      if (stale()) return;
      busy = false;
      scanningFile = null;
      scanError = error?.message || 'The scan failed.';
      paint();
      const alert = root.querySelector('.banner-error');
      if (alert) alert.scrollIntoView({ block: 'nearest' });
      ctx.announce(`Scan failed. ${scanError}`);
    }
  }

  async function init() {
    root.innerHTML = bootMarkup('Opening the intake desk...');
    try {
      const ok = await fetchSideData();
      if (!ok) return;
      paint();
    } catch (error) {
      if (stale()) return;
      root.innerHTML = `
        ${pageHeadHtml(ctx.state.health)}
        <div class="panel">${errorMarkup({
          kicker: 'Intake desk unavailable',
          title: 'Could not load the scan desk',
          message: error?.message || 'The engine did not respond.',
          action: 'Try again',
          actionAttr: 'data-action="retry-init"',
        })}</div>
      `;
    }
  }

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target || !root.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'pick-file') {
      pickFile();
    } else if (action === 'scan-now') {
      startScan();
    } else if (action === 'scan-again') {
      report = null;
      ctx.state.lastScan = null;
      selectedFile = null;
      scanError = null;
      paint();
      root.querySelector('#dropzone')?.focus({ preventScroll: true });
    } else if (action === 'open-detail') {
      ctx.openDetail(target.dataset.label);
    } else if (action === 'retry-init') {
      init();
    }
  }, { signal });

  root.addEventListener('keydown', (event) => {
    const zone = event.target.closest?.('#dropzone');
    if (!zone) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pickFile();
    }
  }, { signal });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'scan-file-input') {
      const file = target.files?.[0];
      target.value = '';
      if (file) selectFile(file);
    } else if (target.id === 'register-input') {
      registerValue = target.checked;
    }
  }, { signal });

  root.addEventListener('input', (event) => {
    if (event.target.id === 'interval-input') intervalValue = event.target.value;
  }, { signal });

  window.addEventListener('antispam:library-changed', (event) => {
    if (stale()) return;
    const changed = event.detail?.label;
    if (report && (report.label === changed || report.matchedLabel === changed)) {
      report = null;
      ctx.state.lastScan = null;
      paint();
    }
    ctx.refreshHealth().then((health) => {
      if (health && !stale()) updateHeadStats();
    });
  }, { signal });

  await init();
  return () => controller.abort();
}
