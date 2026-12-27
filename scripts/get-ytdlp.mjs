#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_DIR = path.join(ROOT, 'tools', 'bin');

function assetForPlatform() {
  if (process.platform === 'win32') return { asset: 'yt-dlp.exe', file: 'yt-dlp.exe' };
  if (process.platform === 'darwin') return { asset: 'yt-dlp_macos', file: 'yt-dlp' };
  if (process.platform === 'linux') {
    const arm = process.arch === 'arm64';
    return { asset: arm ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux', file: 'yt-dlp' };
  }
  throw new Error(`No prebuilt yt-dlp asset is configured for ${process.platform}/${process.arch}.`);
}

async function main() {
  const { asset, file } = assetForPlatform();
  const target = path.join(BIN_DIR, file);
  await fsp.mkdir(BIN_DIR, { recursive: true });

  const existing = fs.existsSync(target) ? spawnSync(target, ['--version'], { encoding: 'utf8', windowsHide: true }) : null;
  if (existing?.status === 0) {
    console.log(`yt-dlp is already installed at ${target} (${existing.stdout.trim()}).`);
    return;
  }

  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
  console.log(`Downloading ${url}`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Download failed with HTTP ${response.status}.`);
  const temp = `${target}.download`;
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temp));
  await fsp.rename(temp, target);
  if (process.platform !== 'win32') await fsp.chmod(target, 0o755);

  const check = spawnSync(target, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (check.status !== 0) throw new Error(`yt-dlp installed but failed its version check: ${check.stderr}`);
  console.log(`Installed yt-dlp ${check.stdout.trim()} at ${target}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
