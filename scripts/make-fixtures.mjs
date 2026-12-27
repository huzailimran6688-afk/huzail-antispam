#!/usr/bin/env node
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import PDFDocument from 'pdfkit';
import {
  Document, HeadingLevel, Packer, Paragraph, TextRun,
} from 'docx';
import { resolveFfmpegPath } from '../src/extractors/media.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'demo-files');

const HANDBOOK = `Northwind Tool Library Volunteer Handbook

Opening the workshop

Arrive ten minutes before the first borrowing session. Walk the floor once, checking that the aisle lights are on, the side door is unlocked, and the return shelf is clear. Put on your badge, then sign in at the oak desk so the coordinator knows who is on site. If you are the first person through the door, start the kettle and leave the radio off until nine.

Borrowing tools

Every member needs a current card before a tool leaves the shelf. Check the card number against the handwritten ledger, then confirm the member's name aloud. For ladders, tile cutters, and anything in the red cabinet, ask for a second piece of identification and write the return date on the yellow tag. Never promise a reservation that is not already in the binder. If a member asks for a tool that is out on loan, offer the waiting list instead.

Returns and inspections

When a tool comes back, inspect it on the mat under the window, not at the counter. Look for bent blades, missing guards, cracked handles, and tangled cords. Wipe off sawdust, coil cords loosely, and hang each item on its painted hook. If something is damaged, record the fault in the repair book, attach a red tag, and move the tool to the back bench. Tell the coordinator before the end of your shift.

Workshop safety

Keep the walkway between the shelves free of boxes and bags. Show visitors where the eye protection lives, and insist on closed shoes near the lathe. The first aid box is beside the sink; the fire extinguisher hangs on the wall by the side door. For any burn or cut, stop work, call the coordinator, and write a short note in the incident log. When in doubt, ask someone else to look before you switch on a machine.

Closing the library

At the end of the shift, sweep the mat, return the clipboard to the drawer, and switch off the lights in the back room. Lock the red cabinet and the side door. Take one last look along the return shelf, then set the alarm and pull the front door shut until you hear the latch click.`;

const COMPOST = `A Short Guide to Community Composting

Why compost at all

Food scraps and garden clippings make up a large share of household rubbish. When they are buried in landfill they break down without oxygen and release methane. A well-run community heap keeps that material local, turns it into dark crumbly soil, and gives neighbours a reason to meet on a Saturday morning.

What belongs in the heap

Add fruit and vegetable peelings, coffee grounds, crushed eggshells, dry leaves, straw, cardboard torn into palm-sized pieces, and grass clippings that have not been treated with weedkiller. Leave out meat, fish, dairy, cooked oily food, glossy printed paper, and anything wrapped in plastic. A heap that receives too much wet kitchen waste will smell sour, so balance every bucket of scraps with two buckets of dry brown material.

Building the pile

Start with a layer of twigs to let air move underneath. Alternate greens and browns like a rough lasagne, watering lightly between layers until the heap feels like a wrung-out sponge. Turn the pile with a fork every two weeks so the outside edges move into the hot centre. Cover it with an old carpet or tarpaulin in heavy rain, and leave the top open in dry weather.

Troubleshooting

If the heap is cold and nothing seems to happen, it is probably too dry or short of nitrogen. Add grass clippings or a little water and turn it again. If flies gather, bury the newest scraps under a spadeful of soil. White mould is normal; a strong rotten smell means the pile has packed down and needs air. After three or four months, sieve the finished compost, return the larger pieces to the next heap, and share the rest with the library garden.`;

function xmlEscape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function posterSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="620" viewBox="0 0 900 620">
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
    <text x="64" y="500" font-family="Arial, sans-serif" font-size="25" fill="#1b1a17">Saturday workshop · 10:00 to 14:00</text>
    <text x="64" y="540" font-family="Arial, sans-serif" font-size="21" fill="#5b5347">Bring a broken lamp, a wobbly chair, or just your curiosity.</text>
  </svg>`;
}

function gardenSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="560" viewBox="0 0 800 560">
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
    <text x="470" y="494" font-family="Arial, sans-serif" font-size="25" fill="#102a3c" font-weight="700">Sunday · 09:30 · East beds</text>
  </svg>`;
}

