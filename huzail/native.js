// Huzail -> C. The output needs no runtime: no Node, no allocator, no threads.
// The program is type checked by compile() first, which also annotates every node.
import { compile, ELEMENTS, STACK_BYTES } from './compiler.js';

const CTYPE = { i32: 'int32_t', u32: 'uint32_t', i64: 'int64_t', u64: 'uint64_t', f64: 'double', bool: 'int32_t', u8: 'uint8_t', i16: 'int16_t', u16: 'uint16_t' };
const UNSIGNED = { i32: 'uint32_t', u32: 'uint32_t', i64: 'uint64_t', u64: 'uint64_t', bool: 'uint32_t' };
const wide = (t) => t === 'i64' || t === 'u64';
const signed = (t) => t === 'i32' || t === 'i64';

const PRELUDE = `#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <setjmp.h>
#include <math.h>

#if defined(_WIN32)
#define HUZAIL_API __declspec(dllexport)
#else
#define HUZAIL_API __attribute__((visibility("default")))
#endif

/* Native stacks are small on some threads, so the limits are conservative. */
#define HUZAIL_MAX_DEPTH 2000
#define HUZAIL_MAX_FRAMES ${STACK_BYTES / 2}

static _Thread_local jmp_buf huzail_env;
static _Thread_local int32_t huzail_code, huzail_depth, huzail_used;

static _Noreturn void huzail_trap(int32_t code) { huzail_code = code; longjmp(huzail_env, 1); }
static void huzail_enter(int32_t bytes, int32_t code) {
  huzail_depth += 1;
  huzail_used += bytes;
  if (huzail_depth > HUZAIL_MAX_DEPTH || huzail_used > HUZAIL_MAX_FRAMES) huzail_trap(code);
}
static void huzail_leave(int32_t bytes) { huzail_depth -= 1; huzail_used -= bytes; }
static inline double huzail_min(double a, double b) { if (a != a || b != b) return NAN; if (a == b) return signbit(a) ? a : b; return a < b ? a : b; }
static inline double huzail_max(double a, double b) { if (a != a || b != b) return NAN; if (a == b) return signbit(a) ? b : a; return a > b ? a : b; }
`;

