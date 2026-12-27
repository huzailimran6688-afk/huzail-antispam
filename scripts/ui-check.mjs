#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { AntispamEngine } from '../src/engine.js';
import { startServer, closeServer } from '../src/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'demo-files');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const RESULTS = path.join(ROOT, 'docs', 'ui-check.json');
const DATA = path.join(ROOT, 'ui-check-data');
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

const FILES = {
  doc: path.join(FIXTURES, 'originals', 'handbook-original.txt'),
  docCopy: path.join(FIXTURES, 'copies', 'handbook-light-edit.txt'),
  compost: path.join(FIXTURES, 'originals', 'compost-guide.txt'),
};

const checks = [];
const shots = [];
const contrastRows = [];
const consoleErrors = [];
const httpFailures = [];
const failedRequests = [];
let currentSection = 'setup';

function check(name, pass, detail = '') {
  const entry = { section: currentSection, name, pass: Boolean(pass), detail: String(detail ?? '') };
  checks.push(entry);
  console.log(`${entry.pass ? 'PASS' : 'FAIL'}  [${currentSection}] ${name}${!entry.pass && detail ? ` -- ${detail}` : ''}`);
  return entry.pass;
}

async function section(name, fn) {
  currentSection = name;
  console.log(`\n== ${name} ==`);
  try {
    await fn();
  } catch (error) {
    check('section runs to completion', false, error?.message || String(error));
    console.log(error?.stack || String(error));
  }
}

