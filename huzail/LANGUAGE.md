# Huzail 0.3 language reference

Complete. If something is not listed here, it does not exist.
To write Huzail: copy the patterns below, then run `huzail check` and `huzail test`.

## A whole program

```huzail
// Count, and locate, fingerprints close to a target.
const LIMIT = 10

fn distance(a: u64, b: u64) -> i32 {
  return i32(popcount(a ^ b))
}

export fn find_close(target: u64, library: u64[], found: mut i32[]) -> i32 {
  var count = 0
  for i in 0..len(library) {
    if distance(target, library[i]) <= LIMIT {
      if count < len(found) { found[count] = i }
      count += 1
    }
  }
  return count
}

test "finds the near copy" {
  var library: u64[3] = [7, 0xffffffffffffffff, 5]
  var found: i32[3]
  assert find_close(7, library, found) == 2
  assert found[1] == 2, "second match is at position 2"
}
```

## Grammar

```
file      = { use | const | function | test }
use       = "use" STRING
const     = "const" NAME "=" NUMBER
function  = ["export"] "fn" NAME "(" [params] ")" ["->" scalar] block
params    = NAME ":" ( scalar | ["mut"] element "[]" ) { "," ... }
test      = "test" STRING block
block     = "{" { statement [";"] } "}"
statement = "let" NAME [":" scalar] "=" expr
          | "var" NAME [":" scalar] "=" expr
          | "var" NAME ":" element "[" SIZE "]" ["=" "[" expr {"," expr} "]"]
          | target ("=" | "+=" | "-=" | "*=" | "/=" | "%=" | "&=" | "|=" | "^=" | "<<=" | ">>=") expr
          | "if" expr block { "else" "if" expr block } ["else" block]
          | "while" expr block
          | "for" NAME "in" expr ".." expr block
          | "break" | "continue" | "return" [expr]
          | "assert" expr ["," STRING]
          | call
scalar    = i32 u32 i64 u64 f64 bool
element   = u8 i16 u16 i32 u32 i64 u64 f64
```

Operators, loosest first: `||`, `&&`, comparisons, `|`, `^`, `&`, shifts, `+ -`, `* / %`,
then unary `- ! ~`. Comments are `//`. Numbers: `10`, `1_000`, `0xff`, `1.5`, `2e9`.

## Meaning

- **No implicit conversion.** Both sides of an operator have one type. Convert with
  `i32(x) u32(x) i64(x) u64(x) f64(x)`. A bare number takes the other side's type.
- Integers wrap on overflow. Shift counts are taken modulo the width and must have
  the same type as the value: `x >> u64(n)` when `x` is `u64`.
- `>>` keeps the sign on signed types. `>>>` never does.
- Reading a `u8`, `i16` or `u16` element gives `i32`. Storing keeps the low bits.
- Array parameters are read-only unless `mut`. Arrays cannot be returned or assigned.
- `var a: i32[64]` is zeroed each time the line runs. All local arrays of one
  function together are limited to 1 MiB (512 KiB across the call chain natively).
- `data[a..b]` is a view, only usable as a function argument.
- `for i in a..b`: `i` is `i32`, read-only, `b` excluded.
- These stop the call with an error: index out of bounds, division by zero,
  false `assert`, impossible `f64` to integer conversion, running out of stack.

## Builtins

| | |
|---|---|
| `len(a)` | array length, `i32` |
| `popcount(x)` | set bits, same integer type as `x` |
| `abs(x)` | signed integer or `f64` |
| `min(a, b)` `max(a, b)` | two numbers of one type |
| `sqrt(x)` `floor(x)` | `f64` |
| `print(a, "text", ...)` | debugging output |

## Not available

Structs, objects, maps, strings as values, `null`, pointers, closures, generics,
`switch`, `?:`, `++`, `--`, imports from JavaScript, files, network, threads,
memory allocation. Use parallel arrays for records, `if` for `?:`, `i += 1` for `i++`.

## Common mistakes

| Wrong | Right |
|---|---|
| `let n = 0` then `n += 1` | `var n = 0` |
| `if (x) == 1 && i++` | `if x == 1 { i += 1 }` |
| `popcount(a ^ b) <= limit` (`limit: i32`, `a: u64`) | `i32(popcount(a ^ b)) <= limit` |
| `fn f(a: i32[]) { a[0] = 1 }` | `fn f(a: mut i32[]) { a[0] = 1 }` |
| `-> i32[]` | pass `out: mut i32[]` |
| `for (i = 0; i < n; i++)` | `for i in 0..n` |

## Using the result

| From | How |
|---|---|
| Node | `load(url).fns.name(...)`, or `node --import huzail/register` and `import` |
| C, C++, Rust, Go, Python | `huzail build file.huzail out.so` (or `.dll`, `.c`) |

Native functions are called `hz_<name>`, take arrays as pointer and length, store the
result through a last pointer argument, and return 0 or an error code for
`huzail_error_message(code)`. They never exit the host process on a checked error.
Array lengths are trusted: the host must pass the true length.

## Stability

0.3 is young. It has automated tests but no production history, and syntax may
still change before 1.0.

## Similarity rules

```huzail
similar near = hamming(u64) <= 11
```

Top level only. The number is 0 to 20 and `u64` is the only type. It is used from
JavaScript, not inside Huzail code: `load(url).similar.near.build(fingerprints)`, which returns
`search(target)`, `add(fp)`, `remove(position)`, `size` and `plan`
`search` returns an `Int32Array` of positions,
unsorted. Not available in native (C) output.
