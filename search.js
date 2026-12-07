// Binary-search quality 0-100 for the highest setting whose output fits `target` bytes.
// If nothing fits, returns the smallest attempt flagged `missed`.
// enc(q, fast) -> ArrayBuffer | Blob
export async function searchTarget(enc, target, lo = 0, hi = 100) {
  let best = null, smallest = null;
  while (lo <= hi) {
    const q = (lo + hi) >> 1;
    const buf = await enc(q, true);
    const size = buf.byteLength ?? buf.size;
    if (!smallest || size < smallest.size) smallest = { buf, q, size };
    if (size <= target) { best = { buf, q, size }; lo = q + 1; } else hi = q - 1;
  }
  return best ?? { ...smallest, missed: true };
}

if (typeof window !== 'undefined' && location.search.includes('selftest')) {
  // fake encoder: size shrinks linearly with q
  const enc = async q => ({ size: 1000 + q * 100 });
  const a = await searchTarget(enc, 6000); console.assert(a.q === 50 && !a.missed, 'search fit', a);
  const b = await searchTarget(enc, 500); console.assert(b.q === 0 && b.missed, 'search miss', b);
  console.log('search selftest done');
}
