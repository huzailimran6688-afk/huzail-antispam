# Huzail in Huzail Antispam

Huzail is this project's own language for hot loops. Files end in `.huzail` and
compile to WebAssembly at load time with `huzail/compiler.js`. No dependencies and
no build step. Lesson for people: `huzail/TUTORIAL.md`. Full reference:
`huzail/LANGUAGE.md`.

## What runs on Huzail

| Work | Kernel | Called from |
|---|---|---|
| Video and image pHash | `lib/image.huzail` | `src/extractors/views.js` |
| FFT and spectral peaks for audio landmarks | `lib/landmarks.huzail` | `src/extractors/landmarks.js` |
| Candidate lookup for picture hashes | `lib/postings.huzail` | `src/search.js` via `huzail/posting-table.js` |
| Indexes that accept add and remove | `lib/within.huzail` | `huzail/growing.js` |

The other modules in `lib/` (SimHash, window matching, the older audio signature)
are part of the language's library. The app no longer uses them.

Still JavaScript: file reading, ffmpeg, PDF and DOCX parsing, phrase hashing,
SHA-256, exact lookups, SQLite, HTTP, and every match decision. Rules live only in
`src/matcher.js` and `src/thresholds.js`.

## Index

`BooleanIndex` keeps picture hashes in one `PostingTable` and everything that
matches exactly (phrases, audio landmarks, byte chunks) in a map with one number
per record. Adding does not rebuild anything. Removing marks records dead, and a
structure is compacted once most of it is dead. A picture probe guarantees
candidates up to 15 bits apart.

After changing any matching rule, run `npm run bench` and compare with
`docs/accuracy-after.json`. Tune on `--split tune` only.

## Writing Huzail

```
use "match.huzail"                  // relative to this file
const SIZE = 64

export fn name(a: u64[], out: mut i32[], limit: i32) -> i32 {
  var scratch: i32[SIZE]            // zeroed, per call
  for i in 0..len(a) { out[i] = hamming(a[i], 0) }
  return limit
}

test "what it does" {
  var a: u64[2] = [1, 3]
  var out: i32[2]
  assert name(a, out, 5) == 5, "optional message"
  assert out[1] == 2
}
```

- Types: `i32 u32 i64 u64 f64 bool`; arrays of `u8 i16 u16 i32 u32 i64 u64 f64`.
- `let` is fixed, `var` can change. No implicit conversion: `i32(x)`, `u64(x)`, `f64(x)`.
- Flow: `if / else if`, `while`, `for i in a..b` (i32), `break`, `continue`, `return`.
- Sub-array `f(data[a..b])`. Builtins: `len popcount abs min max sqrt floor print assert`.
- Not available: structs, strings (except in `print`/`assert`/`test`), allocation,
  returning arrays, calling into JavaScript.

## Rules

1. Commands: `node huzail/cli.js check|test|run|build <file.huzail>`.
2. A new module must be added to `huzail/antispam.huzail` with `use`. All modules
   share one namespace.
3. Local arrays in one function are limited to 1 MiB. Allocate larger tables from
   JavaScript with `alloc()`.
4. A kernel that replaces existing code needs a test comparing it with a plain
   JavaScript version on random input.
5. Integers wrap on overflow. Endless loops are not stopped. Never compile source
   that came from an upload or a user.
6. After any change: `node --test huzail/test/*.test.js` and `npm test`.
