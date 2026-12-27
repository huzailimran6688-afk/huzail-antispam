// Finds a C compiler and builds the generated C.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitC } from './native.js';

export function findCompiler() {
  const wanted = process.env.CC ? [process.env.CC] : ['zig cc', 'gcc', 'clang'];
  for (const line of wanted) {
    const [command, ...args] = line.match(/"[^"]+"|\S+/g).map((x) => x.replaceAll('"', ''));
    try {
      execFileSync(command, [...args, '--version'], { stdio: 'ignore' });
      return { command, args };
    } catch { /* try the next one */ }
  }
  return null;
}

/** Builds `out` (.c, .dll, .so, .dylib or .exe for the test program). */
export function buildNative(source, out, options = {}) {
  const { c, h } = emitC(source, options);
  const stem = out.replace(/\.[^.\\/]+$/, '');
  if (out.endsWith('.c')) {
    fs.writeFileSync(out, c);
    fs.writeFileSync(`${stem}.h`, h);
    return;
  }
  const cc = findCompiler();
  if (!cc) throw new Error('no C compiler found. Install gcc, clang or zig, or set CC. You can still build a .c file.');
  const shared = /\.(dll|so|dylib)$/.test(out);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huzail-'));
  try {
    const file = path.join(dir, 'module.c');
    fs.writeFileSync(file, c);
    const flags = ['-O3', '-std=c11'];
    // Hardware popcount exists on every x86 CPU since about 2008.
    if (process.arch === 'x64') flags.push('-mpopcnt');
    if (shared) flags.push('-shared', '-fPIC');
    else flags.push('-DHUZAIL_TEST_MAIN');
    execFileSync(cc.command, [...cc.args, ...flags, file, '-o', path.resolve(out), '-lm'], { stdio: ['ignore', 'ignore', 'pipe'] });
    if (shared) fs.writeFileSync(`${stem}.h`, h);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
