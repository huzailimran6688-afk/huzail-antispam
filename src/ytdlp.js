import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFfmpegPath } from './extractors/media.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function ytDlpLocalPath() {
  return path.join(ROOT_DIR, 'tools', 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
}

export function findYtDlp() {
  const local = ytDlpLocalPath();
  const candidates = [process.env.HUZAIL_ANTISPAM_YTDLP_PATH, local, 'yt-dlp'].filter(Boolean);
  for (const candidate of candidates) {
    const isPath = candidate.includes('/') || candidate.includes('\\');
    if (isPath && !fs.existsSync(candidate)) continue;
    const check = spawnSync(candidate, ['--version'], { windowsHide: true, timeout: 8000, encoding: 'utf8' });
    if (check.status === 0) {
      return { path: candidate, version: (check.stdout || '').trim(), local: candidate === local };
    }
  }
  return null;
}

/**
 * Downloads one or more videos with yt-dlp and returns the resulting paths.
 * yt-dlp prints the final path of each file (after merge), which keeps the
 * caller independent of title sanitisation rules.
 */
export async function downloadYoutube(urls, options = {}) {
  const binary = options.ytdlpPath ?? process.env.HUZAIL_ANTISPAM_YTDLP_PATH ?? findYtDlp()?.path;
  if (!binary) throw new Error('yt-dlp was not found. Run "npm run tools:ytdlp" first.');
  const outDir = path.resolve(options.outDir ?? path.join(process.cwd(), 'demo-files', 'youtube'));
  await fsp.mkdir(outDir, { recursive: true });
  const maxHeight = Number(options.maxHeight) > 0 ? Number(options.maxHeight) : 480;
  const template = path.join(outDir, '%(title).80s [%(id)s].%(ext)s');
  const ffmpegDir = options.ffmpegDir ?? (() => {
    const ffmpeg = resolveFfmpegPath();
    return ffmpeg.includes('/') || ffmpeg.includes('\\') ? path.dirname(ffmpeg) : null;
  })();

  const args = [
    '--no-playlist', '--no-warnings', '--no-progress', '--newline',
    '--no-simulate', '--print', 'after_move:filepath',
    '-f', `bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${maxHeight}][ext=mp4]/b[height<=${maxHeight}]/b`,
    '--merge-output-format', 'mp4',
    '-o', template,
  ];
  if (ffmpegDir) args.push('--ffmpeg-location', ffmpegDir);
  if (options.cookiesFromBrowser) args.push('--cookies-from-browser', options.cookiesFromBrowser);
  args.push(...(options.extraArgs ?? []), ...urls);

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const files = [];
    child.stdout.on('data', (data) => {
      const text = data.toString();
      stdout += text;
      for (const line of text.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed && /\.(mp4|mkv|webm|mov|m4a|mp3|opus|wav)$/iu.test(trimmed)) {
          if (!files.includes(trimmed)) files.push(trimmed);
        }
      }
    });
    child.stderr.on('data', (data) => {
      stderr = `${stderr}${data.toString()}`.slice(-8000);
    });
    child.on('error', (error) => reject(new Error(`Could not start yt-dlp (${binary}): ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ files, stdout, stderr });
      } else {
        reject(new Error(`yt-dlp exited with code ${code}: ${stderr.trim() || stdout.trim().slice(-1000) || 'unknown error'}`));
      }
    });
  });
}
