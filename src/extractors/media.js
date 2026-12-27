import { execFile, spawn } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import { createLandmarker, WINDOW_MS } from './landmarks.js';
import { pictureViews, VIEW_SIDE } from './views.js';

export function resolveFfmpegPath(config = {}) {
  const bundled = typeof ffmpegStatic === 'string' ? ffmpegStatic : null;
  return config.ffmpegPath || process.env.HUZAIL_ANTISPAM_FFMPEG_PATH || bundled || 'ffmpeg';
}

// Uploads are untrusted. ffmpeg may only open local files, and only these real
// media containers, so a playlist or concat script dressed up as a video cannot
// make it read other files or contact other machines.
export const SAFE_INPUT = [
  '-protocol_whitelist', 'file,pipe',
  '-format_whitelist', 'mov,matroska,webm,avi,flv,asf,mpeg,mpegts,mpegvideo,ogg,wav,mp3,flac,aac,aiff,amr',
];
const FFMPEG_TIME_LIMIT_MS = 30 * 60 * 1000;

export function pickEffectiveInterval(baseMs, durationMs, maxSamples) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return baseMs;
  const needed = Math.ceil((durationMs / maxSamples) / 50) * 50;
  return Math.max(baseMs, needed);
}

function runFfmpeg(config, args, onStdout) {
  return new Promise((resolve, reject) => {
    const binary = resolveFfmpegPath(config);
    let child;
    try {
      child = spawn(binary, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(new Error(`Could not start ffmpeg (${binary}): ${error.message}`));
      return;
    }
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error('ffmpeg took longer than 30 minutes and was stopped.'));
    }, FFMPEG_TIME_LIMIT_MS);
    timer.unref();
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    child.on('error', (error) => fail(new Error(`Could not start ffmpeg (${binary}): ${error.message}`)));
    child.stderr.on('data', (data) => {
      stderr = `${stderr}${data.toString()}`.slice(-4000);
    });
    child.stdout.on('data', (chunk) => {
      try {
        onStdout(chunk);
      } catch (error) {
        child.kill();
        fail(error);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      if (code === 0) {
        settled = true;
        resolve();
      } else {
        fail(new Error(`ffmpeg exited with code ${code}: ${stderr.trim() || 'unknown error'}`));
      }
    });
  });
}

/**
 * Reads duration and streams from the banner ffmpeg prints for an input. Every
 * pattern is anchored to the start of a line, so text inside a file's own
 * metadata (always printed after a key and colon) cannot pose as a stream.
 */
export function parseProbe(text) {
  const format = /^Input #0, (.+?), from /mu.exec(text)?.[1] ?? null;
  if (!format) return null;
  const streams = [...text.matchAll(/^\s*Stream #0:\d+[^\n]*?: (Video|Audio): (\w+)([^\n]*)/gmu)];
  const video = streams.find((m) => m[1] === 'Video' && !m[3].includes('(attached pic)'));
  const audio = streams.find((m) => m[1] === 'Audio');
  const size = video ? /, (\d{2,5})x(\d{2,5})/u.exec(video[3]) : null;
  const time = /^\s*Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/mu.exec(text);
  return {
    durationMs: time ? Math.round((Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3])) * 1000) : 0,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
    videoCodec: video?.[2] ?? null,
    audioCodec: audio?.[2] ?? null,
    formatName: format,
  };
}

export function probeMedia(filePath, config = {}) {
  return new Promise((resolve, reject) => {
    // With no output ffmpeg exits non-zero after describing the input.
    execFile(resolveFfmpegPath(config), ['-hide_banner', '-nostdin', ...SAFE_INPUT, '-i', filePath], {
      maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 60000,
    }, (error, stdout, stderr) => {
      const probe = parseProbe(String(stderr));
      if (probe) resolve(probe);
      else reject(new Error(`ffmpeg could not read the file: ${String(stderr || error?.message).trim().slice(-400)}`));
    });
  });
}

const FRAME_BYTES = VIEW_SIDE * VIEW_SIDE;
const FRAME_SCALES = [1, 0.86];
/** Record channel, stored in aux: 0 full frame, 1 audio landmark, 2 cropped frame. */
export const CHANNEL = Object.freeze({ frame: 0n, landmark: 1n, crop: 2n });

