import type { RestClient } from 'gateio-api';
import { check } from '../types.js';
import { D } from '../math.js';
import {
  accepted,
  classify,
  candle,
  id,
  owned,
  precision,
  prices,
  quote,
  rules,
  type Venue,
} from './common.js';

export function gateSpot(c: RestClient): Venue {
  return {
    async snapshot(symbol, q) {
      const pair = { currency_pair: symbol };
      const [instrument, tickers, rows] = await Promise.all([
        c.getSpotCurrencyPair(pair),
        c.getSpotTicker(pair),
        q ? c.getSpotCandles({ ...pair, interval: q.interval, limit: q.count + 1 }) : [],
      ]);
      const t = tickers.find((t) => t.currency_pair === symbol);
      check(t && instrument.id === symbol, 'Unknown Gate spot pair');
      quote(instrument.quote);
      return {
        ...prices(t.last, t.highest_bid, t.lowest_ask),
        rules: rules(
          precision(instrument.precision),
          precision(instrument.amount_precision),
          1,
          instrument.min_base_amount,
          instrument.min_quote_amount,
        ),
        candles: rows.map((r) => candle(Number(r[0]) * 1000, r[5], r[3], r[4], r[2], r[6])),
      };
    },
    async place(symbol, o) {
      const result = await c.submitSpotPriceTriggerOrder({
        market: symbol,
        trigger: { price: o.stop, rule: o.side === 'sell' ? '<=' : '>=' },
        put: {
          type: 'limit',
          side: o.side,
          price: o.limit,
          amount: o.size,
          account: 'normal',
          time_in_force: 'gtc',
          text: 't-' + o.clientId,
        },
      });
      return id('id_string' in result ? result.id_string : result.id);
    },
    async status(symbol, ref) {
      const r = await c.getPriceTriggeredOrder({ order_id: ref.id });
      owned(ref, 'id_string' in r ? r.id_string : r.id, r.put.text, 't-' + ref.clientId);
      check(r.market === symbol, 'Order market mismatch');
      return classify(r.status, ['open'], ['cancelled'], ['finish', 'failed', 'expired']);
    },
    async cancel(_, ref) {
      const r = await c.cancelSpotTriggeredOrder({ order_id: ref.id });
      accepted(id('id_string' in r ? r.id_string : r.id) === ref.id && r.status === 'cancelled');
    },
  };
}
// These pinned methods interpolate the ID directly into a URL, but declare
// it as a number. Preserve an int64 string through that boundary.
function pathId(value: string): number {
  check(/^\d+$/.test(value), 'Invalid Gate order ID');
  return value as unknown as number;
}
export function gatePerp(c: RestClient): Venue {
  return {
    async snapshot(symbol, q) {
      const params = { settle: 'usdt' as const, contract: symbol };
      const [r, tickers, rows] = await Promise.all([
        c.getFuturesContract(params),
        c.getFuturesTickers(params),
        q ? c.getFuturesCandles({ ...params, interval: q.interval, limit: q.count + 1 }) : [],
      ]);
      const t = tickers.find((t) => t.contract === symbol);
      check(t && r.name === symbol && r.type !== 'inverse', 'Unknown linear Gate contract');
      return {
        ...prices(t.mark_price ?? t.last, t.highest_bid, t.lowest_ask),
        rules: rules(
          r.order_price_round,
          r.enable_decimal && r.order_size_min ? r.order_size_min : 1,
          r.quanto_multiplier,
          r.order_size_min,
        ),
        candles: rows.map((r) => candle(r.t * 1000, r.o, r.h, r.l, r.c, r.v)),
      };
    },
    async place(symbol, o) {
      const sell = o.side === 'sell';
      const amount = new D(o.size).mul(sell ? -1 : 1).toFixed();
      const r = await c.submitFuturesPriceTriggeredOrder({
        settle: 'usdt',
        initial: {
          contract: symbol,
          amount,
          price: o.limit,
          tif: 'gtc',
          text: 't-' + o.clientId,
          reduce_only: true,
        },
        trigger: { price_type: 1, price: o.stop, rule: sell ? 2 : 1 },
        order_type: sell ? 'close-long-order' : 'close-short-order',
      });
      return id(r.id_string ?? r.id);
    },
    async status(symbol, ref) {
      const r = await c.getFuturesPriceTriggeredOrder({ settle: 'usdt', order_id: pathId(ref.id) });
      owned(ref, r.id_string ?? r.id, r.initial.text, 't-' + ref.clientId);
      check(r.initial.contract === symbol, 'Order market mismatch');
      return r.finish_as === 'cancelled'
        ? 'cancelled'
        : classify(r.status, ['open'], [], ['finished', 'invalid', 'inactive']);
    },
    async cancel(_, ref) {
      const r = await c.cancelFuturesPriceTriggeredOrder({ settle: 'usdt', order_id: pathId(ref.id) });
      accepted(id(r.id_string ?? r.id) === ref.id && r.finish_as === 'cancelled');
    },
  };
}
