import { D, decimal } from '../math.js';
import { check, integer, minutes } from '../types.js';
import type { Candle, CandleQuery, OrderRef, OrderRequest, OrderState, Rules, Snapshot } from '../types.js';

export interface Venue {
  snapshot(symbol: string, candles?: CandleQuery): Promise<Omit<Snapshot, 'exchange' | 'symbol' | 'market'>>;
  place(symbol: string, order: OrderRequest): Promise<string>;
  status(symbol: string, order: OrderRef): Promise<OrderState>;
  cancel(symbol: string, order: OrderRef): Promise<void>;
}
export function id(value: unknown): string {
  check(
    (typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value)) ||
      (typeof value === 'number' && Number.isSafeInteger(value) && value > 0),
    'Invalid exchange order ID',
  );
  return String(value);
}
export function owned(ref: OrderRef, exchangeId: unknown, clientId: unknown, expected = ref.clientId) {
  check(id(exchangeId) === ref.id && clientId === expected, 'Exchange order identity mismatch');
}
export function accepted(value: unknown) {
  check(value, 'Exchange did not confirm the requested action');
}
export function classify(
  value: unknown,
  open: string[],
  cancelled: string[],
  terminal: string[],
): OrderState {
  check(typeof value === 'string', 'Missing exchange order state');
  if (open.includes(value)) return 'open';
  if (cancelled.includes(value)) return 'cancelled';
  check(terminal.includes(value), 'Unrecognized exchange order state; inspect the active order');
  return 'terminal';
}
export function numberValue(value: string) {
  const num = Number(value);
  check(Number.isFinite(num) && new D(String(num)).eq(value), 'SDK numeric field would lose precision');
  return num;
}
export function quote(currency?: string) {
  check(
    ['USD', 'USDT', 'USDC', 'ZUSD'].includes(currency?.toUpperCase() ?? ''),
    'A USD, USDT or USDC quote is required',
  );
}
export function precision(dp: number | undefined) {
  return new D(10).pow(-integer(dp!, 0, 30)).toFixed();
}
export function rules(
  tick: unknown,
  step: unknown,
  multiplier: unknown,
  min?: unknown,
  funds?: unknown,
): Rules {
  const minimum = (n: unknown) => (n == null || n === '' ? undefined : decimal(n, false).toFixed());
  return {
    tickSize: decimal(tick).toFixed(),
    stepSize: decimal(step).toFixed(),
    multiplier: decimal(multiplier).toFixed(),
    minSize: minimum(min),
    minNotional: minimum(funds),
  };
}
export function candle(
  time: number,
  open: unknown,
  high: unknown,
  low: unknown,
  close: unknown,
  volume: unknown,
): Candle {
  return {
    time: integer(time, 0),
    open: decimal(open).toFixed(),
    high: decimal(high).toFixed(),
    low: decimal(low).toFixed(),
    close: decimal(close).toFixed(),
    volume: decimal(volume, false).toFixed(),
  };
}
export function range(q: CandleQuery) {
  const duration = minutes[q.interval] * 60000;
  const end = Math.floor(Date.now() / duration) * duration;
  return { start: end - duration * q.count, end: end - 1 };
}
export function prices(price: unknown, bid: unknown, ask: unknown) {
  const optional = (n: unknown) =>
    n == null || n === '' || new D(String(n)).eq(0) ? undefined : decimal(n).toFixed();
  const b = optional(bid),
    a = optional(ask);
  check(!b || !a || new D(b).lte(a), 'Crossed order book');
  const p = optional(price) ?? (b && a && new D(b).plus(a).div(2).toFixed());
  check(p, 'Missing market price');
  return { price: p, bid: b, ask: a };
}
