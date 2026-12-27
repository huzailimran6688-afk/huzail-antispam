import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { ENGINE_NAME, ENGINE_VERSION, KINDS } from './config.js';
import { EngineError, sanitizeFilename } from './util.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(MODULE_DIR, '..', 'public');

class UploadTooLargeError extends Error {
  constructor(limitBytes) {
    super(`Upload exceeds the configured limit of ${Math.round(limitBytes / (1024 * 1024))} MB.`);
    this.name = 'UploadTooLargeError';
    this.code = 'UPLOAD_TOO_LARGE';
    this.status = 413;
  }
}

function decodeHeaderName(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function apiError(status, code, message) {
  return { error: { code, message } };
}

export function createApp(engine, options = {}) {
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (req, res) => {
    res.json(engine.health());
  });

  app.get('/api/meta', (req, res) => {
    res.json({
      app: 'Huzail Antispam',
      engine: ENGINE_NAME,
      version: ENGINE_VERSION,
      ...engine.meta(),
    });
  });

  app.get('/api/library', async (req, res, next) => {
    try {
      const kindRaw = typeof req.query.kind === 'string' ? req.query.kind : '';
      const kind = kindRaw && kindRaw !== 'all' ? kindRaw : null;
      if (kind && !KINDS[kind]) return res.status(400).json(apiError(400, 'INVALID_KIND', 'Unknown content kind.'));
      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
      const result = await engine.listLibrary({ kind, q });
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/library/:label', async (req, res, next) => {
    try {
      const item = await engine.getLibraryItem(req.params.label);
      if (!item) return res.status(404).json(apiError(404, 'LABEL_NOT_FOUND', 'No library signature has that label.'));
      return res.json(item);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/library/:label/binary', (req, res, next) => {
    const descriptor = engine.getBinaryDescriptor(req.params.label);
    if (!descriptor) return res.status(404).json(apiError(404, 'LABEL_NOT_FOUND', 'No library signature has that label.'));
    if (!fs.existsSync(descriptor.absolutePath)) return res.status(404).json(apiError(404, 'BINARY_MISSING', 'The signature binary is missing from the library folder.'));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${descriptor.downloadName}"`);
    return res.sendFile(descriptor.absolutePath, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  app.delete('/api/library/:label', async (req, res, next) => {
    try {
      const removed = await engine.removeLibrary(req.params.label);
      if (!removed) return res.status(404).json(apiError(404, 'LABEL_NOT_FOUND', 'No library signature has that label.'));
      return res.json({ removed: true, label: req.params.label, library: engine.health().library });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/scans', async (req, res, next) => {
    try {
      const items = await engine.recentScans(req.query.limit ?? 30);
      return res.json({ items });
    } catch (error) {
      return next(error);
    }
  });

  /**
   * Raw-body upload endpoint. The body is streamed straight to a temporary file
   * so large videos never sit in memory. Filename arrives as ?filename=... or
   * an x-file-name header. Optional: interval, register=false.
   */
  app.post('/api/scan', async (req, res, next) => {
    const tempPath = path.join(engine.config.tmpDir, `upload-${crypto.randomUUID()}.part`);
    let tempWritten = false;
    try {
      const contentLength = Number(req.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > engine.config.maxUploadBytes) {
        throw new UploadTooLargeError(engine.config.maxUploadBytes);
      }
      const rawName = typeof req.query.filename === 'string' && req.query.filename
        ? req.query.filename
        : decodeHeaderName(req.headers['x-file-name']);
      if (!rawName) {
        return res.status(400).json(apiError(400, 'FILENAME_REQUIRED', 'Provide the upload filename as ?filename=... or the x-file-name header.'));
      }
      const filename = sanitizeFilename(rawName);
      const intervalRaw = typeof req.query.interval === 'string' && req.query.interval !== '' ? req.query.interval : undefined;
      const registerRaw = typeof req.query.register === 'string' ? req.query.register.toLowerCase() : 'true';
      const register = !(registerRaw === 'false' || registerRaw === '0' || registerRaw === 'no');

      let received = 0;
      const limit = engine.config.maxUploadBytes;
      const limiter = new Transform({
        transform(chunk, encoding, callback) {
          received += chunk.length;
          if (received > limit) callback(new UploadTooLargeError(limit));
          else callback(null, chunk);
        },
      });
      await pipeline(req, limiter, fs.createWriteStream(tempPath, { flags: 'wx' }));
      tempWritten = true;

      if (received === 0) throw new EngineError('EMPTY_FILE', 'The file is empty. Upload a file with content.', 422);
      const result = await engine.scanFile(tempPath, { filename, register, interval: intervalRaw });
      return res.json(result);
    } catch (error) {
      return next(error);
    } finally {
      if (tempWritten || fs.existsSync(tempPath)) {
        await fsp.unlink(tempPath).catch(() => {});
      }
    }
  });

  app.use('/api', (req, res) => {
    res.status(404).json(apiError(404, 'NOT_FOUND', 'Unknown API endpoint.'));
  });

  app.use(express.static(publicDir, {
    index: 'index.html',
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      if (filePath.includes(`${path.sep}fonts${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  }));

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    let status = error.status ?? error.statusCode ?? 500;
    let code = error.code ?? 'INTERNAL_ERROR';
    let message = error.message ?? 'Unexpected server error.';
    if (error.type === 'entity.too.large') {
      status = 413;
      code = 'UPLOAD_TOO_LARGE';
    } else if (error.type === 'entity.parse.failed') {
      status = 400;
      code = 'INVALID_JSON';
      message = 'Request body is not valid JSON.';
    } else if (status >= 500) {
      code = code === 'ERR_ASSERTION' ? 'INTERNAL_ERROR' : code;
      message = `Engine error: ${error.message}`;
    }
    if (req.path.startsWith('/api/')) return res.status(status).json(apiError(status, String(code), message));
    return res.status(status).type('text/plain').send(message);
  });

  return app;
}

export function startServer({ engine, host = engine.config.host, port = engine.config.port, publicDir } = {}) {
  const app = createApp(engine, { publicDir });
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
      resolve({ app, server, port: actualPort, host, url: `http://${displayHost}:${actualPort}` });
    });
    server.once('error', reject);
  });
}

export async function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}
