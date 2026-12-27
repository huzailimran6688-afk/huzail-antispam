import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { AntispamEngine } from '../src/engine.js';
import { resolveFfmpegPath } from '../src/extractors/media.js';

/** Deterministic pseudo-random bytes so fixtures are reproducible across runs. */
export function deterministicBytes(seed, length) {
  const out = Buffer.alloc(length);
  let state = (seed >>> 0) || 0x9e3779b9;
  for (let i = 0; i < length; i += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out[i] = state & 0xff;
  }
  return out;
}

/** A sentence-shaped document with unique vocabulary, long enough for several word windows. */
export function makeProse(seed, paragraphs = 14) {
  const subjects = ['archivist', 'navigator', 'botanist', 'librarian', 'surveyor', 'engineer', 'cartographer', 'curator'];
  const verbs = ['catalogued', 'measured', 'sketched', 'indexed', 'repaired', 'labelled', 'packed', 'audited'];
  const objects = ['ledger', 'specimen', 'blueprint', 'almanac', 'crate', 'manifest', 'journal', 'schematic'];
  const places = ['north pier', 'glasshouse', 'reading room', 'lower vault', 'seed library', 'map table'];
  const lines = [];
  for (let p = 0; p < paragraphs; p += 1) {
    const pick = (list) => list[(seed + p * 7 + lines.length * 3) % list.length];
    const words = [];
    for (let s = 0; s < 5; s += 1) {
      words.push(`The ${pick(subjects)} ${pick(verbs)} the ${pick(objects)} near the ${pick(places)} during round ${seed}-${p}-${s}.`);
    }
    lines.push(words.join(' '));
  }
  return lines.join('\n\n');
}

export async function makeTempDir(t, prefix = 'hzas-test-') {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  return dir;
}

export async function openTestEngine(t, options = {}) {
  const dataDir = options.dataDir ?? await makeTempDir(t, 'hzas-data-');
  const engine = await AntispamEngine.open({ ...options, dataDir });
  t.after(async () => {
    try {
      engine.close();
    } catch {
      // Already closed by the test.
    }
  });
  return { engine, dataDir };
}

const POSTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="620" viewBox="0 0 900 620">
  <rect width="900" height="620" fill="#f2eadb"/>
  <rect x="0" y="0" width="900" height="26" fill="#1e4d3f"/>
  <circle cx="715" cy="196" r="132" fill="#dc5a3c"/>
  <rect x="590" y="302" width="250" height="238" fill="#1e4d3f"/>
  <g fill="#f2eadb">
    <rect x="624" y="342" width="30" height="158"/>
    <rect x="674" y="386" width="30" height="114"/>
    <rect x="724" y="322" width="30" height="178"/>
    <rect x="774" y="402" width="30" height="98"/>
  </g>
  <text x="62" y="130" font-family="Georgia, serif" font-size="68" font-weight="700" fill="#1b1a17">NORTHWIND</text>
  <text x="64" y="196" font-family="Arial, sans-serif" font-size="35" letter-spacing="9" fill="#1e4d3f">TOOL LIBRARY</text>
  <line x1="64" y1="236" x2="460" y2="236" stroke="#1b1a17" stroke-width="3"/>
  <text x="64" y="318" font-family="Georgia, serif" font-size="41" fill="#1b1a17">Repair together.</text>
  <text x="64" y="370" font-family="Georgia, serif" font-size="41" fill="#1b1a17">Borrow often.</text>
  <text x="64" y="500" font-family="Arial, sans-serif" font-size="25" fill="#1b1a17">Saturday workshop, 10:00 to 14:00</text>
  <text x="64" y="540" font-family="Arial, sans-serif" font-size="21" fill="#5b5347">Bring a broken lamp, a wobbly chair, or just your curiosity.</text>
</svg>`;

const GARDEN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="560" viewBox="0 0 800 560">
  <rect width="800" height="560" fill="#173f5f"/>
  <circle cx="600" cy="140" r="86" fill="#f7d67a"/>
  <path d="M0 430 C150 330 250 390 380 330 C510 270 650 330 800 290 L800 560 L0 560 Z" fill="#2e6b4f"/>
  <path d="M0 485 C170 405 330 470 480 400 C600 345 700 400 800 370 L800 560 L0 560 Z" fill="#80a35b"/>
  <g fill="#f2eadb">
    <ellipse cx="190" cy="260" rx="32" ry="82" transform="rotate(-32 190 260)"/>
    <ellipse cx="266" cy="280" rx="32" ry="82" transform="rotate(28 266 280)"/>
    <rect x="218" y="300" width="14" height="150"/>
  </g>
  <text x="56" y="108" font-family="Georgia, serif" font-size="67" font-weight="700" fill="#f2eadb">GARDEN</text>
  <text x="58" y="168" font-family="Arial, sans-serif" font-size="29" letter-spacing="10" fill="#f7d67a">WORK DAY</text>
  <text x="470" y="494" font-family="Arial, sans-serif" font-size="25" fill="#102a3c" font-weight="700">Sunday, 09:30, East beds</text>
</svg>`;

