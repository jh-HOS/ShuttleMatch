// Deterministic seeded PRNG (mulberry32). Client and server pass the same uint32 seed
// so the shared matching logic produces the same assignment on both sides.
export function seededRandom(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) {
    throw new TypeError('seed must be a uint32 integer');
  }
  let a = seed;
  return function random() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
