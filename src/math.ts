import { Decimal as BaseDecimal } from 'decimal.js';
import { check, exchanges, integer, minutes, validSymbol } from './types.js';
import type { Candle, Config, Rules, Snapshot, TrailState } from './types.js';

export const D = BaseDecimal.clone({ precision: 64 });
export function decimal(value: unknown, positive = true): BaseDecimal {
  check(
    (typeof value === 'string' || typeof value === 'number') &&
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(String(value)),
    'Invalid decimal',
  );
  const n = new D(value);
  check(
    n.isFinite() && Math.abs(n.e) <= 100 && n.sd() <= 32 && (positive ? n.gt(0) : n.gte(0)),
    'Decimal out of bounds',
  );
  return n;
}
export function normalize(c: Config) {
  check(
    exchanges.includes(c.exchange) &&
      ['spot', 'perp'].includes(c.market) &&
      ['long', 'short'].includes(c.side),
    'Invalid exchange, market or side',
  );
  check(validSymbol(c.symbol), 'Invalid symbol');
  check((c.trailPct != null) !== (c.trailAtr != null), 'Select exactly one trail mode');
  const required = (v: string) => decimal(v).toFixed();
  const optional = (v?: string, positive = true) => (v == null ? undefined : decimal(v, positive).toFixed());
  const allow = (list?: string[]) => {
    check(
      list === undefined ||
        (Array.isArray(list) &&
          list.every((x) => typeof x === 'string' && /^[A-Za-z0-9@._:/-]{1,80}$/.test(x))),
      'Invalid allowlist',
    );
    return list && [...new Set(list)].sort();
  };
  const n = {
    exchange: c.exchange,
    market: c.market,
    symbol: c.symbol,
    side: c.side,
    size: required(c.size),
    entryPrice: required(c.entryPrice),
    trailPct: optional(c.trailPct),
    trailAtr: optional(c.trailAtr),
    atrPeriod: integer(c.atrPeriod ?? 14, 1, 199),
    candleInterval: c.candleInterval ?? '15m',
    activationPct: optional(c.activationPct, false),
    breakevenTriggerPct: optional(c.breakevenTriggerPct, false),
    breakevenOffsetBps: optional(c.breakevenOffsetBps ?? '0', false)!,
    initialStop: optional(c.initialStop),
    minStepBps: optional(c.minStepBps ?? (c.minStepTicks == null ? '10' : '0'), false)!,
    minStepTicks: integer(c.minStepTicks ?? 1, 1),
    stopLimitOffsetBps: optional(c.stopLimitOffsetBps ?? '25', false)!,
    maxNotional: required(c.maxNotional ?? '1000'),
    maxOpenOrders: integer(c.maxOpenOrders ?? 1, 0),
    maxUpdates: integer(c.maxUpdates ?? 25, 0),
    maxDurationSec: integer(c.maxDurationSec ?? 300, 1, 2147483),
    allowExchanges: allow(c.allowExchanges),
    allowSymbols: allow(c.allowSymbols),
    clientIdPrefix: c.clientIdPrefix ?? 'tsg-',
    cooldownMs: integer(c.cooldownMs ?? 1000, 0, 2147483647),
  };
  check(Object.hasOwn(minutes, n.candleInterval), 'Unsupported candle interval');
  check(
    /^[A-Za-z0-9-]{1,8}$/.test(n.clientIdPrefix),
    'Client ID prefix must be 1–8 letters, digits or hyphens',
  );
  check(
    new D(n.stopLimitOffsetBps).lt(10000) &&
      new D(n.breakevenOffsetBps).lt(10000) &&
      new D(n.trailPct ?? 0).lt(100),
    'Percentage out of bounds',
  );
  return n;
}

