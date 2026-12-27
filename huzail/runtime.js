// Loads Huzail code into Node and converts between JavaScript and Huzail values.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, STACK_BYTES, HEAP_START } from './compiler.js';
import { buildSimilar } from './similar.js';
import { Growing } from './growing.js';

const VIEWS = {
  u8: [Uint8Array, Buffer],
  i16: [Int16Array],
  u16: [Uint16Array],
  i32: [Int32Array],
  u32: [Uint32Array],
  i64: [BigInt64Array],
  u64: [BigUint64Array],
  f64: [Float64Array],
};

const SCALAR_OK = {
  i32: (v) => Number.isInteger(v) && v === (v | 0),
  u32: (v) => Number.isInteger(v) && v === (v >>> 0),
  i64: (v) => typeof v === 'bigint' && v === BigInt.asIntN(64, v),
  u64: (v) => typeof v === 'bigint' && v === BigInt.asUintN(64, v),
  f64: (v) => typeof v === 'number',
  bool: (v) => typeof v === 'boolean',
};

const ELEMENT_OK = {
  u8: (v) => Number.isInteger(v) && v >= 0 && v <= 255,
  i16: (v) => Number.isInteger(v) && v >= -32768 && v <= 32767,
  u16: (v) => Number.isInteger(v) && v >= 0 && v <= 65535,
  i32: SCALAR_OK.i32,
  u32: SCALAR_OK.u32,
  i64: SCALAR_OK.i64,
  u64: SCALAR_OK.u64,
  f64: SCALAR_OK.f64,
};

export function instantiate(source, options = {}) {
  const { print = console.log, ...compileOptions } = options;
  const { wasm, traps, strings, tests, signatures, similar } = compile(source, compileOptions);
  const { exports: raw } = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
  const memory = raw.memory.buffer;
  let kept = HEAP_START; // end of long-lived allocations

  const align = (n) => Math.ceil(n / 8) * 8;
  const reserve = (at, bytes) => {
    if (at + bytes > memory.byteLength) throw new RangeError(`huzail: out of memory (limit ${memory.byteLength} bytes)`);
    return align(at + bytes);
  };

  function flushLog() {
    const view = new DataView(memory, STACK_BYTES);
    let line = [];
    for (let i = 0; i < raw.__log.value; i += 1) {
      const tag = view.getInt32(i * 16, true);
      const at = i * 16 + 8;
      if (tag === 8) {
        print(line.join(' '));
        line = [];
      } else {
        line.push([
          null,
          () => view.getInt32(at, true), () => view.getUint32(at, true),
          () => view.getBigInt64(at, true), () => view.getBigUint64(at, true),
          () => view.getFloat64(at, true), () => view.getInt32(at, true) !== 0,
          () => strings[view.getInt32(at, true)],
        ][tag]());
      }
    }
    if (line.length) print(line.join(' '));
    raw.__log.value = 0;
  }

  function invoke(name, flat) {
    raw.__sp.value = STACK_BYTES; // a trap can leave these dirty
    raw.__trap.value = 0;
    raw.__log.value = 0;
    try {
      return raw[name](...flat);
    } catch (error) {
      const trap = traps[raw.__trap.value - 1];
      const reason = trap ? `${trap.reason} at ${trap.file}:${trap.line}` : `${error.message} in ${name}()`;
      throw new RangeError(`huzail: ${reason}`, { cause: error });
    } finally {
      flushLog();
    }
  }

  function wrap(name, { params, result }) {
    return (...args) => {
      if (args.length !== params.length) throw new TypeError(`${name}() takes ${params.length} argument(s), got ${args.length}`);
      const flat = [];
      const copyBack = [];
      let top = kept;
      params.forEach((param, i) => {
        let arg = args[i];
        if (param.kind !== 'slice') {
          if (!SCALAR_OK[param.kind](arg)) throw new TypeError(`${name}(): ${param.name} must be ${param.kind}`);
          flat.push(arg);
          return;
        }
        let plain = null;
        if (Array.isArray(arg)) {
          const bad = arg.findIndex((v) => !ELEMENT_OK[param.elem](v));
          if (bad !== -1) throw new TypeError(`${name}(): ${param.name}[${bad}] is not a valid ${param.elem}`);
          plain = arg;
          arg = VIEWS[param.elem][0].from(arg);
        }
        if (!VIEWS[param.elem].some((View) => arg?.constructor === View)) {
          throw new TypeError(`${name}(): ${param.name} must be a ${VIEWS[param.elem][0].name}`);
        }
        if (arg.buffer === memory) {
          flat.push(arg.byteOffset, arg.length); // already inside: no copy
          return;
        }
        const at = top;
        top = reserve(at, arg.byteLength);
        new Uint8Array(memory, at, arg.byteLength).set(new Uint8Array(arg.buffer, arg.byteOffset, arg.byteLength));
        flat.push(at, arg.length);
        if (param.mutable) copyBack.push([arg, at, plain]);
      });

      const out = invoke(name, flat);
      for (const [arg, at, plain] of copyBack) {
        new Uint8Array(arg.buffer, arg.byteOffset, arg.byteLength).set(new Uint8Array(memory, at, arg.byteLength));
        if (plain) arg.forEach((v, i) => { plain[i] = v; });
      }
      if (result === 'bool') return out !== 0;
      if (result === 'u32') return out >>> 0;
      if (result === 'u64') return BigInt.asUintN(64, out);
      return out;
    };
  }

  return {
    wasm,
    signatures,
    similar: Object.fromEntries(similar.map(({ name, max }) => [name, {
      maxDistance: max,
      build: (fingerprints, buildOptions) => {
        // The planner looks at the data each time the main index is rebuilt.
        let plan = null;
        const index = new Growing((prints) => {
          const fixed = buildSimilar(prints, max, buildOptions);
          plan = fixed.plan;
          return fixed;
        }, fingerprints);
        return {
          get plan() { return plan; },
          get size() { return index.size; },
          add: (fp) => index.add(fp),
          remove: (position) => index.remove(position),
          search: (target) => index.search(target, max),
        };
      },
    }])),
    fns: Object.fromEntries(Object.entries(signatures).map(([name, sig]) => [name, wrap(name, sig)])),
    tests: tests.map((t) => ({ name: t.name, run: () => { invoke(t.export, []); } })),
    /**
     * Allocates an array that lives inside Huzail memory. Passing it to a function
     * costs no copy. Use it for large data that is scanned many times.
     */
    alloc(View, length) {
      const at = kept;
      kept = reserve(at, length * View.BYTES_PER_ELEMENT);
      return new View(memory, at, length).fill(View.name.startsWith('Big') ? 0n : 0);
    },
    /** Releases everything from alloc(). Old views must not be used afterwards. */
    reset() {
      kept = HEAP_START;
    },
  };
}

/** Loads a .huzail file (path or file: URL), following its `use` lines. */
export function load(file, options = {}) {
  const { source, ...found } = read(file);
  return instantiate(source, { ...options, ...found });
}

/** The source of a .huzail file plus what compile() needs to follow `use`. */
export function read(file) {
  const full = path.resolve(file instanceof URL ? fileURLToPath(file) : file);
  const base = path.dirname(full);
  const name = (p) => path.relative(base, p).replaceAll('\\', '/');
  return {
    source: fs.readFileSync(full, 'utf8'),
    filename: name(full),
    resolve(from, wanted) {
      const target = path.resolve(base, path.dirname(from), wanted);
      if (!target.endsWith('.huzail') || !fs.existsSync(target)) return null;
      return { source: fs.readFileSync(target, 'utf8'), filename: name(target) };
    },
  };
}
