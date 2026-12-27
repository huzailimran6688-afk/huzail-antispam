# Learn Huzail

Run every command from the `huzail-antispam` folder.

## 1. What it is

You write a `.huzail` file. The compiler (`huzail/compiler.js`) turns it into
WebAssembly, a fast, sandboxed machine code that Node can run. JavaScript does the
files, database and web server; Huzail does the heavy arithmetic.

```
file.huzail  ->  compiler.js  ->  WebAssembly  <-  your JavaScript calls it
```

## 2. Run your first file

Open `huzail/examples/lesson.huzail`, then:

```
node huzail/cli.js test huzail/examples/lesson.huzail
node huzail/cli.js run  huzail/examples/lesson.huzail distance 12 10
node huzail/cli.js run  huzail/examples/lesson.huzail count_close 15 [15,14,0] 1
```

The answers are `2 passed`, `2` and `2`.

## 3. Functions

```
export fn distance(a: u64, b: u64) -> i32 {
  return i32(popcount(a ^ b))
}
```

- `fn` makes a function. `export` lets JavaScript and the command line call it.
- `a: u64` is an input named `a`, an unsigned 64-bit number (a fingerprint).
- `-> i32` is the type of the answer.
- `^` marks the bits that differ, `popcount` counts them.

## 4. Types

| Type | Holds | Use it for |
|---|---|---|
| `i32` | whole number, about ±2 billion | counters, positions |
| `u32` | 0 to about 4 billion | sizes |
| `i64` | very large whole number | times |
| `u64` | 64 bits, never negative | fingerprints |
| `f64` | decimal number | audio, image maths |
| `bool` | `true` or `false` | decisions |
| `u8[]`, `i16[]`, `u64[]` ... | a list | pixels, sound, fingerprints |

Types never mix by themselves. Convert on purpose: `f64(count)`, `i32(x)`.

## 5. Variables and loops

```
let limit = 10          // cannot change
var count = 0           // can change
for i in 0..len(library) {   // i goes 0, 1, 2 ... last
  if library[i] == 0 { continue }
  count += 1
}
```

Also available: `while`, `break`, `else if`.

## 6. Lists

A list passed in is read-only. Add `mut` to write into it:

```
export fn distances(target: u64, library: u64[], out: mut i32[]) { ... }
```

A function cannot return a list. The caller makes one and you fill it.

A temporary list inside a function: `var votes: i32[64]` (starts at zero), or
`var sample: u8[3] = [1, 2, 3]`.

## 7. Tests

```
test "distance counts differing bits" {
  print("got", distance(12, 10))
  assert distance(12, 10) == 2
}
```

If an `assert` is false you see the file, line and both values.

## 8. Reading an error

```
lesson.huzail:6:25: '^' needs matching types, found u64 and i32; convert with i32(), i64() or f64()
```

That is file, line 6, column 19, then the problem, with a `^` under the spot.
`node huzail/cli.js check file.huzail` finds these without running anything.

## 9. Calling it from JavaScript

```js
import { load } from './huzail/runtime.js';
const { fns } = load('huzail/examples/lesson.huzail');
fns.count_close(15n, BigUint64Array.of(15n, 14n, 0n), 1); // 2
```

64-bit numbers are written with `n` in JavaScript (`15n`).

## 10. Try it yourself

Add this to the lesson file and run the tests again:

```
export fn closest(target: u64, library: u64[]) -> i32 {
  var best = 65
  for i in 0..len(library) {
    best = min(best, distance(target, library[i]))
  }
  return best
}

test "closest" {
  var library: u64[2] = [0, 7]
  assert closest(15, library) == 1
}
```
