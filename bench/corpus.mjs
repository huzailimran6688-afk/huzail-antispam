// Builds a labelled test set for measuring accuracy, into bench-data/.
//
// Sources: the videos in demo-files/youtube (npm run demo:youtube) and prose from
// installed packages. Every source item gets one of four roles, in rotation:
//   tune/known, tune/unseen, test/known, test/unseen
// "known" items are registered and then altered into copies that should be
// rejected. "unseen" items are never registered and must be accepted.
// Thresholds are tuned on "tune" only; "test" is what gets reported.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { probeMedia, resolveFfmpegPath } from '../src/extractors/media.js';

// libvips caches by path, and frames are rewritten under the same name.
sharp.cache(false);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'bench-data');
const run = promisify(execFile);
const ffmpeg = async (args) => {
  if (await fs.access(args.at(-1)).then(() => !args.at(-1).endsWith('.png'), () => false)) return;
  await run(resolveFfmpegPath(), ['-y', '-v', 'error', '-nostdin', ...args], { windowsHide: true, maxBuffer: 1 << 26 });
};
const ROLES = [['tune', 'known'], ['tune', 'unseen'], ['test', 'known'], ['test', 'unseen']];
const items = [];

let seed = 20261227;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

async function pool(jobs, width = 4) {
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < jobs.length) await jobs[next++]();
  }));
}

function add(kind, index, transform, file) {
  const [split, role] = ROLES[index % 4];
  items.push({ kind, source: `${kind}-${index}`, split, role, transform, file: path.relative(OUT, file).replaceAll('\\', '/') });
  return { split, role };
}

const VIDEO = {
  reencode: ['-vf', 'scale=320:-2', '-crf', '32'],
  bright: ['-vf', 'eq=brightness=0.08:contrast=1.15'],
  crop10: ['-vf', 'crop=iw*0.9:ih*0.9,scale=640:-2'],
  letterbox: ['-vf', 'scale=640:-2,pad=iw:ih+120:0:60'],
  watermark: ['-vf', 'drawbox=x=iw*0.68:y=ih*0.06:w=iw*0.28:h=ih*0.14:color=white:t=fill'],
  mirror: ['-vf', 'hflip'],
  trim: ['-ss', '1.3'],
  speed: ['-vf', 'setpts=PTS/1.05', '-af', 'atempo=1.05'],
};
const AUDIO = {
  mp3: ['-c:a', 'libmp3lame', '-b:a', '64k'],
  quiet: ['-af', 'volume=0.4', '-c:a', 'libmp3lame', '-b:a', '128k'],
  trim: ['-ss', '1.3', '-c:a', 'libmp3lame', '-b:a', '128k'],
  noise: ['-filter_complex', 'anoisesrc=amplitude=0.01:seed=7[n];[0:a][n]amix=inputs=2:duration=first:normalize=0', '-c:a', 'libmp3lame', '-b:a', '128k'],
  speed: ['-af', 'atempo=1.05', '-c:a', 'libmp3lame', '-b:a', '128k'],
};

async function media() {
  const dir = path.join(ROOT, 'demo-files', 'youtube');
  const sources = (await fs.readdir(dir)).filter((name) => name.endsWith('.mp4')).sort();
  const cuts = [];
  for (const name of sources) {
    const file = path.join(dir, name);
    const seconds = (await probeMedia(file)).durationMs / 1000;
    for (let at = 2; at + 12 <= seconds; at += 13) cuts.push({ file, at });
  }
  const jobs = cuts.map(({ file, at }, index) => async () => {
    const base = path.join(OUT, 'video', `${index}`);
    const clip = `${base}.mp4`;
    await ffmpeg(['-ss', String(at), '-t', '12', '-i', file, '-vf', 'scale=640:-2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', clip]);
    const { role } = add('video', index, 'original', clip);
    if (role === 'known') {
      for (const [name, args] of Object.entries(VIDEO)) {
        const out = `${base}-${name}.mp4`;
        await ffmpeg(['-i', clip, ...args, '-c:v', 'libx264', '-preset', 'veryfast', ...(args.includes('-crf') ? [] : ['-crf', '26']), '-c:a', 'aac', out]);
        add('video', index, name, out);
      }
    }
    const wav = path.join(OUT, 'audio', `${index}.wav`);
    await ffmpeg(['-i', clip, '-vn', '-ac', '1', '-ar', '22050', wav]);
    add('audio', index, 'original', wav);
    if (role === 'known') {
      for (const [name, args] of Object.entries(AUDIO)) {
        const out = path.join(OUT, 'audio', `${index}-${name}.mp3`);
        await ffmpeg(['-i', wav, ...args, out]);
        add('audio', index, name, out);
      }
    }
  });
  await pool(jobs);
  return sources;
}

