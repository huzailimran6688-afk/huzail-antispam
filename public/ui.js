export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function fmtInt(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString('en-US') : '0';
}

export function fmtBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(value >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

export function fmtPct(value, digits = 1) {
  const number = Number(value);
  return Number.isFinite(number) ? `${(number * 100).toFixed(digits)}%` : 'n/a';
}

export function fmtDate(ms) {
  if (!ms) return 'n/a';
  return new Date(ms).toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function fmtShortDate(ms) {
  if (!ms) return 'n/a';
  return new Date(ms).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtClock(ms) {
  if (!ms) return 'n/a';
  return new Date(ms).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function timeAgo(ms) {
  if (!ms) return 'n/a';
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return fmtShortDate(ms);
}

export const KIND_LABEL = Object.freeze({
  video: 'Video',
  audio: 'Audio',
  image: 'Image',
  document: 'Document',
  binary: 'Binary',
});

export function kindLabel(kind) {
  return KIND_LABEL[kind] ?? String(kind ?? 'File');
}

export function unitLabel(unit) {
  if (unit === 'pairs') return 'peak pairs';
  return unit || '';
}

export function intervalValueText(value, unit) {
  if (unit === 'ms') return value >= 1000 && value % 1000 === 0 ? `${fmtInt(value / 1000)} s` : `${fmtInt(value)} ms`;
  if (unit === 'bytes') return fmtBytes(value);
  if (unit === 'words') return `${fmtInt(value)}-word phrases`;
  if (unit === 'views') return `${fmtInt(value)} views`;
  if (unit === 'pairs') return `${fmtInt(value)} ms windows`;
  return `${fmtInt(value)} ${unitLabel(unit)}`;
}

export function stepText(scan) {
  const unit = scan.intervalUnit;
  if (unit === 'ms') return `${fmtInt(scan.effectiveInterval)} ms apart`;
  if (unit === 'words') return `phrases of ${fmtInt(scan.interval)} words`;
  if (unit === 'views') return `${fmtInt(scan.effectiveInterval)} views of the picture`;
  if (unit === 'pairs') return 'pairs of spectral peaks';
  if (unit === 'bytes') return `${fmtBytes(scan.effectiveInterval)} per chunk`;
  return `${fmtInt(scan.effectiveInterval)} ${unitLabel(unit)}`;
}

export function methodLabel(method) {
  return {
    'sha256-exact': 'SHA-256 exact bytes',
    'winnow-phrases': 'Shared phrases',
    'phash-whole': 'pHash whole image',
    'phash-cropped': 'pHash cropped view',
    'phash-mirrored': 'pHash mirrored',
    'frame-phash': 'Frame pHash',
    'audio-landmarks': 'Audio landmarks',
    'frame+audio': 'Frames + audio',
    'byte-window-exact': 'Byte windows, exact',
  }[method] ?? method ?? 'n/a';
}

export function formatOffset(unit, offset) {
  const value = Number(offset) || 0;
  if (unit === 'ms' || unit === 'pairs') {
    const total = Math.max(0, Math.round(value / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }
  if (unit === 'bytes') return fmtBytes(value);
  if (unit === 'words') return `word ${fmtInt(value + 1)}`;
  if (unit === 'views') return `view ${fmtInt(value + 1)}`;
  return fmtInt(value);
}

export function rulerLabel(result) {
  const scan = result.scan;
  if (result.verdict === 'rejected') {
    return `${fmtInt(result.match.matchedIntervals)} matched, ${fmtInt(Math.max(0, result.match.totalIntervals - result.match.matchedIntervals))} unmatched`;
  }
  return `${fmtInt(scan.totalIntervals)} stored interval${scan.totalIntervals === 1 ? '' : 's'}`;
}

export function rulerAxis(result) {
  const scan = result.scan;
  const intervals = scan.intervals ?? [];
  if (intervals.length === 0) return { start: '0', end: 'n/a' };
  const first = intervals[0];
  const last = intervals[intervals.length - 1];
  const endValue = Number(last.offset) + Number(last.span);
  return { start: formatOffset(scan.intervalUnit, first.offset), end: formatOffset(scan.intervalUnit, endValue) };
}

export function formatIntervalHint(kind, defaults) {
  if (!defaults) return 'Leave blank to use the default for the detected file type.';
  if (kind === 'video') return `Milliseconds between frame samples. Default: ${fmtInt(defaults.videoIntervalMs)} ms. Allowed: 200 to 3,600,000.`;
  if (kind === 'binary') return `Bytes in each exact chunk. Default: ${fmtBytes(defaults.binaryChunkBytes)}. Allowed: 1 KB to 64 MB.`;
  if (kind === 'audio' || kind === 'document' || kind === 'image') return 'This file type has no interval setting. Leave blank.';
  return 'Select a file to see the unit for its type. Leave blank for the default.';
}

const EXT_KINDS = [
  ['video', ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'mpg', 'mpeg', 'ts', 'm2ts', 'mts', '3gp', '3g2', 'ogv', 'vob']],
  ['audio', ['mp3', 'wav', 'flac', 'aac', 'ogg', 'oga', 'opus', 'm4a', 'wma', 'aiff', 'aif', 'amr', 'mka']],
  ['image', ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif', 'svg', 'ico']],
  ['document', ['pdf', 'docx', 'html', 'htm', 'xhtml', 'txt', 'md', 'markdown', 'rst', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'rtf', 'tex', 'log', 'yaml', 'yml', 'srt', 'vtt', 'ini', 'conf']],
];

const EXT_MAP = new Map();
for (const [kind, extensions] of EXT_KINDS) {
  for (const extension of extensions) EXT_MAP.set(extension, kind);
}

export function detectKind(filename) {
  const match = /\.([a-z0-9]+)$/iu.exec(String(filename ?? ''));
  if (!match) return 'binary';
  return EXT_MAP.get(match[1].toLowerCase()) ?? 'binary';
}

export function markStale(root, token, ctx) {
  return !root.isConnected || !ctx.isCurrent(token);
}

export function debounce(fn, wait) {
  let timer = null;
  const wrapped = (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => window.clearTimeout(timer);
  return wrapped;
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection-based fallback for browsers without clipboard permission.
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'clipboard-proxy';
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

export function loadingMarkup(text) {
  return `
    <div class="loading-block" role="status">
      <span class="interval-loader" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <span>${esc(text)}</span>
    </div>
  `;
}

export function errorMarkup({ kicker = 'Request failed', title, message, action = 'Retry', actionAttr = 'data-action="retry"' }) {
  return `
    <div class="error-block" role="alert">
      <span class="panel-kicker">${esc(kicker)}</span>
      <h2>${esc(title)}</h2>
      <p>${esc(message)}</p>
      <button class="btn btn-secondary" type="button" ${actionAttr}>${esc(action)}</button>
    </div>
  `;
}
