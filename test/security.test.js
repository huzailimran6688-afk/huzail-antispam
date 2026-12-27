import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseProbe, probeMedia, resolveFfmpegPath } from '../src/extractors/media.js';
import { makeTempDir } from './helpers.js';

describe('untrusted media', () => {
  it('will not follow a playlist disguised as a video to another file', async (t) => {
    const dir = await makeTempDir(t, 'hzas-sec-');
    execFileSync(resolveFfmpegPath(), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=5', '-c:v', 'mpeg2video', path.join(dir, 'private.ts')], { windowsHide: true });
    const list = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nprivate.ts\n#EXT-X-ENDLIST\n';
    for (const name of ['clip.mp4', 'clip.m3u8']) {
      await fsp.writeFile(path.join(dir, name), list);
      await assert.rejects(probeMedia(path.join(dir, name)), /could not read/u);
    }
    await fsp.writeFile(path.join(dir, 'concat.mp4'), "ffconcat version 1.0\nfile 'private.ts'\n");
    await assert.rejects(probeMedia(path.join(dir, 'concat.mp4')), /could not read/u);
  });

  it('ignores stream lines forged inside file metadata', () => {
    const probe = parseProbe([
      "Input #0, mp3, from 'x.mp3':",
      '  Metadata:',
      '    title           : Stream #0:0: Video: h264, 640x480',
      '                    : Stream #0:1: Video: h264, 640x480',
      '  Duration: 00:01:02.50, start: 0.0, bitrate: 128 kb/s',
      '  Stream #0:0: Audio: mp3, 44100 Hz, stereo',
    ].join('\n'));
    assert.equal(probe.hasVideo, false);
    assert.equal(probe.hasAudio, true);
    assert.equal(probe.durationMs, 62500);
  });
});