const mark = (w, h) => Buffer.from(`<svg width="${w}" height="${h}"><rect x="${w * 0.62}" y="${h * 0.8}" width="${w * 0.34}" height="${h * 0.14}" fill="white" opacity="0.85"/><text x="${w * 0.64}" y="${h * 0.9}" font-size="${h * 0.08}" font-family="Arial">BUY NOW</text></svg>`);
const IMAGE = {
  resize: (s) => s.resize({ width: 320 }).jpeg({ quality: 75 }),
  jpeg30: (s) => s.jpeg({ quality: 30 }),
  bright: (s) => s.modulate({ brightness: 1.2, saturation: 0.8 }).jpeg(),
  gray: (s) => s.grayscale().jpeg(),
  watermark: (s, w, h) => s.composite([{ input: mark(w, h) }]).jpeg(),
  crop5: (s, w, h) => s.extract({ left: Math.round(w * 0.025), top: Math.round(h * 0.025), width: Math.round(w * 0.95), height: Math.round(h * 0.95) }).jpeg(),
  crop15: (s, w, h) => s.extract({ left: Math.round(w * 0.075), top: Math.round(h * 0.075), width: Math.round(w * 0.85), height: Math.round(h * 0.85) }).jpeg(),
  border: (s) => s.extend({ top: 40, bottom: 40, left: 40, right: 40, background: '#ffffff' }).jpeg(),
  mirror: (s) => s.flop().jpeg(),
  rotate3: (s) => s.rotate(3, { background: '#000000' }).jpeg(),
};

async function images() {
  const videos = items.filter((i) => i.kind === 'video' && i.transform === 'original');
  let index = 0;
  for (const video of videos) {
    for (const at of [2.5, 8.5]) {
      const file = path.join(OUT, 'image', `${index}.png`);
      await ffmpeg(['-ss', String(at), '-i', path.join(OUT, video.file), '-frames:v', '1', file]);
      // Flat frames (fades, black) carry no picture to match on.
      const { channels } = await sharp(file).stats();
      if (Math.max(...channels.map((c) => c.stdev)) < 12) continue;
      const { role } = add('image', index, 'original', file);
      if (role === 'known') {
        const { width, height } = await sharp(file).metadata();
        for (const [name, change] of Object.entries(IMAGE)) {
          const out = path.join(OUT, 'image', `${index}-${name}.jpg`);
          await change(sharp(file), width, height).toFile(out);
          add('image', index, name, out);
        }
      }
      index += 1;
    }
  }
}

const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const shingles = (list) => new Set(list.slice(4).map((_, i) => list.slice(i, i + 5).join(' ')));

async function prose() {
  const found = [];
  const walk = async (dir, depth) => {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) await walk(full, depth + 1);
      else if (/\.(md|markdown)$/iu.test(entry.name) && !/licen[cs]e|changelog|history/iu.test(entry.name)) found.push(full);
    }
  };
  await walk(path.join(ROOT, 'node_modules'), 0);
  const kept = [];
  for (const file of found) {
    const text = await fs.readFile(file, 'utf8');
    const list = words(text);
    if (list.length < 250 || list.length > 4000) continue;
    const set = shingles(list);
    // Drop near-duplicate sources, or a correct match would be scored as false.
    if (kept.some((other) => [...set].filter((s) => other.set.has(s)).length > 0.15 * Math.min(set.size, other.set.size))) continue;
    kept.push({ text, set });
    if (kept.length === 240) break;
  }
  const vocabulary = kept.flatMap((k) => words(k.text).slice(0, 40));
  const pick = () => vocabulary[Math.floor(random() * vocabulary.length)];
  const edit = (share) => (text) => text.split(/(\s+)/u).map((part) => (part.trim() && random() < share ? pick() : part)).join('');
  const changes = {
    edit5: edit(0.05),
    edit15: edit(0.15),
    edit30: edit(0.3),
    excerpt: (text) => {
      const parts = text.split(/(?<=\s)/u);
      const start = Math.floor(random() * parts.length * 0.5);
      return parts.slice(start, start + Math.ceil(parts.length / 2)).join('');
    },
    shuffled: (text) => text.split(/\n\s*\n/u).map((p) => [random(), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p).join('\n\n'),
    padded: (text) => `${Array.from({ length: 150 }, pick).join(' ')}\n\n${text}`,
  };
  for (const [index, { text }] of kept.entries()) {
    const file = path.join(OUT, 'document', `${index}.txt`);
    await fs.writeFile(file, text);
    const { role } = add('document', index, 'original', file);
    if (role !== 'known') continue;
    for (const [name, change] of Object.entries(changes)) {
      const out = path.join(OUT, 'document', `${index}-${name}.txt`);
      await fs.writeFile(out, change(text));
      add('document', index, name, out);
    }
  }
}

// Encoded clips are reused between runs; pass --fresh to rebuild everything.
if (process.argv.includes('--fresh')) await fs.rm(OUT, { recursive: true, force: true });
for (const kind of ['video', 'audio', 'image', 'document']) await fs.mkdir(path.join(OUT, kind), { recursive: true });
const videos = await media();
await images();
await prose();
items.sort((a, b) => a.file.localeCompare(b.file, 'en', { numeric: true }));
await fs.writeFile(path.join(OUT, 'manifest.json'), JSON.stringify({ videos: videos.length, hash: crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex'), items }, null, 1));
const count = (kind) => items.filter((i) => i.kind === kind).length;
console.log('video', count('video'), 'audio', count('audio'), 'image', count('image'), 'document', count('document'));
