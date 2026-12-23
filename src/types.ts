export const exchanges = ['gateio', 'kucoin', 'coinbase', 'hyperliquid', 'kraken', 'htx'] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = 'spot' | 'perp';
export interface Instrument {
  exchange: Exchange;
  market: Market;
  symbol: string;
}
export const minutes = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '1d': 1440 } as const;
export type Interval = keyof typeof minutes;
export interface Candle {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}
export interface Rules {
  tickSize: string;
  stepSize: string;
  multiplier: string;
  minSize?: string | null;
  minNotional?: string | null;
  /** Hyperliquid limits prices to five significant figures with an integer exception. */
  significantDigits?: number;
}
export interface Snapshot extends Instrument {
  price: string;
  bid?: string;
  ask?: string;
  rules: Rules;
  candles: Candle[];
}
export interface CandleQuery {
  interval: Interval;
  count: number;
}
export interface OrderRequest {
  side: 'sell' | 'buy';
  size: string;
  stop: string;
  limit: string;
  clientId: string;
}
export interface OrderRef {
  id: string;
  clientId: string;
}
export type OrderState = 'open' | 'working' | 'cancelled' | 'terminal';
export interface Adapter {
  snapshot(instrument: Instrument, candles?: CandleQuery): Promise<Snapshot>;
  authorize(instrument: Instrument): void;
  place(instrument: Instrument, order: OrderRequest): Promise<string>;
  status(instrument: Instrument, order: OrderRef): Promise<OrderState>;
  cancel(
    instrument: Instrument,
    order: OrderRef,
    options?: { deadline?: number; allowWorking?: boolean },
  ): Promise<void>;
}
export type Adapters = Record<Exchange, Adapter>;
export interface Config extends Instrument {
  side: 'long' | 'short';
  size: string;
  entryPrice: string;
  trailPct?: string;
  trailAtr?: string;
  atrPeriod?: number;
  candleInterval?: Interval;
  activationPct?: string;
  breakevenTriggerPct?: string;
  breakevenOffsetBps?: string;
  initialStop?: string;
  minStepBps?: string;
  minStepTicks?: number;
  stopLimitOffsetBps?: string;
  maxNotional?: string;
  maxOpenOrders?: number;
  maxUpdates?: number;
  maxDurationSec?: number;
  allowExchanges?: string[];
  allowSymbols?: string[];
  clientIdPrefix?: string;
  cooldownMs?: number;
}
export interface TrailState {
  watermark?: string;
  stop?: string;
  breakevenArmed?: boolean;
}

export class GuardianError extends Error {}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new GuardianError(message);
}
export function integer(value: number, min: number, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, 'Integer option out of bounds');
  return value;
}

export function validSymbol(symbol: unknown): symbol is string {
  return (
    typeof symbol === 'string' &&
    symbol.length <= 80 &&
    /^[A-Za-z0-9@][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)?$/.test(symbol)
  );
}
