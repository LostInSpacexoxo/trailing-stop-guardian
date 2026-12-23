import type { DerivativesClient, SpotClient } from '@siebly/kraken-api';
import { D } from '../math.js';
import { check, minutes } from '../types.js';
import {
  accepted,
  classify,
  candle,
  id,
  numberValue,
  owned,
  precision,
  prices,
  quote,
  range,
  rules,
  type Venue,
} from './common.js';

export function krakenSpot(c: SpotClient): Venue {
  return {
    async snapshot(symbol, q) {
      const p = { pair: symbol };
      const [pairs, ticker, rows] = await Promise.all([
        c.getAssetPairs(p),
        c.getTicker(p),
        q && c.getCandles({ ...p, interval: minutes[q.interval], since: Math.floor(range(q).start / 1000) }),
      ]);
      const keys = Object.keys(pairs.result);
      check(keys.length === 1, 'Unknown Kraken pair');
      const key = keys[0],
        r = pairs.result[key],
        t = ticker.result[key];
      quote(r.quote);
      const bars = rows?.result[key] ?? [];
      check(Array.isArray(bars), 'Missing Kraken candles');
      return {
        ...prices(t.c[0], t.b[0], t.a[0]),
        rules: rules(
          r.tick_size ?? precision(r.pair_decimals),
          precision(r.lot_decimals),
          1,
          r.ordermin,
          r.costmin,
        ),
        candles: bars.map((r) => candle(r[0] * 1000, r[1], r[2], r[3], r[4], r[6])),
      };
    },
    async place(symbol, o) {
      const r = await c.submitOrder({
        pair: symbol,
        cl_ord_id: o.clientId,
        type: o.side,
        ordertype: 'stop-loss',
        price: o.stop,
        volume: o.size,
      });
      return id(r.result.txid?.[0]);
    },
    async status(_, ref) {
      const r = (await c.getOrders({ txid: ref.id })).result[ref.id];
      owned(ref, ref.id, r?.cl_ord_id);
      if (new D(r.vol_exec).gt(0)) return r.status === 'open' ? 'working' : 'terminal';
      return classify(r.status, ['open'], ['canceled'], ['closed', 'expired']);
    },
    async cancel(_, ref) {
      const r = await c.cancelOrder({ txid: ref.id });
      accepted(r.result.count === 1 && !r.result.pending);
    },
  };
}
export function krakenPerp(c: DerivativesClient): Venue {
  return {
    async snapshot(symbol, q) {
      const [instruments, b, t, rows] = await Promise.all([
        c.getInstruments(),
        c.getOrderbook({ symbol }),
        c.getTicker({ symbol }),
        q &&
          c.getCandles({
            symbol,
            tickType: 'mark',
            resolution: q.interval,
            count: q.count,
            to: Math.floor(range(q).end / 1000),
          }),
      ]);
      const r = instruments.instruments.find((r) => r.symbol.toUpperCase() === symbol.toUpperCase());
      check(
        r && /^PF_/i.test(r.symbol) && r.type !== 'futures_inverse' && t.ticker.tag === 'perpetual',
        'Expected a Kraken linear perpetual',
      );
      quote(r.quote ?? t.ticker.pair.split(':').pop());
      const bid = b.orderBook.bids.map((x) => x[0]),
        ask = b.orderBook.asks.map((x) => x[0]);
      return {
        ...prices(
          t.ticker.markPrice ?? t.ticker.last,
          bid.length ? D.max(...bid).toFixed() : undefined,
          ask.length ? D.min(...ask).toFixed() : undefined,
        ),
        rules: rules(r.tickSize, precision(r.contractValueTradePrecision), r.contractSize),
        candles: (rows?.candles ?? []).map((r) => candle(r.time, r.open, r.high, r.low, r.close, r.volume)),
      };
    },
    async place(symbol, o) {
      const { sendStatus: r } = await c.submitOrder({
        symbol,
        cliOrdId: o.clientId,
        side: o.side,
        orderType: 'stp',
        size: numberValue(o.size),
        stopPrice: numberValue(o.stop),
        reduceOnly: true,
        triggerSignal: 'mark',
      });
      accepted(r.status === 'placed');
      return id(r.order_id);
    },
    async status(symbol, ref) {
      const { orders } = await c.getOrderStatus({ orderIds: [ref.id] });
      const r = orders.find((r) => r.order.orderId === ref.id);
      check(r && r.order.symbol.toUpperCase() === symbol.toUpperCase(), 'Order market mismatch');
      owned(ref, r.order.orderId, r.order.cliOrdId);
      return r.status === 'ENTERED_BOOK'
        ? 'working'
        : classify(
            r.status,
            ['TRIGGER_PLACED'],
            ['CANCELLED'],
            ['FULLY_EXECUTED', 'REJECTED', 'TRIGGER_ACTIVATION_FAILURE'],
          );
    },
    async cancel(_, ref) {
      const { cancelStatus: r } = await c.cancelOrder({ order_id: ref.id });
      accepted(r.status === 'cancelled' && r.order_id === ref.id);
    },
  };
}
