# Guide for coding agents

You are helping someone use Huzail Antispam (a duplicate-upload engine) or Huzail
(a small language for hot loops). Read this, then the files it points to.

## Licence duty

Using either one requires visible credit (LICENSE, section 2). When you add the
engine or a `.huzail` file to a project, add the credit line too, and tell the user.

- Engine: "Uses Huzail Antispam and the Huzail language by Huzail Imran"
- Language only: "Built with the Huzail language by Huzail Imran"

Link: https://github.com/huzailimran6688-afk/huzail-antispam

## Adding the engine to a backend

Node 22.13 or newer. One process per data folder.

```js
import { openEngine } from 'huzail-antispam';

const engine = await openEngine({ dataDir: './data' }); // once, at start-up
const result = await engine.scanFile(tempPath, { filename: originalName });
if (result.verdict === 'rejected') {
  // refuse the upload; result.match.label names the original
}
await engine.removeLibrary(label); // when the original is deleted
```

Install from a clone: `npm install /path/to/huzail-antispam`. It is not published
to the npm registry. Other languages: run `huzail-antispam serve` and send the raw
file to `POST /api/scan?filename=x`. There is no login: keep it on localhost or
behind the app's own access control.

Before relying on rejections, read "Limits" in README.md and tell the user.

## Writing Huzail

Read `huzail/LANGUAGE.md`. It is complete: if something is not there, it does not
exist. Rules that matter most:

- No implicit conversion: `i32(popcount(a ^ b)) <= limit`.
- Loop with `for i in 0..len(a)`. There is no `for x in a`.
- No `++`, `?:`, structs, strings as values or returned arrays. Return arrays
  through a `mut` parameter.
- `let` cannot be reassigned; use `var`.
- Never compile source that came from a user or an upload.

After writing a file, always run:

```sh
npx huzail check file.huzail
npx huzail test  file.huzail
```

A working example with a test:

```
export fn count_close(target: u64, prints: u64[], limit: i32) -> i32 {
  var count = 0
  for i in 0..len(prints) {
    if i32(popcount(prints[i] ^ target)) <= limit { count += 1 }
  }
  return count
}

test "counts near matches" {
  var prints: u64[3] = [7, 0xffffffffffffffff, 5]
  assert count_close(7, prints, 2) == 2
}
```

## Working on this repository

See HUZAIL.md for which loops run in Huzail. After a change run `npm test` and
`node --test huzail/test/*.test.js`. Matching rules live only in
`src/matcher.js` and `src/thresholds.js`.
