import { api } from './api.js';
import { createDetailSheet } from './detail.js';
import { copyText, errorMarkup } from './ui.js';
import { mountScan } from './views/scan.js';
import { mountLibrary } from './views/library.js';
import { mountActivity } from './views/activity.js';
import { mountEngine } from './views/engine.js';

const ROUTES = {
  scan: { title: 'Scan', mount: mountScan },
  library: { title: 'Library', mount: mountLibrary },
  activity: { title: 'Activity', mount: mountActivity },
  engine: { title: 'Engine reference', mount: mountEngine },
};

const viewEl = document.getElementById('view');
const mainEl = document.getElementById('main');
const statusEl = document.getElementById('engine-status');
const themeButton = document.getElementById('theme-toggle');
const themeLabel = document.getElementById('theme-label');
const announcer = document.getElementById('sr-announcer');
const toastRegion = document.getElementById('toast-region');
const dialog = document.getElementById('detail-dialog');
const navLinks = [...document.querySelectorAll('.primary-nav a[data-nav]')];

const state = { health: null, lastScan: null };
let currentToken = 0;
let cleanupView = null;

function announce(message) {
  announcer.textContent = '';
  window.setTimeout(() => {
    announcer.textContent = message;
  }, 30);
}

function showToast(message, tone = 'ok') {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.tone = tone;
  toast.textContent = message;
  while (toastRegion.children.length >= 3) toastRegion.firstElementChild.remove();
  toastRegion.appendChild(toast);
  window.setTimeout(() => toast.remove(), 3600);
}

function setStatus(mode, title, sub) {
  statusEl.dataset.state = mode;
  statusEl.querySelector('.status-title').textContent = title;
  statusEl.querySelector('.status-sub').textContent = sub;
}

function renderOfflineStatus() {
  setStatus('offline', 'Engine unreachable', 'Start the server to reconnect');
}

function renderStatus(health) {
  if (!health) {
    renderOfflineStatus();
    return;
  }
  const ok = health.status === 'ok';
  if (ok) {
    const labels = Number(health.library.labels) || 0;
    const intervals = Number(health.library.intervals) || 0;
    setStatus('ok', 'Engine online', `${labels} label${labels === 1 ? '' : 's'} · ${intervals.toLocaleString('en-US')} intervals`);
  } else {
    const count = health.warnings?.length ?? 0;
    setStatus('degraded', 'Engine degraded', `${count} warning${count === 1 ? '' : 's'} · check Engine reference`);
  }
}

async function refreshHealth() {
  try {
    const health = await api.health();
    state.health = health;
    renderStatus(health);
    return health;
  } catch {
    renderOfflineStatus();
    return null;
  }
}

const ctx = {
  state,
  isCurrent: (token) => token === currentToken,
  setHealth(health) {
    state.health = health;
    renderStatus(health);
  },
  refreshHealth,
  openDetail: (label) => detail.open(label),
  showToast,
  announce,
  copyText,
  libraryChanged(label) {
    window.dispatchEvent(new CustomEvent('antispam:library-changed', { detail: { label } }));
  },
};

const detail = createDetailSheet({ dialog, ctx });

// Theme

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  const label = next === 'light' ? 'Night' : 'Day';
  themeLabel.textContent = label;
  themeButton.setAttribute('aria-label', `Switch to ${label.toLowerCase()} desk theme`);
  themeButton.title = `Switch to ${label.toLowerCase()} desk theme`;
}

applyTheme(document.documentElement.dataset.theme);

themeButton.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try {
    window.localStorage.setItem('huzail-antispam-theme', next);
  } catch {
    // Theme still applies for this page when storage is blocked.
  }
  announce(`${next === 'dark' ? 'Night' : 'Day'} desk theme on`);
});

// Router

function routeFromHash() {
  const cleaned = window.location.hash.replace(/^#\/?/, '').replace(/\/+$/u, '').toLowerCase();
  return cleaned.split(/[?&]/u)[0] || '';
}

function setActiveNav(route) {
  for (const link of navLinks) {
    if (link.dataset.nav === route) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function bootMarkup(text) {
  return `<div class="boot-line"><span class="interval-loader" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>${text}</span></div>`;
}

let routeRendered = false;

async function renderRoute() {
  const firstPaint = !routeRendered;
  routeRendered = true;
  const requested = routeFromHash();
  const route = ROUTES[requested] ? requested : 'scan';
  if (requested !== route || !window.location.hash.startsWith('#/')) {
    window.history.replaceState(null, '', `#/${route}`);
  }
  const token = ++currentToken;
  if (cleanupView) {
    try {
      cleanupView();
    } catch {
      // Cleanup is best effort when the previous view already released its listeners.
    }
    cleanupView = null;
  }
  setActiveNav(route);
  document.title = `${ROUTES[route].title} | Huzail Antispam`;
  const mountRoot = document.createElement('div');
  mountRoot.className = 'view-mount';
  mountRoot.innerHTML = bootMarkup('Opening...');
  viewEl.replaceChildren(mountRoot);
  window.scrollTo(0, 0);
  // On a freshly opened page focus stays at the top so the skip link is the
  // first Tab stop. Later hash navigations move focus to main so the new view
  // is announced and the next Tab starts inside it.
  if (!firstPaint) mainEl.focus({ preventScroll: true });
  announce(`${ROUTES[route].title} view`);

  try {
    const cleanup = await ROUTES[route].mount(mountRoot, ctx, token);
    const release = typeof cleanup === 'function' ? cleanup : null;
    if (token === currentToken) cleanupView = release;
    else release?.();
  } catch (error) {
    if (token !== currentToken) return;
    viewEl.innerHTML = `<div class="panel">${errorMarkup({
      kicker: 'View failed',
      title: 'Could not open this view',
      message: error?.message || 'An unexpected error interrupted the view.',
      action: 'Try again',
      actionAttr: 'data-action="retry-route"',
    })}</div>`;
  }
}

window.addEventListener('hashchange', renderRoute);

viewEl.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action="retry-route"]');
  if (target) renderRoute();
});

const skipLink = document.querySelector('.skip-link');
skipLink?.addEventListener('click', (event) => {
  event.preventDefault();
  mainEl.focus({ preventScroll: true });
  mainEl.scrollIntoView({ block: 'start' });
  announce('Skipped to main content');
});

window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

refreshHealth();
renderRoute();
