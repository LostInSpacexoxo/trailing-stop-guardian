import { createAdapters } from './adapters.js';
import { computeTrailingStop, normalize } from './math.js';
import type { Adapter, Config, TrailState } from './types.js';
export async function planStop(config: Config, adapter?: Adapter, state: TrailState = {}) {
  const c = normalize(config);
  const snapshot = await (adapter ?? createAdapters()[c.exchange]).snapshot(
    c,
    c.trailAtr ? { interval: c.candleInterval, count: Math.min(200, c.atrPeriod * 3) } : undefined,
  );
  return computeTrailingStop(c, snapshot, state);
}
