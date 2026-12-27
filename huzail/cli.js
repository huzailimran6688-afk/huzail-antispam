#!/usr/bin/env node
// huzail check|test|run|build
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { load, read } from './runtime.js';
import { buildNative } from './cc.js';

const USAGE = `usage:
  huzail check <file.huzail>                 find errors without running
  huzail test  <file.huzail> [--native]      run its test blocks
  huzail run   <file.huzail> <fn> [args...]  call a function; arrays look like [1,2,3]
  huzail build <file.huzail> <out>           out ends in .wasm, .c, .dll, .so or .dylib`;

const ARRAYS = { u8: Uint8Array, i16: Int16Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, i64: BigInt64Array, u64: BigUint64Array, f64: Float64Array };
const big = (kind) => kind === 'i64' || kind === 'u64';

function parseArg(text, param) {
  if (param.kind === 'slice') {
    const items = text.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean);
    return ARRAYS[param.elem].from(items, big(param.elem) ? BigInt : Number);
  }
  if (param.kind === 'bool') return text === 'true';
  return big(param.kind) ? BigInt(text) : Number(text);
}

const [command, file, ...rest] = process.argv.slice(2);
try {
  if (!['check', 'test', 'run', 'build'].includes(command) || !file) throw new Error(USAGE);
  const module = load(file);
  if (command === 'check') console.log('ok');
  if (command === 'build') {
    if (!rest[0]) throw new Error(USAGE);
    if (rest[0].endsWith('.wasm')) fs.writeFileSync(rest[0], module.wasm);
    else if (/\.(c|dll|so|dylib)$/.test(rest[0])) {
      const { source, ...options } = read(file);
      buildNative(source, rest[0], options);
    } else throw new Error(USAGE);
    console.log(`wrote ${rest[0]} (${fs.statSync(rest[0]).size} bytes)`);
  }
  if (command === 'test' && rest[0] === '--native') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huzail-test-'));
    const exe = path.join(dir, 'tests.exe');
    const { source, ...options } = read(file);
    try {
      buildNative(source, exe, options);
      execFileSync(exe, { stdio: 'inherit' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } else if (command === 'test') {
    let failed = 0;
    for (const t of module.tests) {
      try {
        t.run();
        console.log(`pass  ${t.name}`);
      } catch (error) {
        failed += 1;
        console.log(`FAIL  ${t.name}\n      ${error.message}`);
      }
    }
    console.log(`${module.tests.length - failed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  }
  if (command === 'run') {
    const [name, ...args] = rest;
    const signature = module.signatures[name];
    if (!signature) throw new Error(`no exported function '${name}'. Available: ${Object.keys(module.signatures).join(', ')}`);
    if (args.length !== signature.params.length) throw new Error(`${name} takes: ${signature.params.map((p) => p.name).join(' ')}`);
    const values = args.map((a, i) => parseArg(a, signature.params[i]));
    const result = module.fns[name](...values);
    if (result !== undefined) console.log(String(result));
    signature.params.forEach((p, i) => {
      if (p.mutable) console.log(`${p.name} = [${Array.from(values[i]).join(',')}]`);
    });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