async function extractFrames(filePath, config, effectiveMs, maxSamples) {
  const frames = [];
  let carry = Buffer.alloc(0);
  const fps = (1000 / effectiveMs).toFixed(6);
  await runFfmpeg(config, [
    ...SAFE_INPUT, '-i', filePath,
    '-an', '-sn', '-dn',
    '-vf', `fps=${fps},scale=${VIEW_SIDE}:${VIEW_SIDE}:flags=bilinear,format=gray`,
    '-frames:v', String(maxSamples),
    '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1',
  ], (chunk) => {
    carry = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
    let offset = 0;
    while (carry.length - offset >= FRAME_BYTES && frames.length < maxSamples) {
      frames.push(pictureViews(carry.subarray(offset, offset + FRAME_BYTES), FRAME_SCALES));
      offset += FRAME_BYTES;
    }
    carry = carry.subarray(offset);
  });
  return frames;
}

/** Streams 8 kHz mono PCM from ffmpeg into audio landmarks. */
async function extractLandmarks(filePath, config) {
  const landmarker = createLandmarker();
  let odd = Buffer.alloc(0);
  await runFfmpeg(config, [
    ...SAFE_INPUT, '-i', filePath,
    '-vn', '-sn', '-dn',
    '-ac', '1', '-ar', String(config.sampleRate),
    '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1',
  ], (chunk) => {
    const bytes = odd.length ? Buffer.concat([odd, chunk]) : chunk;
    const whole = bytes.length >> 1;
    const samples = new Int16Array(whole);
    for (let i = 0; i < whole; i += 1) samples[i] = bytes.readInt16LE(i * 2);
    odd = bytes.subarray(whole * 2);
    landmarker.push(samples);
  });
  return landmarker.finish();
}

const landmarkRecords = (marks, from) => marks.map((mark, i) => ({
  seq: from + i, offset: mark.offset, span: WINDOW_MS, fp: mark.fp, aux: CHANNEL.landmark,
}));

async function extractAudioCore(filePath, probe, config) {
  const chunks = landmarkRecords(await extractLandmarks(filePath, config), 0);
  if (chunks.length === 0) throw new Error('Audio is silent or too short to fingerprint.');
  return {
    kind: 'audio',
    interval: WINDOW_MS,
    intervalUnit: 'pairs',
    effectiveInterval: WINDOW_MS,
    chunks,
    globalFp: 0n,
    meta: {
      extractor: 'audio-landmarks',
      format: probe.formatName,
      durationMs: probe.durationMs,
      audioCodec: probe.audioCodec,
      width: null,
      height: null,
      chunkCount: chunks.length,
      warnings: [],
    },
  };
}

/**
 * A video is sampled once a second. Each sample stores a pHash of the frame and
 * of its centre crop, and the sound track is stored as audio landmarks.
 */
export async function extractVideo(filePath, filename, config, options = {}) {
  const probe = await probeMedia(filePath, config);
  if (!probe.hasVideo) {
    const result = await extractAudioCore(filePath, probe, config);
    result.meta.warnings.push('no video stream: fingerprinted with the audio extractor');
    return result;
  }

  const baseMs = options.intervalOverride ?? config.videoIntervalMs;
  const effectiveMs = pickEffectiveInterval(baseMs, probe.durationMs, config.maxVideoSamples);
  const warnings = [];
  const frames = await extractFrames(filePath, config, effectiveMs, config.maxVideoSamples);
  if (frames.length === 0) throw new Error('No video frames could be decoded.');
  const chunks = [];
  frames.forEach((views, sample) => views.forEach((view, crop) => chunks.push({
    seq: chunks.length,
    offset: Math.round(sample * effectiveMs),
    span: effectiveMs,
    fp: view.fp,
    aux: crop ? CHANNEL.crop : CHANNEL.frame,
    mirror: view.mirror,
  })));

  let landmarks = 0;
  if (probe.hasAudio) {
    try {
      const records = landmarkRecords(await extractLandmarks(filePath, config), chunks.length);
      landmarks = records.length;
      for (const record of records) chunks.push(record);
    } catch (error) {
      warnings.push(`audio signature skipped: ${String(error.message || error).slice(0, 220)}`);
    }
  }

  return {
    kind: 'video',
    interval: baseMs,
    intervalUnit: 'ms',
    effectiveInterval: effectiveMs,
    chunks,
    globalFp: 0n,
    meta: {
      extractor: 'phash-video',
      format: probe.formatName,
      durationMs: probe.durationMs,
      width: probe.width,
      height: probe.height,
      videoCodec: probe.videoCodec,
      audioCodec: probe.audioCodec,
      hasAudio: probe.hasAudio,
      baseIntervalMs: baseMs,
      effectiveIntervalMs: effectiveMs,
      frameCount: frames.length,
      landmarks,
      chunkCount: chunks.length,
      warnings,
    },
  };
}

export async function extractAudio(filePath, filename, config) {
  const probe = await probeMedia(filePath, config);
  return extractAudioCore(filePath, probe, config);
}
