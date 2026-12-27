// A typical backend function: fingerprints as BigInt.
export function countDuplicates(target, library, limit) {
  let count = 0;
  for (const fingerprint of library) {
    let difference = target ^ fingerprint;
    let bits = 0;
    while (difference) {
      difference &= difference - 1n;
      bits += 1;
    }
    if (bits <= limit) count += 1;
  }
  return count;
}