async function writePdf(filePath, title, paragraphs) {
  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 62, bottom: 58, left: 64, right: 64 }, info: { Title: title, Author: 'Huzail Antispam demo fixtures' } });
    const stream = fs.createWriteStream(filePath);
    stream.on('error', reject);
    stream.on('finish', resolve);
    doc.pipe(stream);
    doc.font('Times-Bold').fontSize(20).text(title, { align: 'left' });
    doc.moveDown(0.8);
    doc.font('Times-Roman').fontSize(11.5);
    for (const paragraph of paragraphs) {
      doc.text(paragraph, { align: 'left', lineGap: 3 });
      doc.moveDown(0.65);
    }
    doc.end();
  });
}

async function writeDocx(filePath, title, paragraphs) {
  const children = [
    new Paragraph({ text: title, heading: HeadingLevel.HEADING_1 }),
    ...paragraphs.map((text) => new Paragraph({ children: [new TextRun({ text })] })),
  ];
  const doc = new Document({ creator: 'Huzail Antispam demo fixtures', title, sections: [{ children }] });
  const buffer = await Packer.toBuffer(doc);
  await fsp.writeFile(filePath, buffer);
}

function paragraphsOf(text) {
  return text.split(/\n\s*\n/u).map((part) => part.trim()).filter(Boolean);
}

function deterministicBytes(length) {
  const out = Buffer.alloc(length);
  let offset = 0;
  let counter = 0;
  while (offset < length) {
    const block = crypto.createHash('sha256').update(`hzas-demo-archive-block-${counter}`).digest();
    block.copy(out, offset, 0, Math.min(block.length, length - offset));
    offset += block.length;
    counter += 1;
  }
  return out;
}