/** Candles must be in strictly ascending time order. Seed with the first N true ranges. */
export function computeAtr(candles: Candle[], period = 14): string {
  integer(period, 1);
  check(candles.length >= period, 'Insufficient candles for ATR');
  let average = new D(0),
    previous: BaseDecimal | undefined;
  for (const [i, c] of candles.entries()) {
    check(Number.isSafeInteger(c.time) && (!i || c.time > candles[i - 1].time), 'Unordered candles');
    const high = decimal(c.high),
      low = decimal(c.low),
      close = decimal(c.close);
    check(high.gte(close) && low.lte(close), 'Invalid candle range');
    const range = D.max(high, previous ?? high).minus(D.min(low, previous ?? low));
    if (i < period) {
      average = average.plus(range);
      if (i === period - 1) average = average.div(period);
    } else
      average = average
        .mul(period - 1)
        .plus(range)
        .div(period);
    previous = close;
  }
  return average.toFixed();
}
function tick(price: BaseDecimal, rules: Rules) {
  const minimum = decimal(rules.tickSize);
  if (!rules.significantDigits) return minimum;
  return D.max(minimum, D.min(1, new D(10).pow(price.e - rules.significantDigits + 1)));
}
export function computeTrailingStop(config: Config, s: Snapshot, state: TrailState = {}) {
  const c = normalize(config);
  check(
    c.exchange === s.exchange && c.symbol === s.symbol && c.market === s.market,
    'Snapshot instrument mismatch',
  );
  const long = c.side === 'long',
    best = long ? D.max.bind(D) : D.min.bind(D);
  const entry = decimal(c.entryPrice),
    price = decimal(s.price);
  const watermark = best(entry, price, decimal(state.watermark ?? c.entryPrice));
  const shifted = (base: BaseDecimal, fraction: BaseDecimal) =>
    base.mul(long ? fraction.plus(1) : new D(1).minus(fraction));
  const reached = (level: BaseDecimal) => (long ? watermark.gte(level) : watermark.lte(level));
  const activationLevel = shifted(entry, new D(c.activationPct ?? 0).div(100));
  const active =
    c.activationPct === undefined || (long ? watermark.gt(activationLevel) : watermark.lt(activationLevel));
  const trigger =
    c.breakevenTriggerPct == null ? undefined : shifted(entry, new D(c.breakevenTriggerPct).div(100));
  const armed = !!state.breakevenArmed || (!!trigger && reached(trigger));
  const be = trigger && shifted(entry, new D(c.breakevenOffsetBps).div(10000));
  const atr = c.trailAtr && computeAtr(s.candles, c.atrPeriod);
  const distance = c.trailAtr ? new D(atr!).mul(c.trailAtr) : watermark.mul(c.trailPct!).div(100);
  const prev = state.stop && decimal(state.stop);
  const levels = [
    prev,
    c.initialStop && decimal(c.initialStop),
    armed && be,
    active && (long ? watermark.minus(distance) : watermark.plus(distance)),
  ].filter((x): x is BaseDecimal => x instanceof D);
  const round = (p: BaseDecimal) => {
    const step = tick(p, s.rules);
    return p
      .div(step)
      .toDecimalPlaces(0, long ? D.ROUND_FLOOR : D.ROUND_CEIL)
      .mul(step);
  };
  let stop = levels.length ? round(best(...levels)) : undefined;
  if (stop && prev) {
    const improvement = long ? stop.minus(prev) : prev.minus(stop);
    const needsBreakeven = armed && be && (long ? prev.lt(round(be)) : prev.gt(round(be)));
    if (
      improvement.lte(0) ||
      (!needsBreakeven &&
        improvement.lt(D.max(prev.mul(c.minStepBps).div(10000), tick(stop, s.rules).mul(c.minStepTicks))))
    )
      stop = prev;
  }
  const limit = stop && round(shifted(stop, new D(c.stopLimitOffsetBps).div(-10000)));
  const step = decimal(s.rules.stepSize),
    size = decimal(c.size).div(step).floor().mul(step);
  const units = size.mul(decimal(s.rules.multiplier)),
    notional = units.mul(price);
  const violations: string[] = [];
  if (size.lte(0) || (s.rules.minSize && size.lt(decimal(s.rules.minSize, false))))
    violations.push('min-size');
  if (
    s.rules.minNotional &&
    units.mul(D.min(price, stop ?? price, limit ?? price)).lt(decimal(s.rules.minNotional, false))
  )
    violations.push('min-notional');
  if (units.mul(D.max(price, stop ?? price, limit ?? price)).gt(c.maxNotional))
    violations.push('max-notional');
  if (!c.maxOpenOrders) violations.push('max-open-orders');
  if (c.allowExchanges && !c.allowExchanges.includes(c.exchange)) violations.push('exchange-allowlist');
  if (c.allowSymbols && !c.allowSymbols.includes(c.symbol)) violations.push('symbol-allowlist');
  if (stop && (stop.lte(0) || limit!.lte(0) || (long ? stop.gte(price) : stop.lte(price))))
    violations.push('stop-outside-protective-range');
  return {
    price: price.toFixed(),
    size: size.toFixed(),
    notional: notional.toFixed(),
    watermark: watermark.toFixed(),
    atr,
    trailDistance: distance.toFixed(),
    trailingActive: active,
    breakevenTrigger: trigger?.toFixed(),
    breakevenLevel: be?.toFixed(),
    breakevenArmed: armed,
    stop: stop?.toFixed(),
    limit: limit?.toFixed(),
    violations,
    caps: {
      maxNotional: c.maxNotional,
      maxOpenOrders: c.maxOpenOrders,
      maxUpdates: c.maxUpdates,
      maxDurationSec: c.maxDurationSec,
    },
  };
}
