# Huzail Antispam

### Block re-uploads, even edited ones. On your own hardware.

A **backend engine** that recognises a video, song, picture or document you
already have, after it has been re-encoded, cropped, trimmed, mirrored or
reworded. No cloud, no API key, no per-file fees, and your users' files never
leave your server.

![Node 22.13+](https://img.shields.io/badge/node-22.13%2B-1f4d3f) ![Self-hosted](https://img.shields.io/badge/self--hosted-yes-1f4d3f) ![Free with credit](https://img.shields.io/badge/licence-free%20with%20credit-1f4d3f) ![Built with Huzail](https://img.shields.io/badge/built%20with-Huzail-9d341f)

Built on **Huzail, a new programming language** made for this project.
*Made with love by Huzail Imran.*

**If this is useful to you, please star the repository. It helps others find it.**

[Quick start](#install-and-run) · [Results](#results) · [The language](#the-huzail-language) · [Add it to your app](#add-it-to-your-platform)

## At a glance

| | |
|---|---|
| Altered copies caught | **92% to 100%**, by file type ([small synthetic test](#accuracy)) |
| Lookup among 5,000 documents | **about 9 ms** |
| 200 uploads at once | all answered, no duplicates registered |
| 32 broken or hostile files | 0 crashes |
| 3,000 further scans and removals | no memory growth |
| 30-minute video | scanned in 14 to 19 s |
| Services to run | none: no database server, no GPU |

## What you can build with it

- Stop reposts on a video, music or image sharing site.
- Catch the same assignment or listing submitted again with small changes.
- Find near-duplicate files before paying to store or moderate them.

> **About the screenshots:** they show an **example frontend** included for trying
> the engine out. The real product is the **backend engine**, which runs on your
> own hardware and is used from your code, over HTTP or from the command line.

![Example frontend: a lightly edited document being rejected](docs/screenshots/04-scan-rejected.png)

## Results

![Copies caught before and after](docs/accuracy.svg)

| Kind | Altered copies caught | New files wrongly rejected |
|---|---|---|
| Video | 95% | 1 of 30 |
| Audio | 100% | 0 of 30 |
| Image | 92% | 1 of 58 |
| Document | 95% | 0 of 31 |

This is a small, synthetic test. Details and what still gets through are under
[Accuracy](#accuracy) and [Limits](#limits).

## The Huzail language

Write your slow loop in a `.huzail` file, import it like any other module, and
leave the rest of your backend alone. It compiles to WebAssembly, needs no build
step and has no dependencies. It can also build native libraries for C, C++,
Rust, Go and Python.

```
export fn countDuplicates(target: u64, library: u64[], limit: i32) -> i32 {
  var count = 0
  for i in 0..len(library) {
    if i32(popcount(target ^ library[i])) <= limit { count += 1 }
  }
  return count
}
```

```diff
- import { countDuplicates } from './before.js';
+ import { countDuplicates } from './dupes.huzail';
```

| Counting near matches among 100,000 fingerprints | time |
|---|---|
| plain JavaScript with BigInt | 120 to 150 ms |
| Huzail, same array | 6 to 8 ms |
| Huzail, `BigUint64Array` | 0.15 ms |

Measured on one laptop. Carefully written JavaScript is much closer to Huzail than
this plain version is. The language is young (0.3): syntax may still change.

- Learn it: [tutorial](huzail/TUTORIAL.md)
- All of it: [language reference](huzail/LANGUAGE.md) and [library guide](huzail/README.md)
- **Using an AI coding agent?** Point it at [AGENTS.md](AGENTS.md)

## Screenshots

These are from the **example frontend**, not the product itself. The engine runs
without any of it.

| Library | Activity |
|---|---|
| ![Library](docs/screenshots/06-library.png) | ![Activity](docs/screenshots/08-activity.png) |

| Signature detail | Engine reference |
|---|---|
| ![Detail](docs/screenshots/05-detail-dialog.png) | ![Engine](docs/screenshots/10-engine.png) |

## Install and run

Needs Node 22.13 or newer. ffmpeg comes with the npm packages.

```sh
git clone https://github.com/huzailimran6688-afk/huzail-antispam.git
cd huzail-antispam
npm install
npm start          # web interface and API on http://127.0.0.1:4310
```

To get a `huzail-antispam` command available anywhere: `npm install -g .`

If your npm blocks install scripts, allow the one for `ffmpeg-static`, which
downloads ffmpeg. `huzail-antispam doctor` shows whether the tools are ready.

## Command line

```sh
huzail-antispam scan file.mp4 report.pdf      # register, or reject as a copy
huzail-antispam scan file.mp4 --no-register   # check only
huzail-antispam library                       # list labels
huzail-antispam show HZA-VID-3F9A2C1B7D4E     # one signature and its records
huzail-antispam remove HZA-VID-3F9A2C1B7D4E
huzail-antispam verify                        # check every stored binary
huzail-antispam doctor
```

Data goes to `./data` unless you pass `--data DIR` or set `HUZAIL_ANTISPAM_DATA_DIR`.
Stop the server before changing the library from a terminal.

## Add it to your platform

Over HTTP, send the raw file as the body:

```sh
curl -X POST "http://127.0.0.1:4310/api/scan?filename=clip.mp4" \
  -H "Content-Type: application/octet-stream" --data-binary @clip.mp4
```

`verdict` is `registered`, `rejected` or `unique` (with `register=false`). A
rejection carries `match.label`, `match.similarity` and the matched intervals.

Or call it from Node:

```js
import { openEngine } from 'huzail-antispam';

const engine = await openEngine({ dataDir: './data' });
const result = await engine.scanFile('/tmp/upload.bin', { filename: 'clip.mp4' });
if (result.verdict === 'rejected') {
  // refuse the upload
}
engine.close();
```

Other endpoints: `GET /api/health`, `/api/meta`, `/api/library`,
`/api/library/:label`, `/api/library/:label/binary`, `/api/scans`, and
`DELETE /api/library/:label`.

## How matching works

| Kind | What is fingerprinted | Rejected when |
|---|---|---|
| Video | a frame and its centre crop every second, plus the sound | 60% of frames match one video in order, or 30% and the sound does too |
| Audio | pairs of loud points in the spectrum | at least 5% of them, and 12, line up in time |
| Document (PDF, DOCX, text) | phrases of 4 words, about one in every 5 | at least 25% of them appear in one document |
| Image | the picture without borders, and two tighter crops; mirrored too | any view is within 12 of 64 bits |
| Anything else | 1 MiB chunks | 60% of chunks are identical |

Byte-identical files are always rejected. Exact thresholds are in
`src/thresholds.js`. Each registered file is saved as a `.hza` binary (96 byte
header, 32 bytes per record). The original file is not kept.

The library can change while the engine runs. Adding or removing a signature
updates the index in place.

## Accuracy

Measured with `bench/accuracy.mjs` on altered copies of 15 video clips, 15 audio
tracks, 29 frames and 16 documents that the thresholds were not tuned on. "Before"
is the previous matching method on the same files.

| Kind | Copies caught, before | Copies caught, now | New files wrongly rejected, now |
|---|---|---|---|
| Video | 58% | 95% | 1 of 30 |
| Audio | 60% | 100% | 0 of 30 |
| Image | 63% | 92% | 1 of 58 |
| Document | 35% | 95% | 0 of 31 |

- Video copies: re-encoded, brightened, cropped 10%, letterboxed, watermarked,
  mirrored, trimmed by 1.3 s, sped up 5%.
- Audio: MP3, quieter, trimmed, noise added, sped up 5%.
- Images: resized, recompressed, brightened, grey, watermarked, cropped 5% and
  15%, bordered, mirrored, rotated 3 degrees.
- Documents: 5%, 15% and 30% of words changed, half excerpted, paragraphs
  shuffled, text added at the front.

This is a small, synthetic test. The media all come from short animated films, so
treat the numbers as a comparison, not as what you will see on your platform. Both
wrong rejections were neighbouring shots that look almost the same.

## Stress test

`npm run stress`, on an i7-8650U laptop:

- 5,000 documents registered; a lookup takes about 9 ms. Removing half takes
  under 1 ms each, and the rest still match. The library used 145 to 175 MB.
- 200 uploads at once: all answered, each distinct file registered once.
- 32 broken or hostile files: none crashed the server or left temporary files.
- 3,000 further scans and removals: memory did not grow.
- A 30-minute video scans in 14 to 19 s and adds 100 to 220 MB of memory. A
  20-minute piece cut out of it is rejected.

## Limits

- No false-positive rate has been measured on real platform traffic. Review
  rejections before you rely on them.
- Copies most likely to pass: a large watermark over video or a picture, a picture
  rotated or framed with a patterned border, a crop beyond 15%, sound with changed
  pitch, and text with much more than a quarter of its words rewritten.
- Documents that share more than a quarter of their wording, such as filled-in
  forms from one template, will be treated as copies. Raise
  `document.minContainment` if that is your content.
- Matching is within one kind: the sound of a video uploaded as an MP3 is new.
- Scanned PDFs with no text only match byte for byte.
- Videos over 30 minutes are sampled less often than once a second. Very long
  sound tracks are fingerprinted only up to 400,000 pairs, roughly one to three
  hours.
- Video is slow relative to everything else because every frame is decoded.
- One process per data folder, with the index held in memory.
- There is no login. It listens on 127.0.0.1 only. Put your own access control in
  front before exposing it.

## Security and ffmpeg

Uploaded media is decoded by ffmpeg. The engine lets it open only the uploaded
file itself and only common media formats, so a file that is really a playlist
pointing at other files is refused, and it is stopped after 30 minutes. Decoders
can still have bugs: for untrusted uploads, run the engine as a low-privilege user
or in an isolated machine.

This project does not include ffmpeg: the `ffmpeg-static`
package downloads a build that is licensed GPL-3.0-or-later. Check that licence
if you ship ffmpeg with your product.

## Check it yourself

```sh
npm test                               # engine and API
node --test huzail/test/*.test.js      # language and kernels
npm run fixtures                       # build demo files
npm run stress                         # load and hostile-file test
npm run bench:corpus && npm run bench  # accuracy, needs the test videos
npm run tools:ytdlp && npm run demo:youtube   # download test videos
npm run demo:e2e                       # register and reject them end to end
npm run ui:check                       # browser checks, needs Chrome
```

## Credit and licence

Free to use, including commercially, **with credit**. If your project uses the
engine, show:

> Uses Huzail Antispam and the Huzail language by Huzail Imran

If it uses only the language, show:

> Built with the Huzail language by Huzail Imran

See [LICENSE](LICENSE) for where it has to appear. This is a source-available
licence with a credit condition, not an OSI-certified open-source licence.

Made with love by Huzail Imran.
