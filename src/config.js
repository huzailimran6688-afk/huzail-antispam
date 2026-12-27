import path from 'node:path';

export const APP_NAME = 'Huzail Antispam';
export const ENGINE_NAME = 'Huzail Antispam';
export const ENGINE_VERSION = '0.1.0';
export const BINARY_ALGORITHM = 'interval-v2';

export const KINDS = Object.freeze({
  video: { code: 1, prefix: 'VID', label: 'Video', plural: 'videos' },
  audio: { code: 2, prefix: 'AUD', label: 'Audio', plural: 'audio files' },
  image: { code: 3, prefix: 'IMG', label: 'Image', plural: 'images' },
  document: { code: 4, prefix: 'DOC', label: 'Document', plural: 'documents' },
  binary: { code: 5, prefix: 'BIN', label: 'Binary', plural: 'binary files' },
});

export const KIND_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(KINDS).map(([kind, meta]) => [meta.code, kind])),
);

export const KIND_BY_PREFIX = Object.freeze(
  Object.fromEntries(Object.entries(KINDS).map(([kind, meta]) => [meta.prefix, kind])),
);

export const DEFAULTS = Object.freeze({
  port: 4310,
  host: '127.0.0.1',
  maxUploadBytes: 512 * 1024 * 1024,
  videoIntervalMs: 1000,
  maxVideoSamples: 1800,
  binaryChunkBytes: 1024 * 1024,
  sampleRate: 8000,
});

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Resolves engine settings from explicit options, environment variables, and defaults.
 * Explicit options win, so the engine can be embedded with isolated settings.
 */
export function resolveConfig(overrides = {}) {
  const env = process.env;
  const dataDir = path.resolve(
    overrides.dataDir ?? env.HUZAIL_ANTISPAM_DATA_DIR ?? path.join(process.cwd(), 'data'),
  );
  const maxUploadBytes = overrides.maxUploadBytes
    ?? (env.HUZAIL_ANTISPAM_MAX_UPLOAD_MB ? positiveNumber(env.HUZAIL_ANTISPAM_MAX_UPLOAD_MB, 0) * 1024 * 1024 : null)
    ?? DEFAULTS.maxUploadBytes;

  return {
    dataDir,
    libraryDir: path.join(dataDir, 'library'),
    tmpDir: path.join(dataDir, 'tmp'),
    dbPath: path.join(dataDir, 'antispam.sqlite'),
    port: positiveInteger(overrides.port ?? env.HUZAIL_ANTISPAM_PORT ?? env.PORT, DEFAULTS.port),
    host: overrides.host ?? env.HUZAIL_ANTISPAM_HOST ?? env.HOST ?? DEFAULTS.host,
    maxUploadBytes: Math.floor(maxUploadBytes),
    videoIntervalMs: positiveInteger(overrides.videoIntervalMs, positiveInteger(env.HUZAIL_ANTISPAM_VIDEO_INTERVAL_MS, DEFAULTS.videoIntervalMs)),
    maxVideoSamples: positiveInteger(overrides.maxVideoSamples, DEFAULTS.maxVideoSamples),
    binaryChunkBytes: positiveInteger(overrides.binaryChunkBytes, DEFAULTS.binaryChunkBytes),
    sampleRate: DEFAULTS.sampleRate,
    rules: overrides.rules ?? null,
    ffmpegPath: overrides.ffmpegPath ?? env.HUZAIL_ANTISPAM_FFMPEG_PATH ?? null,
  };
}

export function publicDefaults(config) {
  return {
    videoIntervalMs: config.videoIntervalMs,
    maxVideoSamples: config.maxVideoSamples,
    binaryChunkBytes: config.binaryChunkBytes,
    maxUploadBytes: config.maxUploadBytes,
    sampleRate: config.sampleRate,
  };
}
