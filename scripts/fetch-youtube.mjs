#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadYoutube, findYtDlp } from '../src/ytdlp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URLS = [
  'https://www.youtube.com/watch?v=jNQXAC9IVRw', // Me at the zoo (19 s)
  'https://www.youtube.com/watch?v=SkVqJ1SGeL0', // Caminandes 3: Llamigos (2:30, CC BY)
  'https://www.youtube.com/watch?v=aqz-KE-bpKQ', // Big Buck Bunny (10:35, CC BY)
];

function parse(argv) {
  const urls = [];
  const options = { outDir: path.join(ROOT, 'demo-files', 'youtube'), maxHeight: 480 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') options.outDir = path.resolve(argv[++i]);
    else if (arg === '--max-height') options.maxHeight = Number(argv[++i]);
    else if (arg === '--cookies-from-browser') options.cookiesFromBrowser = argv[++i];
    else urls.push(arg);
  }
  return { urls: urls.length > 0 ? urls : DEFAULT_URLS, options };
}

async function main() {
  const tool = findYtDlp();
  if (!tool) throw new Error('yt-dlp is not installed. Run "npm run tools:ytdlp" first.');
  console.log(`Using yt-dlp ${tool.version} (${tool.path})`);
  const { urls, options } = parse(process.argv.slice(2));
  console.log(`Output folder: ${options.outDir}`);
  const result = await downloadYoutube(urls, options);
  if (result.files.length === 0) throw new Error('yt-dlp finished but did not report any downloaded files.');
  console.log('Downloaded:');
  for (const file of result.files) console.log(`  ${file}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
