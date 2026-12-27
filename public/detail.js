import { api } from './api.js';
import {
  errorMarkup, esc, fmtBytes, fmtDate, fmtInt, fmtPct, intervalValueText,
  kindLabel, loadingMarkup, unitLabel,
} from './ui.js';

function durationText(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function fact(label, value, mono = false) {
  return `<div class="detail-fact"><dt>${esc(label)}</dt><dd${mono ? ' class="mono"' : ''}>${value}</dd></div>`;
}

export function createDetailSheet({ dialog, ctx }) {
  let currentLabel = null;
  let currentItem = null;
  let confirmOpen = false;
  let busy = false;
  let actionError = null;

  function shell(headHtml, bodyHtml) {
    dialog.innerHTML = `
      <div class="detail-shell">
        <div class="detail-head">
          <div class="detail-head-copy">${headHtml}</div>
          <button class="dialog-close" type="button" data-action="close-detail" aria-label="Close signature details">×</button>
        </div>
        <div class="detail-body" id="detail-body">${bodyHtml}</div>
      </div>
    `;
  }

  function paintLoading(label) {
    shell(
      `<span class="panel-kicker">Signature record</span><h2 id="detail-title">Opening signature</h2><div class="detail-label">${esc(label)}</div>`,
      loadingMarkup('Reading the binary and its records...'),
    );
  }

  function paintError(label, error) {
    shell(
      `<span class="panel-kicker">Signature record</span><h2 id="detail-title">Signature unavailable</h2><div class="detail-label">${esc(label)}</div>`,
      errorMarkup({
        kicker: error.code === 'LABEL_NOT_FOUND' ? 'Not in library' : 'Request failed',
        title: 'Could not open this signature',
        message: error.message,
        action: 'Try again',
        actionAttr: 'data-action="retry-detail"',
      }),
    );
  }

  function recordsTable(item) {
    const records = item.records ?? [];
    if (records.length === 0) {
      return '<p class="panel-note">No interval records are stored for this signature. Exact byte matching still applies.</p>';
    }
    const unit = unitLabel(item.intervalUnit);
    const shown = records.slice(0, 60);
    const hasAux = shown.some((record) => record.aux !== '0000000000000000');
    const rows = shown.map((record) => `
      <tr>
        <td>${fmtInt(record.seq)}</td>
        <td>${fmtInt(record.offset)}</td>
        <td>${fmtInt(record.span)}</td>
        <td>${esc(record.fp)}</td>
        ${hasAux ? `<td>${esc(record.aux)}</td>` : ''}
      </tr>
    `).join('');
    const bars = Math.min(records.length, 56);
    const stripBars = Array.from({ length: bars }, () => '<i></i>').join('');
    return `
      <div class="fp-strip" aria-hidden="true">${stripBars}</div>
      <div class="records-wrap" tabindex="0" role="region" aria-label="Stored interval records">
        <table class="records-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Offset (${esc(unit)})</th>
              <th scope="col">Span (${esc(unit)})</th>
              <th scope="col">Primary fingerprint</th>
              ${hasAux ? '<th scope="col">Auxiliary fingerprint</th>' : ''}
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="panel-note fp-note">Showing ${fmtInt(shown.length)} of ${fmtInt(records.length)} record${records.length === 1 ? '' : 's'}. Offsets are milliseconds, word positions, band rows, or byte positions for the file kind.</p>
    `;
  }

  function paintItem(item) {
    currentItem = item;
    const meta = item.meta ?? {};
    const warnings = Array.isArray(meta.warnings) ? meta.warnings : [];
    const formatParts = [];
    if (meta.format) formatParts.push(meta.format);
    if (meta.width && meta.height) formatParts.push(`${meta.width} × ${meta.height}`);
    if (meta.pages) formatParts.push(`${meta.pages} page${meta.pages === 1 ? '' : 's'}`);
    if (meta.wordCount) formatParts.push(`${fmtInt(meta.wordCount)} words`);
    if (meta.durationMs) formatParts.push(durationText(meta.durationMs));
    if (meta.frameCount) formatParts.push(`${fmtInt(meta.frameCount)} frames`);
    if (meta.extractor) formatParts.push(meta.extractor);

    const facts = [
      fact('Label', esc(item.label), true),
      fact('Kind', esc(kindLabel(item.kind))),
      fact('Registered', esc(fmtDate(item.createdAt))),
      fact('Interval', `${esc(intervalValueText(item.intervalValue, item.intervalUnit))} base, ${esc(intervalValueText(item.effectiveInterval, item.intervalUnit))} effective`),
      fact('Source', `${esc(fmtBytes(item.sizeBytes))} (${fmtInt(item.sizeBytes)} bytes)`),
      fact('Extractor', esc(formatParts.join(' · ') || 'n/a')),
      fact('Source SHA-256', esc(item.sha256), true),
      fact('Binary', `${esc(item.binary.path)} · ${esc(fmtBytes(item.binary.bytes))}`, true),
      fact('Binary SHA-256', esc(item.binary.sha256), true),
      fact('Copies blocked', `${fmtInt(item.usage?.rejections ?? 0)} rejected upload${item.usage?.rejections === 1 ? '' : 's'}${item.usage?.lastRejectedAt ? `, last ${esc(fmtDate(item.usage.lastRejectedAt))}` : ''}`),
    ];
    if (item.globalFp && item.globalFp !== '0000000000000000') {
      facts.splice(6, 0, fact('Global fingerprint', esc(item.globalFp), true));
    }

    const body = `
      ${actionError ? `<div class="banner-error" role="alert"><strong>Action failed</strong><p>${esc(actionError)}</p></div>` : ''}
      <dl class="detail-grid">${facts.join('')}</dl>
      ${warnings.length ? `<div class="detail-warning"><strong>Extractor notes:</strong> ${warnings.map(esc).join('; ')}</div>` : ''}
      <section class="detail-section" aria-labelledby="records-heading">
        <div class="detail-section-head">
          <h3 id="records-heading">Interval records</h3>
          <span class="mono">${fmtInt(item.recordCount)} record${item.recordCount === 1 ? '' : 's'} · ${esc(fmtBytes(item.binary.bytes))}</span>
        </div>
        ${recordsTable(item)}
      </section>
      <div class="detail-actions">
        <a class="btn btn-primary" href="/api/library/${encodeURIComponent(item.label)}/binary" download="${esc(item.binary.file)}">Download .hza</a>
        <button class="btn btn-secondary" type="button" data-action="copy-sha">Copy SHA-256</button>
        <span class="spacer"></span>
        ${confirmOpen ? '' : '<button class="btn btn-secondary" type="button" data-action="ask-remove">Remove signature</button>'}
        ${confirmOpen ? `
          <div class="detail-confirm" role="group" aria-label="Confirm signature removal">
            <p>Remove <strong class="mono">${esc(item.label)}</strong> and its binary from this library? Later uploads of this source will be registered as new.</p>
            <button class="btn btn-danger" type="button" data-action="confirm-remove" ${busy ? 'disabled' : ''}>${busy ? 'Removing...' : 'Confirm removal'}</button>
            <button class="btn btn-secondary" type="button" data-action="cancel-remove" ${busy ? 'disabled' : ''}>Keep signature</button>
          </div>
        ` : ''}
      </div>
    `;
    shell(
      `<span class="panel-kicker">${esc(kindLabel(item.kind))} signature</span><h2 id="detail-title">${esc(item.filename)}</h2><div class="detail-label">${esc(item.label)}</div>`,
      body,
    );
  }

  async function load(label) {
    try {
      const item = await api.item(label);
      if (currentLabel !== label) return;
      paintItem(item);
    } catch (error) {
      if (currentLabel !== label) return;
      paintError(label, error);
    }
  }

  async function open(label) {
    currentLabel = label;
    currentItem = null;
    confirmOpen = false;
    busy = false;
    actionError = null;
    paintLoading(label);
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('.detail-body')?.scrollTo(0, 0);
    await load(label);
  }

  dialog.addEventListener('click', async (event) => {
    if (event.target === dialog) {
      dialog.close();
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target || !dialog.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'close-detail') {
      dialog.close();
    } else if (action === 'retry-detail' && currentLabel) {
      paintLoading(currentLabel);
      await load(currentLabel);
    } else if (action === 'copy-sha' && currentItem) {
      const ok = await ctx.copyText(currentItem.sha256);
      ctx.showToast(ok ? 'Source SHA-256 copied' : 'Could not copy automatically. Select the hash text instead.', ok ? 'ok' : 'bad');
    } else if (action === 'ask-remove') {
      confirmOpen = true;
      actionError = null;
      paintItem(currentItem);
      dialog.querySelector('[data-action="confirm-remove"]')?.focus();
    } else if (action === 'cancel-remove') {
      confirmOpen = false;
      actionError = null;
      paintItem(currentItem);
      dialog.querySelector('[data-action="ask-remove"]')?.focus();
    } else if (action === 'confirm-remove' && currentItem && !busy) {
      const label = currentItem.label;
      busy = true;
      actionError = null;
      paintItem(currentItem);
      try {
        await api.remove(label);
        dialog.close();
        ctx.showToast(`Removed ${label} from the library`, 'ok');
        ctx.libraryChanged(label);
      } catch (error) {
        busy = false;
        actionError = error.message;
        paintItem(currentItem);
      }
    }
  });

  dialog.addEventListener('close', () => {
    currentLabel = null;
    currentItem = null;
    confirmOpen = false;
    busy = false;
    actionError = null;
  });

  return { open };
}
