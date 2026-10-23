export interface Rng {
  next(): number;
}

let current: Rng = { next: () => Math.random() };

/** Swap the global RNG (tests use a seeded one so behaviour is reproducible). */
export function setRng(r: Rng | null): void {
  current = r ?? { next: () => Math.random() };
}

export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return {
    next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

export const rng = {
  next: () => current.next(),
  int: (min: number, max: number) => Math.floor(current.next() * (max - min + 1)) + min,
  range: (min: number, max: number) => min + current.next() * (max - min),
  chance: (p: number) => current.next() < p,
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(current.next() * arr.length)];
  },
  shuffle<T>(arr: readonly T[]): T[] {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(current.next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  },
  /** multiplicative jitter: value * (1 ± spread) */
  jitter: (value: number, spread = 0.25) => value * (1 + (current.next() * 2 - 1) * spread),
};

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