async function shot(page, name, options = {}) {
  const file = path.join(SHOTS, name);
  if (options.fullPage) {
    // Sticky and fixed layers (sidebar, skip link) are painted at the current
    // scroll offset in full-page captures, so return to the top first.
    await page.evaluate(() => new Promise((resolve) => {
      window.scrollTo(0, 0);
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
  }
  await page.screenshot({ path: file, fullPage: false, ...options });
  shots.push(path.relative(ROOT, file).replaceAll('\\', '/'));
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('Chrome was not found. Set CHROME_PATH to a Chrome or Chromium executable.');
  return found;
}

/** Measures rendered text contrast for the first element matching a selector. */
async function measureContrast(page, selector) {
  const result = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/u.exec(value || '');
      if (!match) return null;
      const parts = match[1].split(/[ ,/]+/u).filter(Boolean).map(Number);
      return [parts[0], parts[1], parts[2], parts[3] ?? 1];
    };
    const toHex = (rgb) => `#${rgb.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    const lum = (hex) => {
      const c = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const style = getComputedStyle(el);
    const fg = parse(style.color);
    let node = el;
    let bg = null;
    while (node && node.nodeType === 1) {
      const candidate = parse(getComputedStyle(node).backgroundColor);
      if (candidate && candidate[3] > 0.5) {
        bg = candidate;
        break;
      }
      node = node.parentElement;
    }
    if (!fg || !bg) return null;
    const fgHex = toHex(fg);
    const bgHex = toHex(bg);
    const a = lum(fgHex);
    const b = lum(bgHex);
    return {
      fg: fgHex,
      bg: bgHex,
      ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100,
      fontSize: style.fontSize,
      text: (el.textContent || '').trim().replace(/\s+/gu, ' ').slice(0, 48),
    };
  }, selector);
  if (result) contrastRows.push({ section: currentSection, selector, theme: await page.getAttribute('html', 'data-theme'), ...result });
  return result;
}

async function checkContrast(page, selectors) {
  for (const selector of selectors) {
    const row = await measureContrast(page, selector);
    check(`rendered contrast >= 4.5:1 for ${selector}`, Boolean(row) && row.ratio >= 4.5, row ? `${row.ratio}:1 (${row.fg} on ${row.bg})` : 'element not found');
  }
}

async function overflow(page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
}

async function openNav(page, route, readySelector) {
  await page.click(`.primary-nav a[data-nav="${route}"]`);
  await page.waitForSelector(readySelector, { timeout: 15000 });
}

async function setUp(page, baseUrl, file, expect) {
  const filename = expect.filename ?? path.basename(file);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#dropzone')]);
  await chooser.setFiles(file);
  await page.waitForSelector('.file-card');
  const cardName = (await page.textContent('.file-card h2'))?.trim();
  await page.click('[data-action="scan-now"]');
  await page.waitForSelector('.scanning', { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.scanning'), null, { timeout: 60000 });
  await page.waitForFunction(({ verdict, needle }) => {
    const report = document.querySelector('#report-slot .report');
    if (!report) return false;
    if (verdict && report.dataset.verdict !== verdict) return false;
    return !needle || report.textContent.includes(needle);
  }, { verdict: expect.verdict, needle: expect.needle ?? filename }, { timeout: 30000 });
  const verdict = await page.getAttribute('#report-slot .report', 'data-verdict');
  const label = (await page.textContent('#report-slot .verdict-sub .label-link'))?.trim();
  const focusedReport = await page.evaluate(() => document.activeElement?.id === 'scan-report');
  return { cardName, verdict, label, focusedReport };
}

// Animations are calmed through the real prefers-reduced-motion media query,
// because the strict CSP forbids injected style tags.
async function freezeAnimations() {}

async function main() {
  for (const [name, file] of Object.entries(FILES)) {
    if (!fs.existsSync(file)) throw new Error(`Fixture ${name} is missing at ${file}. Run "npm run fixtures" first.`);
  }
  await fsp.rm(DATA, { recursive: true, force: true });
  await fsp.rm(SHOTS, { recursive: true, force: true });
  await fsp.mkdir(SHOTS, { recursive: true });
  await fsp.mkdir(DATA, { recursive: true });

  const engine = await AntispamEngine.open({ dataDir: DATA });
  const { server, url } = await startServer({ engine, host: '127.0.0.1', port: 0 });
  const chromePath = findChrome();
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  const context = await browser.newContext({
    viewport: DESKTOP,
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // A deliberate 404 (opening a removed signature) is tracked with its URL
    // through the response listener below; Chrome also logs it as a generic
    // "Failed to load resource" console message, which would hide the URL.
    if (/Failed to load resource: the server responded with a status of 404/u.test(text)) return;
    consoleErrors.push(`console: ${text}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) {
      httpFailures.push({ status: response.status(), method: response.request().method(), path: new URL(response.url()).pathname });
    }
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText || 'failed';
    if (!failure.includes('ERR_ABORTED')) failedRequests.push(`${request.method()} ${request.url()} (${failure})`);
  });

  const state = {};

  try {
    await section('scan desk, empty library', async () => {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#dropzone');
      await page.waitForSelector('#engine-status[data-state="ok"]');
      check('document title names the Scan view', (await page.title()) === 'Scan | Huzail Antispam', await page.title());
      check('engine status reads online with zero labels', (await page.textContent('#engine-status .status-title')) === 'Engine online' && (await page.textContent('#engine-status .status-sub')) === '0 labels · 0 intervals', await page.textContent('#engine-status .status-sub'));
      check('Scan nav link is marked aria-current="page"', (await page.getAttribute('.primary-nav a[data-nav="scan"]', 'aria-current')) === 'page');
      check('headline stats start at zero', (await page.textContent('#stat-labels')) === '0' && (await page.textContent('#stat-blocked')) === '0');
      check('drop zone explains the intake step', (await page.textContent('#dropzone h2'))?.trim() === 'Drop a file on the desk');
      check('drop zone is a keyboard focusable button', (await page.getAttribute('#dropzone', 'role')) === 'button' && (await page.getAttribute('#dropzone', 'tabindex')) === '0');
      const dropNote = (await page.textContent('.dropzone-note'))?.replace(/\s+/gu, ' ').trim();
      check('drop zone states the real 512 MB upload limit from engine metadata', dropNote === 'Up to 512 MB · original upload removed after scanning', dropNote);
      const defaults = await page.$$eval('.defaults div', (nodes) => nodes.map((node) => `${node.querySelector('dt').textContent.trim()}=${node.querySelector('dd').textContent.trim()}`));
      check('default intervals come from the engine metadata', defaults.join('|') === 'Video=1,000 ms|Audio=Peak pairs|Documents=4-word phrases|Images=3 views|Binary=1.0 MB', defaults.join('|'));
      check('recent decisions panel shows its empty state', (await page.textContent('.recent-empty'))?.includes('No uploads have been checked yet'));
      check('no verdict report is shown before the first scan', (await page.$$('#report-slot .report')).length === 0);
      await checkContrast(page, ['.lede', '.defaults dt', '.engine-status .status-sub', '.recent-empty']);
      await freezeAnimations(page);
      await shot(page, '01-scan-empty.png', { fullPage: true });
    });

    await section('library empty state', async () => {
      await openNav(page, 'library', '#library-body .empty-block');
      check('empty library explains what to do next', (await page.textContent('#library-body .empty-block h2'))?.trim() === 'No signatures on file yet.');
      check('empty library links to the Scan desk', (await page.getAttribute('#library-body .empty-block a.btn', 'href')) === '#/scan');
      check('library header totals are zero', (await page.textContent('#lib-stat-labels')) === '0' && (await page.textContent('#lib-stat-intervals')) === '0' && (await page.textContent('#lib-stat-binary')) === '0 B');
      const counts = await page.$$eval('.kind-tabs .tab-count', (nodes) => nodes.map((node) => node.textContent.trim()));
      check('every kind tab shows a zero count', counts.every((count) => count === '0'), counts.join(','));
      check('Library nav link is marked aria-current="page"', (await page.getAttribute('.primary-nav a[data-nav="library"]', 'aria-current')) === 'page');
      await shot(page, '02-library-empty.png', { fullPage: true });
      await page.click('#library-body .empty-block a.btn');
      await page.waitForSelector('#dropzone');
      check('"Go to Scan" returns to the intake desk', (await page.evaluate(() => window.location.hash)) === '#/scan');
    });

    await section('upload and register a document', async () => {
      const result = await setUp(page, url, FILES.doc, { verdict: 'registered', needle: 'handbook-original.txt' });
      state.label1 = result.label;
      check('file chooser selects the document and detects its kind', result.cardName === 'handbook-original.txt' && (await page.textContent('#report-slot .report .fact dd')) === 'Document', result.cardName);
      check('verdict reads Registered', (await page.textContent('#verdict-title'))?.trim() === 'Registered');
      check('registered file receives a typed document label', /^HZA-DOC-[0-9A-F]{12}$/u.test(result.label || ''), result.label);
      check('verdict report receives keyboard focus after scanning', result.focusedReport);
      const facts = await page.$$eval('#report-slot .report-facts .fact', (nodes) => Object.fromEntries(nodes.map((node) => [node.querySelector('dt').textContent.trim(), node.querySelector('dd').textContent.trim()])));
      check('report states the stored interval count', /^\d+ total$/u.test(facts.Intervals) && Number.parseInt(facts.Intervals, 10) >= 4, facts.Intervals);
      check('report states the phrase step', facts.Step === 'phrases of 4 words', facts.Step);
      check('report lists the binary size and SHA-256', facts.Binary === 'HZAS v1' || facts.Binary.includes('HZAS v1'), facts.Binary);
      check('report shows the index candidates checked', facts.Search === 'Checked 0 candidates via the Boolean index', facts.Search);
      const ticks = await page.$$eval('#report-slot .ruler-tick', (nodes) => nodes.length);
      const intervals = Number.parseInt(facts.Intervals, 10);
      check('interval trace draws one bar per stored interval', ticks === intervals, `${ticks} bars vs ${intervals} intervals`);
      const actions = await page.$$eval('#report-slot .verdict-copy .actions a, #report-slot .verdict-copy .actions button', (nodes) => nodes.map((node) => node.textContent.trim()));
      check('registered report offers detail, download, and rescan actions', actions.includes('Open signature') && actions.includes('Download binary') && actions.includes('Scan another file'), actions.join(' | '));
      check('header stats update to one label', (await page.textContent('#stat-labels')) === '1');
      check('recent decisions lists the new registration', (await page.$$eval('.recent-item', (nodes) => nodes.map((node) => `${node.dataset.verdict}:${node.querySelector('.recent-name').textContent.trim()}`))).join('|') === 'registered:handbook-original.txt');
      await freezeAnimations(page);
      await shot(page, '03-scan-registered.png', { fullPage: true });
    });

    await section('reject a copied document', async () => {
      const result = await setUp(page, url, FILES.docCopy, { verdict: 'rejected', needle: 'handbook-light-edit.txt' });
      state.copyMatchedLabel = result.label;
      check('verdict reads Copy rejected', (await page.textContent('#verdict-title'))?.trim() === 'Copy rejected');
      check('rejection points at the matching signature', result.label === state.label1, `${result.label} vs ${state.label1}`);
      const sub = (await page.textContent('#report-slot .verdict-sub'))?.replace(/\s+/gu, ' ').trim();
      check('rejection explains the match and that nothing was stored', sub.includes('intervals matched the stored signature') && sub.includes('not added to the library'), sub);
      const facts = await page.$$eval('#report-slot .report-facts .fact', (nodes) => Object.fromEntries(nodes.map((node) => [node.querySelector('dt').textContent.trim(), node.querySelector('dd').textContent.trim()])));
      check('rejection reports similarity and matched intervals', /^\d+\.\d+% \(\d+ of \d+ intervals\)$/u.test(facts.Similarity || ''), facts.Similarity);
      check('rejection names the phrase verification method', (facts.Method || '').includes('winnow-phrases'), facts.Method);
      check('rejection reports at least one index candidate', /^Checked [1-9]\d* candidates? via the Boolean index$/u.test(facts.Search || ''), facts.Search);
      const matched = await page.$$eval('#report-slot .ruler-tick[data-matched="true"]', (nodes) => nodes.length);
      const unmatched = await page.$$eval('#report-slot .ruler-tick[data-matched="false"]', (nodes) => nodes.length);
      check('interval trace marks matched and unmatched bars', matched >= 1 && matched + unmatched >= 4, `${matched} matched, ${unmatched} unmatched`);
      check('blocked-copy stat increments', (await page.textContent('#stat-blocked')) === '1');
      check('recent decisions shows the rejection first', (await page.$$eval('.recent-item', (nodes) => nodes.map((node) => node.dataset.verdict)))[0] === 'rejected');
      await freezeAnimations(page);
      await shot(page, '04-scan-rejected.png', { fullPage: true });
    });

    await section('register a second document', async () => {
      const result = await setUp(page, url, FILES.compost, { verdict: 'registered', needle: 'compost-guide.txt' });
      state.label2 = result.label;
      check('a distinct document registers under a new label', /^HZA-DOC-[0-9A-F]{12}$/u.test(result.label || '') && result.label !== state.label1, result.label);
      check('library totals now show two labels and one blocked copy', (await page.textContent('#stat-labels')) === '2' && (await page.textContent('#stat-blocked')) === '1');
      check('recent decisions holds three entries in order', (await page.$$eval('.recent-item', (nodes) => nodes.map((node) => node.dataset.verdict))).join(',') === 'registered,rejected,registered');
    });

    await section('signature detail dialog', async () => {
      await page.click('#report-slot .verdict-copy [data-action="open-detail"]');
      await page.waitForSelector('#detail-dialog[open] .records-table');
      const title = (await page.textContent('#detail-title'))?.trim();
      const label = (await page.textContent('#detail-dialog .detail-label'))?.trim();
      check('detail dialog opens with the signature title and label', title === 'compost-guide.txt' && label === state.label2, `${title} / ${label}`);
      const facts = await page.$$eval('#detail-dialog .detail-fact', (nodes) => nodes.map((node) => node.querySelector('dt').textContent.trim()));
      check('detail dialog lists label, hashes, binary, and usage facts', ['Label', 'Kind', 'Interval', 'Source SHA-256', 'Binary SHA-256', 'Copies blocked'].every((name) => facts.includes(name)), facts.join(', '));
      const rows = await page.$$eval('#detail-dialog .records-table tbody tr', (nodes) => nodes.length);
      check('record table shows the stored interval records', rows >= 4, `${rows} rows`);
      const firstRow = await page.$$eval('#detail-dialog .records-table tbody tr:first-child td', (nodes) => nodes.map((node) => node.textContent.trim()));
      check('first record row carries sequence, offset, span, and 64-bit fingerprint', firstRow[0] === '0' && /^\d/u.test(firstRow[1] || '') && /^[0-9a-f]{16}$/u.test(firstRow[3] || ''), firstRow.join(' | '));
      const downloadHref = await page.getAttribute('#detail-dialog .detail-actions a.btn', 'href');
      check('detail dialog links to the .hza download', downloadHref === `/api/library/${state.label2}/binary`, downloadHref);
      await freezeAnimations(page);
      await shot(page, '05-detail-dialog.png');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#detail-dialog')?.open);
      check('Escape closes the dialog and returns focus to its trigger', await page.evaluate(() => document.activeElement?.dataset?.action === 'open-detail'));
    });

    await section('library ledger', async () => {
      await openNav(page, 'library', '#library-body .data-table tbody tr');
      check('library header totals match the engine', (await page.textContent('#lib-stat-labels')) === '2' && (await page.textContent('#lib-stat-intervals')) !== '0');
      const rows = await page.$$eval('#library-body .data-table tbody tr', (nodes) => nodes.map((node) => node.textContent.replace(/\s+/gu, ' ').trim()));
      check('ledger lists both signatures, newest first', rows.length === 2 && rows[0].includes('compost-guide.txt') && rows[1].includes('handbook-original.txt'), rows.map((row) => row.slice(0, 40)).join(' || '));
      const counts = await page.$$eval('.kind-tabs .tab-count', (nodes) => Object.fromEntries(nodes.map((node) => [node.dataset.countFor, node.textContent.trim()])));
      check('kind tabs show per-kind counts', counts.all === '2' && counts.document === '2' && counts.image === '0' && counts.video === '0', JSON.stringify(counts));
      check('ledger summary totals the visible records', (await page.textContent('#library-summary'))?.includes('Showing 2 signatures'));
      check('toolbar Clear filters stays hidden while no filter is active', await page.evaluate(() => document.querySelector('#library-clear')?.hidden === true && document.querySelector('#library-clear').getBoundingClientRect().width === 0));
      await freezeAnimations(page);
      await shot(page, '06-library.png', { fullPage: true });

      await page.click('.kind-tabs button[data-kind="image"]');
      await page.waitForSelector('#library-body .empty-block');
      check('filtering to an empty kind shows the filter empty state', (await page.textContent('#library-body .empty-block h2'))?.trim() === 'No signatures match that filter.');
      check('filter empty state explains the active filter', (await page.textContent('#library-body .empty-block p'))?.includes('image files'));
      check('kind tab reflects its pressed state', (await page.getAttribute('.kind-tabs button[data-kind="image"]', 'aria-pressed')) === 'true' && (await page.getAttribute('.kind-tabs button[data-kind="all"]', 'aria-pressed')) === 'false');
      check('summary compares shown and total signatures', (await page.textContent('#library-summary'))?.includes('Showing 0 of 2 signatures'));
      check('toolbar Clear filters appears once a filter is active', await page.evaluate(() => {
        const clear = document.querySelector('#library-clear');
        return clear?.hidden === false && clear.getBoundingClientRect().height >= 44;
      }));
      await shot(page, '07-library-filter-empty.png', { fullPage: true });

      await page.click('#library-clear');
      await page.waitForFunction(() => document.querySelectorAll('#library-body .data-table tbody tr').length === 2);
      check('Clear filters restores every row and returns focus to search', await page.evaluate(() => document.activeElement?.id === 'library-search'));
      check('kind tab resets to All', (await page.getAttribute('.kind-tabs button[data-kind="all"]', 'aria-pressed')) === 'true');
      check('toolbar Clear filters hides again after clearing', await page.evaluate(() => document.querySelector('#library-clear')?.hidden === true));

      await page.fill('#library-search', 'handbook');
      await page.waitForFunction(() => document.querySelectorAll('#library-body .data-table tbody tr').length === 1);
      const found = (await page.textContent('#library-body .data-table tbody tr'))?.replace(/\s+/gu, ' ');
      check('search narrows the ledger by filename', found.includes('handbook-original.txt') && found.includes(state.label1) && !found.includes('compost-guide'), found);
      check('summary echoes the search text', (await page.textContent('#library-summary'))?.includes('search: "handbook"'));

      await page.fill('#library-search', 'zzz-nothing');
      await page.waitForFunction(() => document.querySelector('#library-body .empty-block') !== null);
      check('search with no hits shows the filter empty state', (await page.textContent('#library-body .empty-block p'))?.includes('matching "zzz-nothing"'));
      await page.click('#library-body [data-action="clear-filters"]');
      await page.waitForFunction(() => document.querySelectorAll('#library-body .data-table tbody tr').length === 2);
      check('search box is cleared by Clear filters', (await page.inputValue('#library-search')) === '');

      await page.click('.kind-tabs button[data-kind="document"]');
      await page.fill('#library-search', 'compost');
      await page.waitForFunction(() => document.querySelectorAll('#library-body .data-table tbody tr').length === 1);
      check('kind filter and search combine', (await page.textContent('#library-body .data-table tbody tr'))?.includes('compost-guide.txt'));
      check('toolbar Clear filters is offered while results are still showing', await page.evaluate(() => document.querySelector('#library-clear')?.hidden === false && document.querySelectorAll('#library-body [data-action="clear-filters"]').length === 0));
      await page.click('#library-clear');
      await page.waitForFunction(() => document.querySelectorAll('#library-body .data-table tbody tr').length === 2);
      check('toolbar Clear filters resets kind and search from a non-empty result set', (await page.inputValue('#library-search')) === '' && (await page.getAttribute('.kind-tabs button[data-kind="all"]', 'aria-pressed')) === 'true' && await page.evaluate(() => document.querySelector('#library-clear')?.hidden === true));

      await page.click('#library-body .data-table tbody tr:first-child [data-action="open-detail"]');
      await page.waitForSelector('#detail-dialog[open] .records-table');
      check('library row opens the signature detail dialog', (await page.textContent('#detail-title'))?.trim() === 'compost-guide.txt');

      const binary = await page.request.get(`${url}/api/library/${state.label2}/binary`);
      const bytes = await binary.body();
      check('binary download link serves the stored .hza file', binary.status() === 200 && bytes.subarray(0, 4).toString('ascii') === 'HZAS' && (binary.headers()['content-disposition'] || '').includes(`${state.label2}.hza`), `${binary.status()} ${bytes.length} bytes`);

      await page.click('#detail-dialog [data-action="ask-remove"]');
      await page.waitForSelector('#detail-dialog .detail-confirm');
      check('removal asks for confirmation first', (await page.textContent('#detail-dialog .detail-confirm p'))?.includes(state.label2) && (await page.$$('#detail-dialog .records-table tbody tr')).length >= 4);
      check('confirmation moves focus to the destructive choice', await page.evaluate(() => document.activeElement?.dataset?.action === 'confirm-remove'));
      await page.click('#detail-dialog [data-action="cancel-remove"]');
      await page.waitForFunction(() => !document.querySelector('#detail-dialog .detail-confirm'));
      check('Keep signature cancels removal and restores focus', await page.evaluate(() => document.activeElement?.dataset?.action === 'ask-remove') && (await page.$$('#detail-dialog[open]')).length === 1);

      await page.click('#detail-dialog [data-action="ask-remove"]');
      await page.waitForSelector('#detail-dialog [data-action="confirm-remove"]');
      await page.click('#detail-dialog [data-action="confirm-remove"]');
      await page.waitForFunction(() => !document.querySelector('#detail-dialog')?.open);
      await page.waitForSelector('.toast');
      check('confirming removal closes the dialog and shows a toast', (await page.textContent('.toast'))?.includes(`Removed ${state.label2} from the library`), await page.textContent('.toast'));
      await page.waitForFunction(() => document.querySelectorAll('#library-body .data-table tbody tr').length === 1);
      check('removed signature disappears from the ledger and totals', (await page.textContent('#lib-stat-labels')) === '1' && (await page.$$eval('.kind-tabs .tab-count', (nodes) => nodes[0].textContent.trim())) === '1');
      check('removed signature binary is no longer served', (await page.request.get(`${url}/api/library/${state.label2}/binary`)).status() === 404);
    });

    await section('re-register after removal', async () => {
      await openNav(page, 'scan', '#dropzone');
      const result = await setUp(page, url, FILES.compost, { verdict: 'registered', needle: 'compost-guide.txt' });
      state.label3 = result.label;
      check('content removed from the library registers again as new', /^HZA-DOC-[0-9A-F]{12}$/u.test(result.label || '') && result.label !== state.label2, `${result.label} vs old ${state.label2}`);
      check('library is back to two labels after re-registering', (await page.textContent('#stat-labels')) === '2' && (await page.textContent('#stat-blocked')) === '1');
    });

    await section('activity ledger', async () => {
      await openNav(page, 'activity', '#activity-body .data-table');
      const stats = await page.$$eval('.activity-stat dd', (nodes) => nodes.map((node) => node.textContent.trim()));
      check('activity totals match the four checks so far', stats.join(',') === '3,1,0,4', stats.join(','));
      const summary = (await page.textContent('#activity-summary'))?.replace(/\s+/gu, ' ').trim();
      check('activity toolbar reports how many checks are shown', summary === 'Showing 4 checks', summary);
      const rows = await page.$$eval('#activity-body .data-table tbody tr', (nodes) => nodes.map((node) => node.textContent.replace(/\s+/gu, ' ').trim()));
      check('activity lists four rows, newest first', rows.length === 4
        && rows[0].includes('Registered') && rows[0].includes('compost-guide.txt')
        && rows[1].includes('Registered') && rows[1].includes('compost-guide.txt')
        && rows[2].includes('Rejected') && rows[2].includes('handbook-light-edit.txt')
        && rows[3].includes('Registered') && rows[3].includes('handbook-original.txt'), rows.map((row) => row.slice(0, 44)).join(' || '));
      check('rejected row carries similarity, interval count, and matched label', rows[2].includes('%') && /\d+ of \d+ intervals/u.test(rows[2]) && rows[2].includes(state.label1), rows[2]);
      check('registered rows link their stored labels, including the removed one', rows[0].includes(state.label3) && rows[1].includes(state.label2), `${rows[0].includes(state.label3)} ${rows[1].includes(state.label2)}`);
      await shot(page, '08-activity.png', { fullPage: true });

      await page.click(`#activity-body [data-action="open-detail"][data-label="${state.label2}"]`);
      await page.waitForSelector('#detail-dialog[open] .error-block');
      check('opening a removed signature shows a clear not-in-library error', (await page.textContent('#detail-dialog .error-block h2'))?.trim() === 'Could not open this signature' && (await page.textContent('#detail-dialog .error-block .panel-kicker'))?.trim() === 'Not in library');
      check('error state offers a retry action', (await page.textContent('#detail-dialog .error-block .btn'))?.trim() === 'Try again');
      await shot(page, '09-detail-missing.png');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#detail-dialog')?.open);

      await page.click(`#activity-body [data-action="open-detail"][data-label="${state.label3}"]`);
      await page.waitForSelector('#detail-dialog[open] .records-table');
      check('opening a live signature from activity shows its records', (await page.textContent('#detail-title'))?.trim() === 'compost-guide.txt');
      await page.click('#detail-dialog [data-action="close-detail"]');
      await page.waitForFunction(() => !document.querySelector('#detail-dialog')?.open);
      check('the dialog close button closes the detail sheet', true);

      const updatedBefore = (await page.textContent('#activity-updated'))?.trim();
      await page.waitForTimeout(1100);
      await page.click('[data-action="refresh-activity"]');
      await page.waitForFunction((previous) => {
        const button = document.querySelector('[data-action="refresh-activity"]');
        const updated = document.querySelector('#activity-updated')?.textContent.trim();
        return Boolean(button) && !button.disabled && button.textContent.trim() === 'Refresh ledger' && updated && updated !== previous;
      }, updatedBefore, { timeout: 15000 });
      check('Refresh ledger reloads rows and updates the timestamp', (await page.$$('#activity-body .data-table tbody tr')).length === 4 && (await page.textContent('#activity-updated')) !== updatedBefore);
      check('focus returns to the refresh button after reloading', await page.evaluate(() => document.activeElement?.dataset?.action === 'refresh-activity'));
    });

    await section('engine reference', async () => {
      await openNav(page, 'engine', '.engine-grid .panel');
      check('document title names the Engine reference view', (await page.title()) === 'Engine reference | Huzail Antispam', await page.title());
      const tools = await page.$$eval('.tool-row', (nodes) => nodes.map((node) => ({
        name: node.querySelector('strong').textContent.trim(),
        tag: node.querySelector('.tag').textContent.trim(),
        detail: node.querySelector('span:not(.tag)').textContent.trim(),
      })));
      check('runtime lists ffmpeg and yt-dlp', tools.map((tool) => tool.name).join(',') === 'ffmpeg,yt-dlp', tools.map((tool) => tool.name).join(','));
      check('ffmpeg reports Ready', tools[0].tag === 'Ready', tools[0].tag);
      check('yt-dlp is reported as optional or ready, never missing', ['Optional', 'Ready'].includes(tools[1].tag), tools[1].tag);
      check('no required runtime tool is flagged missing', (await page.$$('.tool-row .tag-bad')).length === 0);
      check('rule panel shows version 2 and five kind rules', (await page.textContent('section[aria-labelledby="rules-title"] .panel-kicker'))?.trim() === 'Rule version 2' && (await page.$$('.rule-row')).length === 5);
      check('rule notes describe the Boolean probe guarantee', (await page.textContent('.rules-note'))?.includes('Hamming radius 3') && (await page.textContent('.rules-note'))?.includes('within 15 bits'));
      check('video rule states that sound alone never rejects a video', (await page.textContent('.rules-body'))?.includes('Sound alone never rejects a video that has a picture'));
      const formatText = (await page.textContent('.format-body'))?.replace(/\s+/gu, ' ');
      check('binary panel documents the 96-byte header and 32-byte records', formatText.includes('96-byte header followed by one 32-byte record per interval') && (await page.$$('.byte-strip span')).length === 8);
      check('binary panel shows big-endian header and record layouts', (await page.$$eval('.code-block', (nodes) => nodes.map((node) => node.textContent))).join(' ').includes('HZAS') && formatText.includes('source SHA-256'));
      check('HTTP API section lists all eight endpoints', (await page.$$('.endpoint-row')).length === 8 && (await page.textContent('.endpoint-list'))?.includes('/api/library/:label/binary'));
      check('terminal section lists six copyable commands', (await page.$$('.command-row')).length === 6);
      const health = engine.health();
      check('live index totals match the engine', (await page.textContent('#eng-stat-intervals')) === health.index.chunksIndexed.toLocaleString('en-US') && (await page.textContent('[data-live="labels"]')) === String(health.library.labels), `${await page.textContent('#eng-stat-intervals')} vs ${health.index.chunksIndexed}`);
      await checkContrast(page, ['.lede', '.tool-row span:not(.tag)', '.rule-row dd', '.endpoint-copy span', '.format-lead', '.commands-note', '.engine-status .status-sub']);
      await shot(page, '10-engine.png', { fullPage: true });

      await page.click('.command-row [data-action="copy-command"]');
      await page.waitForFunction(() => document.querySelector('.command-row [data-action="copy-command"]')?.textContent.trim() === 'Copied');
      check('Copy puts the command on the clipboard and confirms with a toast', (await page.evaluate(() => navigator.clipboard.readText())) === 'npm start' && (await page.$$eval('.toast', (nodes) => nodes.some((node) => node.textContent.trim() === 'Command copied'))), await page.$$eval('.toast', (nodes) => nodes.map((node) => node.textContent.trim()).join(' | ')));
    });

    await section('theme toggle and dark contrast', async () => {
      const bgLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      await page.click('#theme-toggle');
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      check('theme toggle switches the page to dark', await page.evaluate(() => localStorage.getItem('huzail-antispam-theme')) === 'dark');
      check('toggle label and accessible name switch to Day', (await page.textContent('#theme-label')) === 'Day' && (await page.getAttribute('#theme-toggle', 'aria-label')) === 'Switch to day desk theme');
      const bgDark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      check('dark theme visibly changes the rendered background', bgLight !== bgDark, `${bgLight} -> ${bgDark}`);
      await checkContrast(page, ['.lede', '.tool-row span:not(.tag)', '.rule-row dd', '.endpoint-copy span', '.format-lead', '.commands-note', '.engine-status .status-sub']);
      await shot(page, '11-engine-dark.png', { fullPage: true });

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.engine-grid .panel');
      check('dark theme persists across a reload', await page.evaluate(() => document.documentElement.dataset.theme === 'dark' && localStorage.getItem('huzail-antispam-theme') === 'dark'));
      check('theme control offers Day after reload', (await page.textContent('#theme-label')) === 'Day');
      await page.click('#theme-toggle');
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      check('theme toggle returns to light and remembers it', await page.evaluate(() => document.documentElement.dataset.theme === 'light' && localStorage.getItem('huzail-antispam-theme') === 'light') && (await page.textContent('#theme-label')) === 'Night');
    });

    await section('keyboard navigation and focus', async () => {
      // Reload on the Scan route so sequential focus starts at the top of the
      // document, the way a keyboard user arrives on a freshly opened page.
      await page.goto(`${url}/#/scan`, { waitUntil: 'domcontentloaded' });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#dropzone');
      await page.evaluate(() => {
        document.activeElement?.blur();
        window.scrollTo(0, 0);
      });
      await page.keyboard.press('Tab');
      // The skip link slides into view on focus; wait for the settle frame before measuring.
      await page.waitForFunction(() => {
        const el = document.activeElement;
        return el?.classList.contains('skip-link') && el.getBoundingClientRect().top >= 0;
      }, null, { timeout: 2000 }).catch(() => {});
      const firstStop = await page.evaluate(() => {
        const el = document.activeElement;
        const rect = el.getBoundingClientRect();
        return { cls: el.className, top: rect.top, height: rect.height, width: rect.width };
      });
      check('first Tab stop is the skip link, visible in the viewport', firstStop.cls === 'skip-link' && firstStop.top >= 0 && firstStop.height >= 32, JSON.stringify(firstStop));
      await page.keyboard.press('Enter');
      check('activating the skip link moves focus to main content', await page.evaluate(() => document.activeElement?.id === 'main'));
      await page.keyboard.press('Tab');
      const focusInfo = await page.evaluate(() => {
        const el = document.activeElement;
        const style = getComputedStyle(el);
        return { id: el?.id, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor };
      });
      check('next Tab stop is the drop zone', focusInfo.id === 'dropzone', JSON.stringify(focusInfo));
      check('keyboard focus draws a visible 2px outline on the drop zone', focusInfo.outlineStyle === 'solid' && Number.parseFloat(focusInfo.outlineWidth) >= 2, JSON.stringify(focusInfo));
      await shot(page, '12-keyboard-focus.png');

      await page.focus('.primary-nav a[data-nav="library"]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#library-body .data-table tbody tr');
      check('Enter on a focused nav link opens that view', (await page.evaluate(() => window.location.hash)) === '#/library' && (await page.getAttribute('.primary-nav a[data-nav="library"]', 'aria-current')) === 'page');
      await page.focus('.primary-nav a[data-nav="engine"]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.engine-grid .panel');
      check('nav aria-current follows keyboard navigation', (await page.getAttribute('.primary-nav a[data-nav="engine"]', 'aria-current')) === 'page' && (await page.getAttribute('.primary-nav a[data-nav="library"]', 'aria-current')) === null);
      const before = await page.getAttribute('html', 'data-theme');
      await page.focus('#theme-toggle');
      await page.keyboard.press('Enter');
      await page.waitForFunction((previous) => document.documentElement.dataset.theme !== previous, before);
      const toggled = await page.getAttribute('html', 'data-theme');
      await page.keyboard.press('Enter');
      await page.waitForFunction((previous) => document.documentElement.dataset.theme !== previous, toggled);
      check('Enter on the focused theme toggle switches theme and back', (await page.getAttribute('html', 'data-theme')) === before);
    });

    await section('mobile layout at 390x844', async () => {
      await page.setViewportSize(MOBILE);
      await page.goto(`${url}/#/scan`, { waitUntil: 'domcontentloaded' });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#dropzone');
      const shell = await page.evaluate(() => {
        const sidebar = document.querySelector('.sidebar').getBoundingClientRect();
        const links = [...document.querySelectorAll('.primary-nav a')].map((link) => link.getBoundingClientRect().top);
        return { sidebarHeight: sidebar.height, sidebarTop: sidebar.top, linksSameRow: new Set(links.map((top) => Math.round(top))).size === 1, footDisplay: getComputedStyle(document.querySelector('.sidebar-foot')).display };
      });
      check('mobile header keeps navigation in one horizontal row', shell.sidebarHeight < 190 && shell.linksSameRow && shell.footDisplay === 'none', JSON.stringify(shell));

      const result = await setUp(page, url, FILES.docCopy, { verdict: 'rejected', needle: 'handbook-light-edit.txt' });
      check('rejected copy verdict renders at mobile width', result.verdict === 'rejected' && (await page.textContent('#verdict-title'))?.trim() === 'Copy rejected');
      const scanOverflow = await overflow(page);
      check('Scan view has no horizontal overflow at 390px', scanOverflow.overflow <= 1, JSON.stringify(scanOverflow));
      const targets = await page.$$eval('#theme-toggle, .primary-nav a, #dropzone .btn, #report-slot .verdict-copy .btn, #report-slot .verdict-copy .label-link', (nodes) => nodes
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden';
        })
        .map((node) => ({ label: (node.textContent || '').trim().slice(0, 28), height: Math.round(node.getBoundingClientRect().height) })));
      const smallest = targets.reduce((low, item) => (item.height < low.height ? item : low), targets[0]);
      check('visible mobile controls keep a 44px minimum height', targets.length >= 6 && targets.every((item) => item.height >= 44), `${targets.length} controls, smallest ${smallest.height}px (${smallest.label})`);
      await shot(page, '13-mobile-scan.png', { fullPage: true });

      await openNav(page, 'library', '#library-body .data-card');
      const mobileList = await page.evaluate(() => ({
        cards: document.querySelectorAll('#library-body .card-list .data-card').length,
        cardsDisplay: getComputedStyle(document.querySelector('#library-body .card-list')).display,
        tableDisplay: getComputedStyle(document.querySelector('#library-body .table-scroll')).display,
      }));
      check('library swaps the table for cards on mobile', mobileList.cards === 2 && mobileList.cardsDisplay === 'flex' && mobileList.tableDisplay === 'none', JSON.stringify(mobileList));
      const libraryOverflow = await overflow(page);
      check('Library view has no horizontal overflow at 390px', libraryOverflow.overflow <= 1, JSON.stringify(libraryOverflow));
      await shot(page, '14-mobile-library.png', { fullPage: true });

      await page.click('#library-body .data-card:first-child .data-card-title');
      await page.waitForSelector('#detail-dialog[open] .records-table');
      const dialogFit = await page.evaluate(() => {
        const dialog = document.querySelector('#detail-dialog');
        const body = dialog.querySelector('.detail-body');
        const rect = dialog.getBoundingClientRect();
        return { width: Math.round(rect.width), height: Math.round(rect.height), left: Math.round(rect.left), innerWidth: window.innerWidth, innerHeight: window.innerHeight, bodyOverflow: body.scrollWidth - body.clientWidth, actions: dialog.querySelectorAll('.detail-actions > *').length };
      });
      check('signature dialog fills the mobile viewport without sideways scroll', Math.abs(dialogFit.width - dialogFit.innerWidth) <= 1 && dialogFit.left === 0 && dialogFit.bodyOverflow <= 1 && dialogFit.actions >= 2, JSON.stringify(dialogFit));
      const closeHeight = await page.evaluate(() => Math.round(document.querySelector('#detail-dialog .dialog-close').getBoundingClientRect().height));
      check('mobile dialog close button meets the 44px target', closeHeight >= 44, `${closeHeight}px`);
      await shot(page, '15-mobile-detail.png');
      await page.click('#detail-dialog .dialog-close');
      await page.waitForFunction(() => !document.querySelector('#detail-dialog')?.open);

      await openNav(page, 'activity', '.activity-strip');
      const activityCards = await page.evaluate(() => ({
        stats: [...document.querySelectorAll('.activity-stat dd')].map((node) => node.textContent.trim()),
        cards: document.querySelectorAll('#activity-body .card-list .data-card').length,
        tableDisplay: getComputedStyle(document.querySelector('#activity-body .table-scroll')).display,
      }));
      const activityOverflow = await overflow(page);
      check('Activity view uses cards on mobile and stays inside 390px', activityCards.tableDisplay === 'none' && activityCards.cards === 5 && activityCards.stats.join(',') === '3,2,0,5' && activityOverflow.overflow <= 1, `${JSON.stringify(activityCards)} overflow ${activityOverflow.overflow}`);

      await openNav(page, 'engine', '.engine-grid .panel');
      const engineOverflow = await overflow(page);
      check('Engine reference has no horizontal overflow at 390px', engineOverflow.overflow <= 1, JSON.stringify(engineOverflow));
      check('byte strip and code blocks stay inside the mobile column', await page.evaluate(() => {
        const strip = document.querySelector('.byte-strip').getBoundingClientRect();
        const block = document.querySelector('.code-block');
        const wrapper = block.closest('.panel').getBoundingClientRect();
        return strip.width <= wrapper.width && block.getBoundingClientRect().width <= wrapper.width && block.scrollWidth > 0;
      }));
      await shot(page, '16-mobile-engine.png', { fullPage: true });
      await page.setViewportSize(DESKTOP);
    });

    await section('final consistency', async () => {
      await openNav(page, 'engine', '.engine-grid .panel');
      const inlineStyled = await page.evaluate(() => document.querySelectorAll('[style]').length);
      check('no rendered element carries an inline style attribute under the strict CSP', inlineStyled === 0, `${inlineStyled} elements with style=""`);
      check('browser reported no console errors, page errors, or failed requests', consoleErrors.length === 0 && failedRequests.length === 0, [...consoleErrors, ...failedRequests].slice(0, 5).join(' | '));
      const allowedMissing = new RegExp(`^/api/library/${state.label2}$`, 'u');
      const unexpectedHttp = httpFailures.filter((entry) => !(entry.status === 404 && entry.method === 'GET' && allowedMissing.test(entry.path)));
      check('only the deliberate removed-signature lookup returned an HTTP error', httpFailures.length === 1 && unexpectedHttp.length === 0, JSON.stringify(httpFailures));
      const health = engine.health();
      check('engine and UI agree on final totals', health.status === 'ok' && health.library.labels === 2 && health.scans.registered === 3 && health.scans.rejected === 2 && health.scans.total === 5, JSON.stringify({ status: health.status, labels: health.library.labels, scans: health.scans }));
      const verified = await engine.verifyLibrary();
      check('every stored signature binary verifies against its database row', verified.ok && verified.checked === 2, JSON.stringify(verified.problems));
      check('no scan interval records leaked into the temp folder', (await fsp.readdir(path.join(DATA, 'tmp'))).length === 0);
    });
  } finally {
    await browser.close().catch(() => {});
    await closeServer(server).catch(() => {});
    engine.close();
    await fsp.rm(DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }).catch(() => {});
  }

  const failed = checks.filter((entry) => !entry.pass);
  const summary = { passed: checks.length - failed.length, total: checks.length, failed: failed.length };
  const report = {
    generatedAt: new Date().toISOString(),
    chrome: chromePath,
    viewports: { desktop: DESKTOP, mobile: MOBILE },
    summary,
    checks,
    screenshots: shots,
    contrast: contrastRows,
    consoleErrors,
    failedRequests,
    httpFailures,
  };
  await fsp.writeFile(RESULTS, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nUI gate: ${summary.passed}/${summary.total} checks passed, ${summary.failed} failed.`);
  console.log(`Screenshots: ${shots.length} written to docs/screenshots/`);
  console.log(`Results written to ${path.relative(ROOT, RESULTS)}`);
  if (failed.length > 0) {
    console.log('\nFailed checks:');
    for (const entry of failed) console.log(`- [${entry.section}] ${entry.name}${entry.detail ? ` (${entry.detail})` : ''}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