async function main() {
  const originals = path.join(OUT, 'originals');
  const copies = path.join(OUT, 'copies');
  await fsp.rm(originals, { recursive: true, force: true });
  await fsp.rm(copies, { recursive: true, force: true });
  await fsp.mkdir(originals, { recursive: true });
  await fsp.mkdir(copies, { recursive: true });

  // Documents. Keep demo-files/youtube in place: downloads live alongside fixtures.
  await fsp.writeFile(path.join(originals, 'handbook-original.txt'), `${HANDBOOK}\n`);
  await fsp.writeFile(path.join(originals, 'compost-guide.txt'), `${COMPOST}\n`);

  const lightEdit = HANDBOOK
    .replace('Arrive ten minutes before the first borrowing session.', 'Please arrive about ten minutes before the first borrowing session begins.')
    .replace('start the kettle and leave the radio off until nine.', 'put the kettle on and keep the radio off until nine.')
    .replace('Never promise a reservation that is not already in the binder.', 'Do not promise any reservation that is not already written in the binder.')
    .replace('Take one last look along the return shelf', 'Cast one final glance along the return shelf');
  await fsp.writeFile(path.join(copies, 'handbook-light-edit.txt'), `${lightEdit}\n`);

  await writeDocx(
    path.join(copies, 'handbook-same-text.docx'),
    'Northwind Tool Library Volunteer Handbook',
    paragraphsOf(HANDBOOK),
  );
  await writePdf(
    path.join(copies, 'handbook-same-text.pdf'),
    'Northwind Tool Library Volunteer Handbook',
    paragraphsOf(HANDBOOK),
  );

  const compostMarkdown = `# ${COMPOST.split('\n')[0]}\n\n${paragraphsOf(COMPOST).slice(1).map((part) => part.replace(/^([^\n]+)\n/u, '## $1\n\n')).join('\n\n')}\n`;
  await fsp.writeFile(path.join(copies, 'compost-guide-reformatted.md'), compostMarkdown);

  // Images
  await sharp(Buffer.from(posterSvg())).png().toFile(path.join(originals, 'poster-original.png'));
  await sharp(Buffer.from(posterSvg())).resize(450, 310).jpeg({ quality: 68, mozjpeg: true }).toFile(path.join(copies, 'poster-resized.jpg'));
  const posterBuffer = await sharp(Buffer.from(posterSvg())).png().toBuffer();
  await sharp(posterBuffer).modulate({ brightness: 1.04 }).jpeg({ quality: 82 }).toFile(path.join(copies, 'poster-recompressed.jpg'));
  await sharp(Buffer.from(gardenSvg())).png().toFile(path.join(originals, 'garden-original.png'));

  // Video: an 8-second synthetic clip with changing colour bars and a pulsing tone.
  const ffmpeg = resolveFfmpegPath();
  const clipOriginal = path.join(originals, 'workshop-clip.mp4');
  execFileSync(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=8',
    '-f', 'lavfi', '-i', 'sine=frequency=330:beep_factor=2:duration=8',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart',
    clipOriginal,
  ], { windowsHide: true });
  execFileSync(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error', '-i', clipOriginal,
    '-vf', 'scale=320:-2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
    '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart',
    path.join(copies, 'workshop-clip-reencoded.mp4'),
  ], { windowsHide: true });
  await fsp.copyFile(clipOriginal, path.join(copies, 'workshop-clip-exact-copy.mp4'));

  // Unknown binary
  const archive = deterministicBytes(2 * 1024 * 1024 + 420 * 1024);
  await fsp.writeFile(path.join(originals, 'archive-original.bin'), archive);
  await fsp.writeFile(path.join(copies, 'archive-exact-copy.bin'), archive);
  const altered = Buffer.from(archive);
  altered[altered.length - 777] ^= 0xff;
  await fsp.writeFile(path.join(copies, 'archive-altered.bin'), altered);

  const manifest = [
    { file: 'originals/handbook-original.txt', expected: 'registered', note: 'First document, canonical volunteer handbook' },
    { file: 'copies/handbook-light-edit.txt', expected: 'rejected', note: 'Lightly edited handbook copy' },
    { file: 'copies/handbook-same-text.docx', expected: 'rejected', note: 'Same handbook text in a different format' },
    { file: 'copies/handbook-same-text.pdf', expected: 'rejected', note: 'Same handbook text as PDF (pages extracted)' },
    { file: 'originals/compost-guide.txt', expected: 'registered', note: 'Distinct document' },
    { file: 'copies/compost-guide-reformatted.md', expected: 'rejected', note: 'Markdown headings and formatting, same prose' },
    { file: 'originals/poster-original.png', expected: 'registered', note: 'First poster image' },
    { file: 'copies/poster-resized.jpg', expected: 'rejected', note: 'Resized, recompressed JPEG' },
    { file: 'copies/poster-recompressed.jpg', expected: 'rejected', note: 'Brightness tweak and JPEG recompression' },
    { file: 'originals/garden-original.png', expected: 'registered', note: 'Distinct poster image' },
    { file: 'originals/workshop-clip.mp4', expected: 'registered', note: 'Synthetic 8-second clip with picture and tone, fingerprinted every 2 seconds' },
    { file: 'copies/workshop-clip-reencoded.mp4', expected: 'rejected', note: 'Clip resized and re-encoded, different bytes' },
    { file: 'copies/workshop-clip-exact-copy.mp4', expected: 'rejected', note: 'Byte-identical clip with a different filename' },
    { file: 'originals/archive-original.bin', expected: 'registered', note: 'Unknown 2.4 MB binary, 3 byte windows' },
    { file: 'copies/archive-exact-copy.bin', expected: 'rejected', note: 'Identical bytes' },
    { file: 'copies/archive-altered.bin', expected: 'rejected', note: 'One byte flipped in final window, 2 of 3 windows still match' },
  ];
  await fsp.writeFile(path.join(OUT, 'manifest.json'), `${JSON.stringify({ createdAt: new Date().toISOString(), files: manifest }, null, 2)}\n`);
  console.log(`Fixtures written to ${OUT}`);
  for (const item of manifest) console.log(`  ${item.expected.padEnd(10)} ${item.file}  (${item.note})`);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
