// Huzail compiler: source text -> WebAssembly bytes. No dependencies.
// Pipeline: lex -> parse (AST) -> type check and emit in one walk.

export class HuzailError extends Error {
  constructor(message, pos) {
    const line = pos.source.split('\n')[pos.line - 1] ?? '';
    super(`${pos.file}:${pos.line}:${pos.col}: ${message}\n  ${line}\n  ${' '.repeat(pos.col - 1)}^`);
    this.name = 'HuzailError';
    this.line = pos.line;
    this.col = pos.col;
  }
}

export const STACK_BYTES = 1 << 20;
export const LOG_ENTRIES = 4096;
export const HEAP_START = STACK_BYTES + LOG_ENTRIES * 16;

const SCALARS = new Set(['i32', 'u32', 'i64', 'u64', 'f64', 'bool']);
export const ELEMENTS = {
  u8: { size: 1, align: 0, load: 0x2d, store: 0x3a, value: 'i32' },
  i16: { size: 2, align: 1, load: 0x2e, store: 0x3b, value: 'i32' },
  u16: { size: 2, align: 1, load: 0x2f, store: 0x3b, value: 'i32' },
  i32: { size: 4, align: 2, load: 0x28, store: 0x36, value: 'i32' },
  i64: { size: 8, align: 3, load: 0x29, store: 0x37, value: 'i64' },
  f64: { size: 8, align: 3, load: 0x2b, store: 0x39, value: 'f64' },
  u32: { size: 4, align: 2, load: 0x28, store: 0x36, value: 'u32' },
  u64: { size: 8, align: 3, load: 0x29, store: 0x37, value: 'u64' },
};
const KEYWORDS = new Set(['fn', 'export', 'const', 'let', 'var', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue', 'mut', 'true', 'false', 'assert', 'test', 'use']);

// ---------- Lexer ----------

const PUNCT = ['>>>=', '>>>', '<<=', '>>=', '->', '..', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '+', '-', '*', '/', '%', '&', '|', '^', '~', '!', '=', '<', '>', '(', ')', '{', '}', '[', ']', ',', ':', ';'];

function lex(source, filename) {
  const tokens = [];
  const string = /"[^"\n]*"/y;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const number = /0x[0-9a-fA-F_]+|\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?/y;
  const ident = /[A-Za-z_]\w*/y;
  const match = (re) => {
    re.lastIndex = i;
    return re.exec(source)?.[0];
  };
  while (i < source.length) {
    const c = source[i];
    if (c === '\n') { i += 1; line += 1; lineStart = i; continue; }
    if (/\s/.test(c)) { i += 1; continue; }
    if (source.startsWith('//', i)) {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    const pos = { line, col: i - lineStart + 1, file: filename, source };
    let text = match(string);
    if (text) {
      tokens.push({ type: 'string', text, value: text.slice(1, -1), ...pos });
    } else if ((text = match(number))) {
      const clean = text.replaceAll('_', '');
      const float = !clean.startsWith('0x') && /[.eE]/.test(clean);
      tokens.push({ type: float ? 'float' : 'int', text: clean, ...pos });
    } else if ((text = match(ident))) {
      tokens.push({ type: KEYWORDS.has(text) ? text : 'ident', text, ...pos });
    } else if ((text = PUNCT.find((p) => source.startsWith(p, i)))) {
      tokens.push({ type: text, text, ...pos });
    } else {
      throw new HuzailError(`unexpected character '${c}'`, pos);
    }
    i += text.length;
  }
  tokens.push({ type: 'eof', text: 'end of file', line, col: i - lineStart + 1, file: filename, source });
  return tokens;
}

// ---------- Parser ----------

// Higher binds tighter. Bitwise operators bind tighter than comparisons (unlike C).
const PRECEDENCE = {
  '||': 1, '&&': 2,
  '==': 3, '!=': 3, '<': 3, '<=': 3, '>': 3, '>=': 3,
  '|': 4, '^': 5, '&': 6,
  '<<': 7, '>>': 7, '>>>': 7,
  '+': 8, '-': 8,
  '*': 9, '/': 9, '%': 9,
};
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=']);

function parse(source, filename) {
  const tokens = lex(source, filename);
  let p = 0;
  const peek = () => tokens[p];
  const next = () => tokens[p++];
  const fail = (message, at = peek()) => { throw new HuzailError(message, at); };
  const eat = (type) => (peek().type === type ? next() : null);
  const expect = (type, what = `'${type}'`) => eat(type) ?? fail(`expected ${what}, found '${peek().text}'`);

  function parseType() {
    const name = expect('ident', 'a type');
    if (eat('[')) {
      if (!ELEMENTS[name.text]) fail(`'${name.text}' cannot be an array element type`, name);
      expect(']');
      return { kind: 'slice', elem: name.text };
    }
    if (!SCALARS.has(name.text)) fail(`unknown type '${name.text}'`, name);
    return { kind: name.text };
  }

  function primary() {
    const t = next();
    if (t.type === 'int' || t.type === 'float') return { k: t.type, text: t.text, pos: t };
    if (t.type === 'string') return { k: 'string', value: t.value, pos: t };
    if (t.type === 'true' || t.type === 'false') return { k: 'bool', value: t.type === 'true', pos: t };
    if (t.type === '(') {
      const e = expression();
      expect(')');
      return e;
    }
    if (t.type === '-' || t.type === '!' || t.type === '~') return { k: 'unary', op: t.type, arg: primary(), pos: t };
    if (t.type !== 'ident') fail(`expected a value, found '${t.text}'`, t);
    if (eat('(')) {
      const args = [];
      while (!eat(')')) {
        args.push(expression());
        if (peek().type !== ')') expect(',');
      }
      return { k: 'call', name: t.text, args, pos: t };
    }
    if (peek().type === '[' && peek().line === t.line) {
      next();
      const index = expression();
      if (eat('..')) {
        const end = expression();
        expect(']');
        return { k: 'sub', name: t.text, start: index, end, pos: t };
      }
      expect(']');
      return { k: 'index', name: t.text, index, pos: t };
    }
    return { k: 'name', name: t.text, pos: t };
  }

  function expression(min = 1) {
    let left = primary();
    for (;;) {
      const t = peek();
      const prec = PRECEDENCE[t.type];
      if (!prec || prec < min) return left;
      next();
      left = { k: 'binary', op: t.type, left, right: expression(prec + 1), pos: t };
    }
  }

  function block() {
    expect('{');
    const body = [];
    while (!eat('}')) {
      if (peek().type === 'eof') fail("expected '}'");
      body.push(statement());
      eat(';');
    }
    return body;
  }

  function ifStatement(pos) {
    const cond = expression();
    const then = block();
    let otherwise = [];
    if (eat('else')) {
      const at = peek();
      otherwise = eat('if') ? [ifStatement(at)] : block();
    }
    return { k: 'if', cond, then, otherwise, pos };
  }

  function statement() {
    const t = peek();
    if (eat('let') || eat('var')) {
      const name = expect('ident', 'a variable name');
      const type = eat(':') ? expect('ident', 'a type') : null;
      if (type && eat('[')) {
        if (t.type !== 'var') fail('arrays must be declared with var', t);
        if (!ELEMENTS[type.text]) fail(`'${type.text}' cannot be an array element type`, type);
        const size = expression();
        expect(']');
        let init = null;
        if (eat('=')) {
          expect('[');
          init = [];
          while (!eat(']')) {
            init.push(expression());
            if (peek().type !== ']') expect(',');
          }
        }
        return { k: 'array', name: name.text, elem: type.text, size, init, pos: name };
      }
      if (type && !SCALARS.has(type.text)) fail(`unknown type '${type.text}'`, type);
      expect('=');
      return { k: 'let', name: name.text, mutable: t.type === 'var', type: type?.text, value: expression(), pos: name };
    }
    if (eat('assert')) {
      const cond = expression();
      const message = eat(',') ? expect('string', 'a message in quotes').value : null;
      return { k: 'assert', cond, message, pos: t };
    }
    if (eat('if')) return ifStatement(t);
    if (eat('while')) return { k: 'while', cond: expression(), body: block(), pos: t };
    if (eat('for')) {
      const name = expect('ident', 'a loop variable');
      expect('in');
      const start = expression();
      expect('..');
      const end = expression();
      return { k: 'for', name: name.text, start, end, body: block(), pos: name };
    }
    if (eat('return')) {
      const bare = peek().type === '}' || peek().type === ';' || peek().line !== t.line;
      return { k: 'return', value: bare ? null : expression(), pos: t };
    }
    if (eat('break') || eat('continue')) return { k: t.type, pos: t };
    const target = expression();
    if (ASSIGN.has(peek().type)) {
      const op = next();
      if (target.k !== 'name' && target.k !== 'index') fail('cannot assign to this', t);
      return { k: 'assign', target, op: op.type.slice(0, -1), value: expression(), pos: op };
    }
    if (target.k !== 'call') fail('this expression does nothing', t);
    return { k: 'expr', value: target, pos: t };
  }

  const program = { uses: [], consts: [], functions: [], similar: [] };
  while (peek().type !== 'eof') {
    if (eat('use')) {
      const path = expect('string', 'a file name in quotes');
      program.uses.push({ path: path.value, pos: path });
      eat(';');
      continue;
    }
    // `similar` is only a keyword here, so it stays usable as a variable name.
    if (peek().type === 'ident' && peek().text === 'similar') {
      next();
      const name = expect('ident', 'a rule name');
      expect('=');
      if (expect('ident', "'hamming'").text !== 'hamming') fail('the only rule available is hamming(u64) <= N', name);
      expect('(');
      if (expect('ident', "'u64'").text !== 'u64') fail('hamming compares u64 fingerprints', name);
      expect(')');
      expect('<=');
      const max = expect('int', 'a whole number from 0 to 20');
      if (Number(max.text) > 20) fail('the distance must be from 0 to 20', max);
      program.similar.push({ name: name.text, max: Number(max.text), pos: name });
      eat(';');
      continue;
    }
    if (eat('test')) {
      const name = expect('string', 'a test name in quotes');
      program.functions.push({ name: `test ${name.value}`, testName: name.value, exported: true, params: [], result: null, body: block(), pos: name });
      continue;
    }
    if (eat('const')) {
      const name = expect('ident', 'a constant name');
      expect('=');
      program.consts.push({ name: name.text, value: expression(), pos: name });
      eat(';');
      continue;
    }
    const exported = !!eat('export');
    expect('fn', "'fn' or 'const'");
    const name = expect('ident', 'a function name');
    expect('(');
    const params = [];
    while (!eat(')')) {
      const pname = expect('ident', 'a parameter name');
      expect(':');
      const mutable = !!eat('mut');
      const type = parseType();
      if (mutable && type.kind !== 'slice') fail('only array parameters can be mut', pname);
      params.push({ name: pname.text, type, mutable, pos: pname });
      if (peek().type !== ')') expect(',');
    }
    let result = null;
    if (eat('->')) {
      const at = peek();
      result = parseType();
      // Returning an array could leak a pointer into a dead stack frame.
      if (result.kind === 'slice') fail('functions cannot return arrays; write into a mut parameter instead', at);
      result = result.kind;
    }
    program.functions.push({ name: name.text, exported, params, result, body: block(), pos: name });
  }
  return program;
}

// ---------- Binary encoding ----------

function uleb(n) {
  const out = [];
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
  return out;
}

function sleb(value) {
  let v = BigInt(value);
  const out = [];
  for (;;) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    if ((v === 0n && !(byte & 0x40)) || (v === -1n && byte & 0x40)) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

const f64Bytes = (x) => [...new Uint8Array(new Float64Array([x]).buffer)];
const vec = (items) => [...uleb(items.length), ...items.flat()];
const str = (s) => vec([...Buffer.from(s, 'utf8')]);
const section = (id, body) => [id, ...uleb(body.length), ...body];
const VALTYPE = { i32: 0x7f, u32: 0x7f, i64: 0x7e, u64: 0x7e, f64: 0x7c, bool: 0x7f };
const INTS = new Set(['i32', 'u32', 'i64', 'u64']);
const wide = (type) => type === 'i64' || type === 'u64';
const unsigned = (type) => type === 'u32' || type === 'u64';
const zeroOf = (type) => [wide(type) ? 0x42 : 0x41, 0];
const PRINT_TAG = { i32: 1, u32: 2, i64: 3, u64: 4, f64: 5, bool: 6, string: 7, newline: 8 };

// ---------- Type checking and code generation ----------

const ARITH = {
  '+': { i32: 0x6a, i64: 0x7c, f64: 0xa0 },
  '-': { i32: 0x6b, i64: 0x7d, f64: 0xa1 },
  '*': { i32: 0x6c, i64: 0x7e, f64: 0xa2 },
  '/': { i32: 0x6d, i64: 0x7f, f64: 0xa3 },
  '%': { i32: 0x6f, i64: 0x81 },
  '&': { i32: 0x71, i64: 0x83, bool: 0x71 },
  '|': { i32: 0x72, i64: 0x84, bool: 0x72 },
  '^': { i32: 0x73, i64: 0x85, bool: 0x73 },
  '<<': { i32: 0x74, i64: 0x86 },
  '>>': { i32: 0x75, i64: 0x87 },
  '>>>': { i32: 0x76, i64: 0x88 },
};
const COMPARE = {
  '==': { i32: 0x46, i64: 0x51, f64: 0x61, bool: 0x46 },
  '!=': { i32: 0x47, i64: 0x52, f64: 0x62, bool: 0x47 },
  '<': { i32: 0x48, i64: 0x53, f64: 0x63 },
  '>': { i32: 0x4a, i64: 0x55, f64: 0x64 },
  '<=': { i32: 0x4c, i64: 0x57, f64: 0x65 },
  '>=': { i32: 0x4e, i64: 0x59, f64: 0x66 },
};
// Unsigned types share most opcodes; division, shifts and ordering differ.
for (const [op, row] of Object.entries(ARITH)) {
  if (row.i32 !== undefined) row.u32 = { '/': 0x6e, '%': 0x70, '>>': 0x76 }[op] ?? row.i32;
  if (row.i64 !== undefined) row.u64 = { '/': 0x80, '%': 0x82, '>>': 0x88 }[op] ?? row.i64;
}
for (const [op, row] of Object.entries(COMPARE)) {
  row.u32 = { '<': 0x49, '>': 0x4b, '<=': 0x4d, '>=': 0x4f }[op] ?? row.i32;
  row.u64 = { '<': 0x54, '>': 0x56, '<=': 0x58, '>=': 0x5a }[op] ?? row.i64;
}

function convert(from, to) {
  if (from === to) return [];
  if (to === 'f64') return [{ i32: 0xb7, bool: 0xb7, u32: 0xb8, i64: 0xb9, u64: 0xba }[from]];
  if (from === 'f64') return [{ i32: 0xaa, u32: 0xab, i64: 0xb0, u64: 0xb1 }[to]];
  if (wide(from) === wide(to)) return [];
  if (wide(from)) return [0xa7];
  return [from === 'i32' ? 0xac : 0xad];
}

const get = (i) => [0x20, ...uleb(i)];
const set = (i) => [0x21, ...uleb(i)];
const i32const = (n) => [0x41, ...sleb(n)];
const isLiteral = (e) => e.k === 'int' || e.k === 'float' || (e.k === 'unary' && e.op !== '!' && isLiteral(e.arg));

export function compile(source, { filename = 'input.huzail', resolve, memoryMB = 64 } = {}) {
  const program = { consts: [], functions: [] };
  const similar = [];
  const seen = new Set([filename]);
  const include = (text, file) => {
    const part = parse(text, file);
    for (const use of part.uses) {
      if (!resolve) throw new HuzailError("'use' needs load(); it cannot read files from a plain string", use.pos);
      const found = resolve(file, use.path);
      if (!found) throw new HuzailError(`cannot find '${use.path}'`, use.pos);
      if (seen.has(found.filename)) continue;
      seen.add(found.filename);
      include(found.source, found.filename);
    }
    program.consts.push(...part.consts);
    program.functions.push(...part.functions);
    similar.push(...part.similar);
  };
  include(source, filename);
  const strings = [];
  const fail = (message, node) => { throw new HuzailError(message, node.pos ?? node); };
  const BUILTINS = new Set(['len', 'popcount', 'sqrt', 'floor', 'abs', 'min', 'max', 'i32', 'u32', 'i64', 'u64', 'f64', 'print']);

  const consts = new Map();
  for (const c of program.consts) {
    if (consts.has(c.name)) fail(`'${c.name}' is already defined`, c);
    let e = c.value;
    const negative = e.k === 'unary' && e.op === '-';
    if (negative) e = e.arg;
    if (e.k !== 'int' && e.k !== 'float') fail('a const must be a number', c);
    consts.set(c.name, c.value);
  }

  const functions = new Map();
  program.functions.forEach((fn, index) => {
    if (functions.has(fn.name) || consts.has(fn.name) || BUILTINS.has(fn.name)) fail(`'${fn.name}' is already defined`, fn);
    functions.set(fn.name, { ...fn, index });
  });

  similar.forEach((rule, i) => {
    if (functions.has(rule.name) || consts.has(rule.name) || similar.findIndex((r) => r.name === rule.name) !== i) fail(`'${rule.name}' is already defined`, rule);
  });

  // Each trap site gets an id so the runtime can report file, line and reason.
  const traps = [];
  const trapIf = (reason, node) => {
    return [0x04, 0x40, ...trap(reason, node), 0x0b];
  };
  const trap = (reason, node) => {
    traps.push({ reason, file: node.pos.file, line: node.pos.line });
    return [...i32const(traps.length), 0x24, 0x01, 0x00];
  };
  // Appends one entry to the print log. There are no imports, so the host reads it afterwards.
  const log = (tag, type, load) => {
    const store = type === 'f64' ? [0x39, 3] : wide(type) ? [0x37, 3] : [0x36, 2];
    const slot = [0x23, 0x02, ...i32const(16), 0x6c];
    return [
      0x23, 0x02, ...i32const(LOG_ENTRIES), 0x48, 0x04, 0x40,
      ...slot, ...i32const(PRINT_TAG[tag]), 0x36, 2, ...uleb(STACK_BYTES),
      ...slot, ...load, ...store, ...uleb(STACK_BYTES + 8),
      0x23, 0x02, ...i32const(1), 0x6a, 0x24, 0x02,
      0x0b,
    ];
  };
  const logText = (text) => {
    strings.push(text);
    return log('string', 'i32', i32const(strings.length - 1));
  };

  function genFunction(fn) {
    const locals = [];
    let scopes = [new Map()];
    let paramCount = 0;
    let frameSize = 0;
    let depth = 0;
    const loops = [];

    const newLocal = (type) => {
      locals.push(VALTYPE[type]);
      return paramCount + locals.length - 1;
    };
    const declare = (name, info, node) => {
      if (scopes.at(-1).has(name) || consts.has(name)) fail(`'${name}' is already defined`, node);
      scopes.at(-1).set(name, info);
    };
    const lookup = (name, node) => {
      for (let i = scopes.length - 1; i >= 0; i -= 1) {
        if (scopes[i].has(name)) return scopes[i].get(name);
      }
      return fail(`'${name}' is not defined`, node);
    };

    for (const param of fn.params) {
      if (param.type.kind === 'slice') {
        declare(param.name, { slice: param.type.elem, ptr: paramCount, len: paramCount + 1, mutable: param.mutable }, param);
        paramCount += 2;
      } else {
        declare(param.name, { type: param.type.kind, local: paramCount, mutable: false }, param);
        paramCount += 1;
      }
    }
    const savedSp = newLocal('i32');

    function value(e, want) {
      const out = expr(e, want);
      if (out.type !== want) fail(`expected ${want}, found ${out.type ?? 'no value'}`, e);
      return out.code;
    }

    function sliceInfo(name, node) {
      const info = lookup(name, node);
      if (!info.slice) fail(`'${name}' is not an array`, node);
      return info;
    }

    // Leaves the checked element address on the stack.
    function address(info, index, node) {
      const i = newLocal('i32');
      const meta = ELEMENTS[info.slice];
      return [
        ...value(index, 'i32'), ...set(i),
        ...get(i), ...get(info.len), 0x4f, // unsigned >= also catches negatives
        ...trapIf('index out of bounds', node),
        ...get(info.ptr), ...get(i), ...i32const(meta.align), 0x74, 0x6a,
      ];
    }

    // Returns { code } leaving (ptr, len) on the stack.
    function slice(e, elem, needMutable) {
      if (e.k !== 'name' && e.k !== 'sub') fail(`expected ${elem}[]`, e);
      const info = sliceInfo(e.name, e);
      if (info.slice !== elem) fail(`expected ${elem}[], found ${info.slice}[]`, e);
      if (needMutable && !info.mutable) fail(`'${e.name}' is read-only; declare the parameter as mut`, e);
      if (e.k === 'name') return [...get(info.ptr), ...get(info.len)];
      const start = newLocal('i32');
      const end = newLocal('i32');
      return [
        ...value(e.start, 'i32'), ...set(start),
        ...value(e.end, 'i32'), ...set(end),
        ...get(end), ...get(info.len), 0x4b,
        ...get(start), ...get(end), 0x4b, 0x72,
        ...trapIf('sub-array out of bounds', e),
        ...get(info.ptr), ...get(start), ...i32const(ELEMENTS[elem].align), 0x74, 0x6a,
        ...get(end), ...get(start), 0x6b,
      ];
    }

    function literal(e, hint, negative) {
      if (e.k === 'float' || hint === 'f64') {
        const n = Number(e.text) * (negative ? -1 : 1);
        return { type: 'f64', code: [0x44, ...f64Bytes(n)] };
      }
      const type = INTS.has(hint) ? hint : 'i32';
      const bits = wide(type) ? 64 : 32;
      if (negative && unsigned(type)) fail(`${type} cannot be negative`, e);
      let n = BigInt(e.text) * (negative ? -1n : 1n);
      const fullRange = unsigned(type) || e.text.startsWith('0x');
      const max = (1n << BigInt(fullRange ? bits : bits - 1)) - 1n;
      if (n > max || n < -(1n << BigInt(bits - 1))) fail(`number does not fit in ${type}`, e);
      n = BigInt.asIntN(bits, n);
      return { type, code: [wide(type) ? 0x42 : 0x41, ...sleb(n)] };
    }

    // Generates both sides so that a bare number takes the type of the other side.
    function pair(left, right, hint) {
      if (isLiteral(left) && !isLiteral(right)) {
        const b = expr(right, hint);
        return [expr(left, b.type), b];
      }
      const a = expr(left, hint);
      return [a, expr(right, a.type)];
    }

    function expr(e, hint) {
      const out = generate(e, hint);
      e.type = out.type;
      return out;
    }

    function generate(e, hint) {
      switch (e.k) {
        case 'int':
        case 'float':
          return literal(e, hint, false);
        case 'bool':
          return { type: 'bool', code: i32const(e.value ? 1 : 0) };
        case 'name': {
          if (consts.has(e.name)) return expr(consts.get(e.name), hint);
          const info = lookup(e.name, e);
          if (info.slice) fail(`'${e.name}' is an array; index it with [i]`, e);
          return { type: info.type, code: get(info.local) };
        }
        case 'index': {
          const info = sliceInfo(e.name, e);
          const meta = ELEMENTS[info.slice];
          return { type: meta.value, code: [...address(info, e.index, e), meta.load, meta.align, 0] };
        }
        case 'string':
          return fail('text is only allowed in print, assert and test names', e);
        case 'sub':
          return fail('a sub-array can only be passed to a function', e);
        case 'unary': {
          if (e.op === '-' && (e.arg.k === 'int' || e.arg.k === 'float')) return literal(e.arg, hint, true);
          const a = expr(e.arg, e.op === '!' ? 'bool' : hint);
          if (e.op === '!') {
            if (a.type !== 'bool') fail("'!' needs a bool", e);
            return { type: 'bool', code: [...a.code, 0x45] };
          }
          if (e.op === '~') {
            if (!INTS.has(a.type)) fail("'~' needs an integer", e);
            return { type: a.type, code: [...a.code, wide(a.type) ? 0x42 : 0x41, 0x7f, ARITH['^'][a.type]] };
          }
          if (a.type === 'f64') return { type: 'f64', code: [...a.code, 0x9a] };
          if (a.type !== 'i32' && a.type !== 'i64') fail("'-' needs a number", e);
          const zero = zeroOf(a.type);
          return { type: a.type, code: [...zero, ...a.code, ARITH['-'][a.type]] };
        }
        case 'binary': {
          if (e.op === '&&' || e.op === '||') {
            const a = value(e.left, 'bool');
            const b = value(e.right, 'bool');
            const code = e.op === '&&'
              ? [...a, 0x04, 0x7f, ...b, 0x05, ...i32const(0), 0x0b]
              : [...a, 0x04, 0x7f, ...i32const(1), 0x05, ...b, 0x0b];
            return { type: 'bool', code };
          }
          const comparing = e.op in COMPARE;
          const [a, b] = pair(e.left, e.right, comparing ? undefined : hint);
          if (a.type !== b.type) fail(`'${e.op}' needs matching types, found ${a.type} and ${b.type}; convert with i32(), i64() or f64()`, e);
          const op = (comparing ? COMPARE : ARITH)[e.op][a.type];
          if (op === undefined) fail(`'${e.op}' does not work on ${a.type}`, e);
          return { type: comparing ? 'bool' : a.type, code: [...a.code, ...b.code, op] };
        }
        case 'call':
          return call(e, hint);
        default:
          return fail('unsupported expression', e);
      }
    }

    function call(e, hint) {
      const arity = (n) => { if (e.args.length !== n) fail(`${e.name}() takes ${n} argument(s)`, e); };
      const [first] = e.args;
      switch (e.name) {
        case 'len': {
          arity(1);
          if (first.k !== 'name') fail('len() takes an array name', e);
          return { type: 'i32', code: get(sliceInfo(first.name, first).len) };
        }
        case 'i32':
        case 'u32':
        case 'i64':
        case 'u64':
        case 'f64': {
          arity(1);
          // A bare number converts directly, so i64(0xffffffffff) works.
          if (isLiteral(first)) {
            const direct = expr(first, e.name);
            return { type: e.name, code: [...direct.code, ...convert(direct.type, e.name)] };
          }
          const a = expr(first);
          if (!VALTYPE[a.type]) fail('cannot convert this', e);
          return { type: e.name, code: [...a.code, ...convert(a.type, e.name)] };
        }
        case 'popcount': {
          arity(1);
          const a = expr(first, hint);
          if (!INTS.has(a.type)) fail('popcount() needs an integer', e);
          return { type: a.type, code: [...a.code, wide(a.type) ? 0x7b : 0x69] };
        }
        case 'sqrt':
        case 'floor': {
          arity(1);
          return { type: 'f64', code: [...value(first, 'f64'), e.name === 'sqrt' ? 0x9f : 0x9c] };
        }
        case 'abs': {
          arity(1);
          const a = expr(first, hint);
          if (a.type === 'f64') return { type: 'f64', code: [...a.code, 0x99] };
          if (a.type !== 'i32' && a.type !== 'i64') fail('abs() needs a signed number', e);
          const x = newLocal(a.type);
          const zero = zeroOf(a.type);
          return {
            type: a.type,
            code: [...a.code, ...set(x), ...zero, ...get(x), ARITH['-'][a.type], ...get(x), ...get(x), ...zero, COMPARE['<'][a.type], 0x1b],
          };
        }
        case 'min':
        case 'max': {
          arity(2);
          const [a, b] = pair(e.args[0], e.args[1], hint);
          if (a.type !== b.type || a.type === 'bool') fail(`${e.name}() needs two numbers of the same type`, e);
          if (a.type === 'f64') return { type: 'f64', code: [...a.code, ...b.code, e.name === 'min' ? 0xa4 : 0xa5] };
          const x = newLocal(a.type);
          const y = newLocal(a.type);
          const op = COMPARE[e.name === 'min' ? '<' : '>'][a.type];
          return { type: a.type, code: [...a.code, ...set(x), ...b.code, ...set(y), ...get(x), ...get(y), ...get(x), ...get(y), op, 0x1b] };
        }
        case 'print': {
          const code = [];
          for (const arg of e.args) {
            if (arg.k === 'string') {
              code.push(...logText(arg.value));
              continue;
            }
            const a = expr(arg);
            if (!VALTYPE[a.type]) fail('cannot print this', arg);
            const x = newLocal(a.type);
            code.push(...a.code, ...set(x), ...log(a.type, a.type, get(x)));
          }
          return { type: null, code: [...code, ...log('newline', 'i32', i32const(0))] };
        }
        default: {
          const target = functions.get(e.name);
          if (!target) fail(`no function named '${e.name}'`, e);
          arity(target.params.length);
          const code = [];
          target.params.forEach((param, i) => {
            const arg = e.args[i];
            code.push(...(param.type.kind === 'slice' ? slice(arg, param.type.elem, param.mutable) : value(arg, param.type.kind)));
          });
          code.push(0x10, ...uleb(target.index));
          return { type: target.result, code };
        }
      }
    }

    function statements(list) {
      scopes.push(new Map());
      const code = [];
      for (const s of list) code.push(...statement(s));
      scopes.pop();
      return code;
    }

    function loop(cond, body, step) {
      // block { loop { exit-if-done; block { body } step; repeat } }
      depth += 2;
      loops.push({ breakAt: depth - 1, continueAt: depth + 1 });
      depth += 1;
      const inner = body();
      depth -= 3;
      loops.pop();
      return [0x02, 0x40, 0x03, 0x40, ...cond, 0x0d, 0x01, 0x02, 0x40, ...inner, 0x0b, ...step, 0x0c, 0x00, 0x0b, 0x0b];
    }

    function statement(s) {
      switch (s.k) {
        case 'let': {
          const out = expr(s.value, s.type);
          if (!out.type) fail('this call returns no value', s);
          if (s.type && out.type !== s.type) fail(`expected ${s.type}, found ${out.type}`, s);
          const local = newLocal(out.type);
          declare(s.name, { type: out.type, local, mutable: s.mutable }, s);
          return [...out.code, ...set(local)];
        }
        case 'array': {
          const sizeExpr = s.size.k === 'name' ? consts.get(s.size.name) : s.size;
          if (sizeExpr?.k !== 'int') fail('array size must be a whole number or const', s);
          const count = Number(sizeExpr.text);
          const bytes = Math.ceil((count * ELEMENTS[s.elem].size) / 8) * 8;
          if (count < 1 || frameSize + bytes > STACK_BYTES) fail('arrays in one function are limited to 1 MiB', s);
          const offset = frameSize;
          frameSize += bytes;
          const ptr = newLocal('i32');
          const len = newLocal('i32');
          declare(s.name, { slice: s.elem, ptr, len, mutable: true }, s);
          return [
            0x23, 0x00, ...i32const(offset), 0x6a, ...set(ptr),
            ...i32const(count), ...set(len),
            ...get(ptr), ...i32const(0), ...i32const(bytes), 0xfc, 0x0b, 0x00, // zero it
            ...(s.init ?? []).flatMap((item, i) => {
              if (i >= count) fail(`too many values for ${s.name}[${count}]`, item);
              const meta = ELEMENTS[s.elem];
              return [...get(ptr), ...value(item, meta.value), meta.store, meta.align, ...uleb(i * meta.size)];
            }),
          ];
        }
        case 'assign': {
          const { target, op } = s;
          if (target.k === 'name') {
            const info = lookup(target.name, target);
            if (info.slice || !info.mutable) fail(`'${target.name}' cannot be reassigned; declare it with var`, target);
            const rhs = op ? { k: 'binary', op, left: target, right: s.value, pos: s.pos } : s.value;
            return [...value(rhs, info.type), ...set(info.local)];
          }
          const info = sliceInfo(target.name, target);
          if (!info.mutable) fail(`'${target.name}' is read-only; declare the parameter as mut`, target);
          const meta = ELEMENTS[info.slice];
          const at = newLocal('i32');
          const code = [...address(info, target.index, target), ...set(at), ...get(at)];
          if (op) {
            // The index is evaluated once: load through the saved address.
            const old = newLocal(meta.value);
            scopes.push(new Map([['\0old', { type: meta.value, local: old, mutable: false }]]));
            const rhs = { k: 'binary', op, left: { k: 'name', name: '\0old', pos: s.pos }, right: s.value, pos: s.pos };
            code.push(...get(at), meta.load, meta.align, 0, ...set(old), ...value(rhs, meta.value));
            scopes.pop();
          } else {
            code.push(...value(s.value, meta.value));
          }
          return [...code, meta.store, meta.align, 0];
        }
        case 'assert': {
          const reason = s.message ? `assert failed: ${s.message}` : 'assert failed';
          const c = s.cond;
          if (c.k === 'binary' && c.op in COMPARE) {
            const [a, b] = pair(c.left, c.right);
            if (a.type !== b.type || COMPARE[c.op][a.type] === undefined) fail(`cannot compare ${a.type} and ${b.type}`, c);
            const x = newLocal(a.type);
            const y = newLocal(a.type);
            return [
              ...a.code, ...set(x), ...b.code, ...set(y),
              ...get(x), ...get(y), COMPARE[c.op][a.type], 0x45, 0x04, 0x40,
              ...logText('  left:'), ...log(a.type, a.type, get(x)),
              ...logText('  right:'), ...log(a.type, a.type, get(y)),
              ...log('newline', 'i32', i32const(0)),
              ...trap(reason, s), 0x0b,
            ];
          }
          return [...value(c, 'bool'), 0x45, ...trapIf(reason, s)];
        }
        case 'if': {
          const cond = value(s.cond, 'bool');
          depth += 1;
          const then = statements(s.then);
          const otherwise = statements(s.otherwise);
          depth -= 1;
          return [...cond, 0x04, 0x40, ...then, ...(otherwise.length ? [0x05, ...otherwise] : []), 0x0b];
        }
        case 'while': {
          const cond = [...value(s.cond, 'bool'), 0x45];
          return loop(cond, () => statements(s.body), []);
        }
        case 'for': {
          const start = value(s.start, 'i32');
          const end = value(s.end, 'i32');
          const i = newLocal('i32');
          const limit = newLocal('i32');
          scopes.push(new Map());
          declare(s.name, { type: 'i32', local: i, mutable: false }, s);
          const code = [
            ...start, ...set(i), ...end, ...set(limit),
            ...loop([...get(i), ...get(limit), 0x4e], () => statements(s.body), [...get(i), ...i32const(1), 0x6a, ...set(i)]),
          ];
          scopes.pop();
          return code;
        }
        case 'break':
        case 'continue': {
          const target = loops.at(-1);
          if (!target) fail(`'${s.k}' outside a loop`, s);
          return [0x0c, ...uleb(depth - (s.k === 'break' ? target.breakAt : target.continueAt))];
        }
        case 'return': {
          if (!!s.value !== !!fn.result) fail(fn.result ? `must return ${fn.result}` : 'this function returns nothing', s);
          return [...(s.value ? value(s.value, fn.result) : []), ...get(savedSp), 0x24, 0x00, 0x0f];
        }
        case 'expr': {
          const out = call(s.value);
          return [...out.code, ...(out.type ? [0x1a] : [])];
        }
        default:
          return fail('unsupported statement', s);
      }
    }

    const returns = (list) => list.some((s) => s.k === 'return' || (s.k === 'if' && returns(s.then) && returns(s.otherwise)));
    if (fn.result && !returns(fn.body)) fail(`'${fn.name}' must return ${fn.result} on every path`, fn);

    const body = statements(fn.body);
    const enter = [0x23, 0x00, ...set(savedSp)];
    if (frameSize) {
      enter.push(
        0x23, 0x00, ...i32const(frameSize), 0x6b, 0x24, 0x00,
        0x23, 0x00, ...i32const(0), 0x48, ...trapIf('out of stack space', fn),
      );
    }
    const leave = fn.result ? [0x00] : [...get(savedSp), 0x24, 0x00];
    const code = [...vec(locals.map((t) => [1, t])), ...enter, ...body, ...leave, 0x0b];
    return [...uleb(code.length), ...code];
  }

  const bodies = program.functions.map(genFunction);
  const flat = (type) => (type.kind === 'slice' ? [0x7f, 0x7f] : [VALTYPE[type.kind]]);
  const types = program.functions.map((fn) => [0x60, ...vec(fn.params.flatMap((p) => flat(p.type))), ...vec(fn.result ? [VALTYPE[fn.result]] : [])]);
  const exported = program.functions.filter((fn) => fn.exported);
  const exports = [
    [...str('memory'), 0x02, 0x00],
    [...str('__sp'), 0x03, 0x00],
    [...str('__trap'), 0x03, 0x01],
    [...str('__log'), 0x03, 0x02],
    ...exported.map((fn) => [...str(fn.name), 0x00, ...uleb(functions.get(fn.name).index)]),
  ];
  const mutableGlobal = (init) => [0x7f, 0x01, ...i32const(init), 0x0b];
  const pages = memoryMB * 16; // fixed size: a hard cap, and views never detach
  if (!Number.isInteger(pages) || pages < 32) throw new RangeError('memoryMB must be a whole number of at least 2');

  // No import section is ever emitted, so compiled code cannot reach the host.
  const wasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, vec(types)),
    ...section(3, vec(program.functions.map((_, i) => uleb(i)))),
    ...section(5, [1, 0x01, ...uleb(pages), ...uleb(pages)]),
    ...section(6, vec([mutableGlobal(STACK_BYTES), mutableGlobal(0), mutableGlobal(0)])),
    ...section(7, vec(exports)),
    ...section(10, vec(bodies)),
  ]);

  return {
    wasm,
    similar: similar.map(({ name, max }) => ({ name, max })),
    program: { consts, functions: program.functions },
    traps,
    strings,
    tests: program.functions.filter((fn) => fn.testName !== undefined).map((fn) => ({ name: fn.testName, export: fn.name })),
    signatures: Object.fromEntries(exported.filter((fn) => fn.testName === undefined).map((fn) => [fn.name, {
      params: fn.params.map((p) => ({ name: p.name, kind: p.type.kind, elem: p.type.elem, mutable: p.mutable })),
      result: fn.result,
    }])),
  };
}
