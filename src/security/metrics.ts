const counters = new Map<string, number>();

export function increment(metric: string, amount = 1): void {
  counters.set(metric, (counters.get(metric) ?? 0) + amount);
}

export function snapshot(): Record<string, number> {
  return Object.fromEntries([...counters.entries()].sort(([a], [b]) => a.localeCompare(b)));
}
