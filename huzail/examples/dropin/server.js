// The only change from the old version is this import line. It used to be:
//   import { countDuplicates } from './before.js';
import { countDuplicates } from './dupes.huzail';

const library = [0xf0f0n, 0xf0f1n, 0x1234n];
console.log(countDuplicates(0xf0f0n, library, 3)); // 2