/** Builds a poster PNG plus two derived copies and one unrelated image. */
export async function writeImageFixtures(dir) {
  await fsp.mkdir(dir, { recursive: true });
  const original = path.join(dir, 'poster.png');
  await sharp(Buffer.from(POSTER_SVG)).png().toFile(original);
  const resized = path.join(dir, 'poster-small.jpg');
  await sharp(Buffer.from(POSTER_SVG)).resize(450, 310).jpeg({ quality: 68, mozjpeg: true }).toFile(resized);
  const recompressed = path.join(dir, 'poster-brighter.jpg');
  const pngBuffer = await sharp(Buffer.from(POSTER_SVG)).png().toBuffer();
  await sharp(pngBuffer).modulate({ brightness: 1.04 }).jpeg({ quality: 82 }).toFile(recompressed);
  const unique = path.join(dir, 'garden.png');
  await sharp(Buffer.from(GARDEN_SVG)).png().toFile(unique);
  return { original, resized, recompressed, unique };
}

let sharedFixtures = null;

function ffmpeg(args) {
  execFileSync(resolveFfmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true, stdio: 'pipe' });
}

async function buildSharedFixtures(dir) {
  await fsp.mkdir(dir, { recursive: true });
  const out = { dir };

  // Video: an 8 second synthetic clip with moving picture and a beeping tone.
  out.videoOriginal = path.join(dir, 'work-clip.mp4');
  ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=8',
    '-f', 'lavfi', '-i', 'sine=frequency=330:beep_factor=2:duration=8',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart', out.videoOriginal,
  ]);
  out.videoReencoded = path.join(dir, 'work-clip-reencoded.mp4');
  ffmpeg([
    '-i', out.videoOriginal, '-vf', 'scale=320:-2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
    '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out.videoReencoded,
  ]);
  out.videoUnique = path.join(dir, 'other-clip.mp4');
  ffmpeg([
    '-f', 'lavfi', '-i', 'smptebars=size=480x270:rate=24:duration=8',
    '-f', 'lavfi', '-i', 'sine=frequency=880:beep_factor=4:duration=8',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart', out.videoUnique,
  ]);

  // Audio: amplitude and spectrum modulated tones so the three-slice spectral shape is informative.
  const exprA = "0.45*sin(2*PI*330*t)*(0.55+0.45*sin(2*PI*0.75*t))+0.3*sin(2*PI*990*t)*sin(2*PI*0.35*t)+0.2*sin(2*PI*1980*t)*sin(2*PI*0.5*t)";
  const exprB = "0.4*sin(2*PI*520*t)*(0.5+0.5*cos(2*PI*0.9*t))+0.35*sin(2*PI*780*t)*sin(2*PI*0.6*t)+0.15*sin(2*PI*2600*t)*(0.5+0.5*sin(2*PI*0.4*t))";
  out.audioOriginal = path.join(dir, 'field-recording.wav');
  ffmpeg(['-f', 'lavfi', '-i', `aevalsrc=${exprA}:s=44100:d=8`, '-c:a', 'pcm_s16le', out.audioOriginal]);
  out.audioReencoded = path.join(dir, 'field-recording.mp3');
  ffmpeg(['-i', out.audioOriginal, '-c:a', 'libmp3lame', '-b:a', '96k', out.audioReencoded]);
  out.audioUnique = path.join(dir, 'other-recording.wav');
  ffmpeg(['-f', 'lavfi', '-i', `aevalsrc=${exprB}:s=44100:d=8`, '-c:a', 'pcm_s16le', out.audioUnique]);
  return out;
}

/**
 * Generates the shared audio/video fixtures once per test process.
 * Images and documents are built inline by each test because sharp and text are cheap.
 */
export function sharedMedia() {
  if (!sharedFixtures) {
    const dir = path.join(os.tmpdir(), `hzas-test-media-${process.pid}`);
    sharedFixtures = buildSharedFixtures(dir).then((fixtures) => {
      process.once('exit', () => {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // Best effort cleanup on process exit.
        }
      });
      return fixtures;
    });
  }
  return sharedFixtures;
}