export function emitC(source, options = {}) {
  const { program, similar } = compile(source, options);
  const { consts } = program;
  if (similar.length) throw new Error('native output does not support `similar` rules yet');
  const functions = new Map(program.functions.map((fn, index) => [fn.name, { ...fn, index }]));
  const messages = ['ok'];
  const message = (reason, node) => messages.push(`${reason} at ${node.pos.file}:${node.pos.line}`) - 1;

  function emitFunction(fn) {
    const lines = [];
    let depth = 1;
    let scopes = [new Map()];
    let unique = 0;
    let frame = 0;
    const out = (text) => lines.push('  '.repeat(depth) + text);
    const fresh = (stem) => `${stem}_${unique += 1}`;
    const temp = (type, value) => {
      const name = fresh('t');
      out(`${CTYPE[type]} ${name} = ${value};`);
      return name;
    };
    const lookup = (name) => {
      for (let i = scopes.length - 1; i >= 0; i -= 1) if (scopes[i].has(name)) return scopes[i].get(name);
      return null;
    };
    const block = (header, body) => {
      out(`${header} {`);
      depth += 1;
      scopes.push(new Map());
      body();
      scopes.pop();
      depth -= 1;
      out('}');
    };

    function literal(text, type, negative) {
      if (type === 'f64') {
        const n = String(Number(text) * (negative ? -1 : 1));
        const value = Object.is(Number(text) * (negative ? -1 : 1), -0) ? '-0' : n;
        if (value === 'Infinity' || value === '-Infinity') return value.replace('Infinity', 'INFINITY');
        return /[.e]/.test(value) ? value : `${value}.0`;
      }
      const bits = wide(type) ? 64 : 32;
      const n = BigInt.asUintN(bits, BigInt(text) * (negative ? -1n : 1n));
      return `((${CTYPE[type]})UINT${bits}_C(${n}))`;
    }

    // Arithmetic is done unsigned so that overflow wraps, exactly as in WebAssembly.
    function binary(op, type, a, b, node) {
      if (type === 'f64') return `${a} ${op} ${b}`;
      const U = UNSIGNED[type];
      const mask = wide(type) ? 63 : 31;
      if (op === '+' || op === '-' || op === '*') return `(${CTYPE[type]})((${U})${a} ${op} (${U})${b})`;
      if (op === '/' || op === '%') {
        const min = type === 'i32' ? 'INT32_MIN' : 'INT64_MIN';
        out(`if (${b} == 0) huzail_trap(${message('division by zero', node)});`);
        if (signed(type) && op === '/') out(`if (${a} == ${min} && ${b} == -1) huzail_trap(${message('division overflow', node)});`);
        if (signed(type) && op === '%') return `${b} == -1 ? 0 : ${a} % ${b}`;
        return `${a} ${op} ${b}`;
      }
      if (op === '<<') return `(${CTYPE[type]})((${U})${a} << (${b} & ${mask}))`;
      if (op === '>>') return `${a} >> (${b} & ${mask})`;
      if (op === '>>>') return `(${CTYPE[type]})((${U})${a} >> (${b} & ${mask}))`;
      return `${a} ${op} ${b}`;
    }

    function convert(a, from, to, node) {
      if (from === 'f64' && to !== 'f64') {
        const range = {
          i32: ['> -2147483649.0', '< 2147483648.0'], u32: ['> -1.0', '< 4294967296.0'],
          i64: ['>= -9223372036854775808.0', '< 9223372036854775808.0'], u64: ['> -1.0', '< 18446744073709551616.0'],
        }[to];
        out(`if (!(${a} ${range[0]} && ${a} ${range[1]})) huzail_trap(${message('number cannot be converted', node)});`);
      }
      return `(${CTYPE[to]})${a}`;
    }

    function element(name, index, node) {
      const array = lookup(name);
      const i = expr(index);
      out(`if ((uint32_t)${i} >= (uint32_t)${array.len}) huzail_trap(${message('index out of bounds', node)});`);
      return { array, place: `${array.ptr}[${i}]` };
    }

    function slice(e) {
      const array = lookup(e.name);
      if (e.k === 'name') return `${array.ptr}, ${array.len}`;
      const start = expr(e.start);
      const end = expr(e.end);
      out(`if ((uint32_t)${end} > (uint32_t)${array.len} || (uint32_t)${start} > (uint32_t)${end}) huzail_trap(${message('sub-array out of bounds', e)});`);
      return `${array.ptr} + ${start}, ${end} - ${start}`;
    }

    // Returns a C name or constant holding the value. Statements keep left-to-right order.
    function expr(e) {
      switch (e.k) {
        case 'int':
        case 'float':
          return literal(e.text, e.type, false);
        case 'bool':
          return e.value ? '1' : '0';
        case 'name': {
          if (!consts.has(e.name)) return temp(e.type, lookup(e.name).name);
          let c = consts.get(e.name);
          const negative = c.k === 'unary';
          if (negative) c = c.arg;
          return literal(c.text, e.type, negative);
        }
        case 'index': {
          const { place } = element(e.name, e.index, e);
          return temp(e.type, place);
        }
        case 'unary': {
          if (e.op === '-' && (e.arg.k === 'int' || e.arg.k === 'float')) return literal(e.arg.text, e.type, true);
          const a = expr(e.arg);
          if (e.op === '!') return temp('bool', `!${a}`);
          if (e.op === '~') return temp(e.type, `(${CTYPE[e.type]})~(${UNSIGNED[e.type]})${a}`);
          return temp(e.type, e.type === 'f64' ? `-${a}` : `(${CTYPE[e.type]})(0u - (${UNSIGNED[e.type]})${a})`);
        }
        case 'binary': {
          if (e.op === '&&' || e.op === '||') {
            const result = temp('bool', expr(e.left));
            block(`if (${e.op === '&&' ? '' : '!'}${result})`, () => out(`${result} = ${expr(e.right)};`));
            return result;
          }
          const a = expr(e.left);
          const b = expr(e.right);
          if (e.type === 'bool' && !['&', '|', '^'].includes(e.op)) return temp('bool', `${a} ${e.op} ${b}`);
          return temp(e.type, binary(e.op, e.type, a, b, e));
        }
        case 'call':
          return call(e);
        default:
          throw new Error(`cannot emit ${e.k}`);
      }
    }

    function print(args) {
      args.forEach((arg, i) => {
        const space = i ? ' ' : '';
        if (arg.k === 'string') {
          out(`printf("${space}%s", ${JSON.stringify(arg.value)});`);
          return;
        }
        const value = expr(arg);
        const format = { i32: '%d', u32: '%u', i64: '%lld', u64: '%llu', f64: '%.17g', bool: '%s' }[arg.type];
        const cast = { i64: '(long long)', u64: '(unsigned long long)' }[arg.type] ?? '';
        out(`printf("${space}${format}", ${arg.type === 'bool' ? `${value} ? "true" : "false"` : cast + value});`);
      });
      out('printf("\\n");');
    }

    function call(e) {
      const { name, args } = e;
      const t = e.type;
      if (name === 'print') { print(args); return ''; }
      if (name === 'len') return temp('i32', lookup(args[0].name).len);
      const target = functions.get(name);
      if (target) {
        const list = target.params.map((p, i) => (p.type.kind === 'slice' ? slice(args[i]) : expr(args[i]))).join(', ');
        const text = `f_${name}(${list})`;
        if (!t) { out(`${text};`); return ''; }
        return temp(t, text);
      }
      const values = args.map(expr);
      const [a, b] = values;
      if (CTYPE[name]) return temp(name, convert(a, args[0].type, name, e));
      if (name === 'popcount') return temp(t, `(${CTYPE[t]})__builtin_popcount${wide(t) ? 'll' : ''}((${UNSIGNED[t]})${a})`);
      if (name === 'sqrt' || name === 'floor') return temp('f64', `${name}(${a})`);
      if (name === 'abs') return temp(t, t === 'f64' ? `fabs(${a})` : `${a} < 0 ? (${CTYPE[t]})(0u - (${UNSIGNED[t]})${a}) : ${a}`);
      if (t === 'f64') return temp(t, `huzail_${name}(${a}, ${b})`);
      return temp(t, `${a} ${name === 'min' ? '<' : '>'} ${b} ? ${a} : ${b}`);
    }

    function assertion(s) {
      const c = s.cond;
      const reason = message(s.message ? `assert failed: ${s.message}` : 'assert failed', s);
      if (c.k === 'binary' && ['==', '!=', '<', '<=', '>', '>='].includes(c.op)) {
        const a = expr(c.left);
        const b = expr(c.right);
        block(`if (!(${a} ${c.op} ${b}))`, () => {
          const show = (label, name, type) => {
            scopes.at(-1).set(label, { name });
            return { k: 'name', name: label, type };
          };
          print([{ k: 'string', value: '  left:' }, show('\0l', a, c.left.type), { k: 'string', value: ' right:' }, show('\0r', b, c.right.type)]);
          out(`huzail_trap(${reason});`);
        });
        return;
      }
      out(`if (!${expr(c)}) huzail_trap(${reason});`);
    }

    function statement(s) {
      switch (s.k) {
        case 'let': {
          const value = expr(s.value);
          const name = fresh(`v_${s.name}`);
          out(`${CTYPE[s.value.type]} ${name} = ${value};`);
          scopes.at(-1).set(s.name, { name });
          break;
        }
        case 'array': {
          const count = Number((s.size.k === 'name' ? consts.get(s.size.name) : s.size).text);
          const ptr = fresh(`a_${s.name}`);
          frame += Math.ceil((count * ELEMENTS[s.elem].size) / 8) * 8;
          out(`${CTYPE[s.elem]} ${ptr}[${count}];`);
          out(`memset(${ptr}, 0, sizeof ${ptr});`);
          scopes.at(-1).set(s.name, { ptr, len: String(count), elem: s.elem });
          (s.init ?? []).forEach((item, i) => {
            const value = expr(item);
            out(`${ptr}[${i}] = (${CTYPE[s.elem]})${value};`);
          });
          break;
        }
        case 'assign': {
          const { target, op } = s;
          if (target.k === 'name') {
            const { name } = lookup(target.name);
            const type = s.value.type;
            if (!op) { out(`${name} = ${expr(s.value)};`); break; }
            const old = temp(type, name);
            out(`${name} = ${binary(op, type, old, expr(s.value), s)};`);
            break;
          }
          const { array, place } = element(target.name, target.index, target);
          const type = ELEMENTS[array.elem].value;
          if (!op) { out(`${place} = (${CTYPE[array.elem]})${expr(s.value)};`); break; }
          const old = temp(type, place);
          out(`${place} = (${CTYPE[array.elem]})(${binary(op, type, old, expr(s.value), s)});`);
          break;
        }
        case 'if': {
          const cond = expr(s.cond);
          block(`if (${cond})`, () => s.then.forEach(statement));
          if (s.otherwise.length) block('else', () => s.otherwise.forEach(statement));
          break;
        }
        case 'while':
          block('for (;;)', () => {
            out(`if (!${expr(s.cond)}) break;`);
            s.body.forEach(statement);
          });
          break;
        case 'for': {
          const start = expr(s.start);
          const end = expr(s.end);
          const name = fresh(`v_${s.name}`);
          block(`for (int32_t ${name} = ${start}; ${name} < ${end}; ${name}++)`, () => {
            scopes.at(-1).set(s.name, { name });
            s.body.forEach(statement);
          });
          break;
        }
        case 'break':
        case 'continue':
          out(`${s.k};`);
          break;
        case 'return': {
          const value = s.value ? expr(s.value) : '';
          out('huzail_leave(HUZAIL_FRAME);');
          out(`return ${value};`);
          break;
        }
        case 'expr':
          call(s.value);
          break;
        case 'assert':
          assertion(s);
          break;
        default:
          throw new Error(`cannot emit ${s.k}`);
      }
    }

    const params = fn.params.map((p) => {
      if (p.type.kind !== 'slice') {
        const name = `p_${p.name}`;
        scopes[0].set(p.name, { name });
        return `${CTYPE[p.type.kind]} ${name}`;
      }
      const info = { ptr: `p_${p.name}`, len: `p_${p.name}_len`, elem: p.type.elem };
      scopes[0].set(p.name, info);
      return `${p.mutable ? '' : 'const '}${CTYPE[p.type.elem]} *${info.ptr}, int32_t ${info.len}`;
    });
    fn.body.forEach(statement);
    if (!fn.result) out('huzail_leave(HUZAIL_FRAME);');
    const head = `static ${fn.result ? CTYPE[fn.result] : 'void'} f_${fn.cname}(${params.join(', ') || 'void'})`;
    const enter = `  huzail_enter(${frame}, ${message('out of stack space', fn)});`;
    const end = fn.result ? ['  huzail_trap(0);'] : [];
    return { head, params, code: [`${head} {`, enter, ...lines.map((l) => l.replaceAll('HUZAIL_FRAME', String(frame))), ...end, '}'].join('\n') };
  }

  const tests = [];
  for (const fn of program.functions) {
    fn.cname = fn.testName === undefined ? fn.name : `test_${tests.push(fn) - 1}`;
    functions.get(fn.name).cname = fn.cname;
  }
  const emitted = program.functions.map(emitFunction);
  const header = [];
  const wrappers = [];
  program.functions.forEach((fn, i) => {
    if (!fn.exported || fn.testName !== undefined) return;
    const params = [...emitted[i].params, ...(fn.result ? [`${CTYPE[fn.result]} *result`] : [])];
    const signature = `int32_t hz_${fn.name}(${params.join(', ') || 'void'})`;
    const args = fn.params.flatMap((p) => (p.type.kind === 'slice' ? [`p_${p.name}`, `p_${p.name}_len`] : [`p_${p.name}`])).join(', ');
    header.push(`HUZAIL_API ${signature};`);
    wrappers.push(`HUZAIL_API ${signature} {
  huzail_depth = 0;
  huzail_used = 0;
  if (setjmp(huzail_env)) return huzail_code;
  ${fn.result ? `${CTYPE[fn.result]} value = ` : ''}f_${fn.name}(${args});
  ${fn.result ? 'if (result) *result = value;\n  ' : ''}return 0;
}`);
  });
  const testRunner = `HUZAIL_API int32_t huzail_run_tests(void) {
  int32_t failed = 0;
${tests.map((fn, i) => `  huzail_depth = 0;
  huzail_used = 0;
  if (setjmp(huzail_env)) { failed += 1; printf("FAIL  %s\\n      %s\\n", ${JSON.stringify(fn.testName)}, huzail_error_message(huzail_code)); }
  else { f_test_${i}(); printf("pass  %s\\n", ${JSON.stringify(fn.testName)}); }`).join('\n')}
  printf("%d passed, %d failed\\n", ${tests.length} - failed, failed);
  return failed;
}`;
  const errors = `HUZAIL_API const char *huzail_error_message(int32_t code) {
  static const char *const messages[] = {
${messages.map((m) => `    ${JSON.stringify(m)},`).join('\n')}
  };
  return code >= 0 && code < ${messages.length} ? messages[code] : "unknown error";
}`;
  const prototypes = emitted.map((f) => `${f.head};`).join('\n');
  return {
    c: [PRELUDE, prototypes, errors, ...emitted.map((f) => f.code), ...wrappers, testRunner,
      '#ifdef HUZAIL_TEST_MAIN\nint main(void) { return huzail_run_tests() != 0; }\n#endif', ''].join('\n\n'),
    h: `/* Generated by Huzail. Each function returns 0, or an error code for huzail_error_message(). */
#pragma once
#include <stdint.h>
#ifndef HUZAIL_API
#define HUZAIL_API
#endif
${header.join('\n')}
HUZAIL_API const char *huzail_error_message(int32_t code);
`,
  };
}
