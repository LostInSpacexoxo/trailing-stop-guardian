import type { SpotClient, FuturesClient } from 'kucoin-api';
import { decimal } from '../math.js';
import { check, minutes } from '../types.js';
import {
  accepted,
  classify,
  candle,
  id,
  numberValue,
  owned,
  prices,
  quote,
  range,
  rules,
  type Venue,
} from './common.js';
const periods = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1hour',
  '1d': '1day',
} as const;

export function kucoinSpot(c: SpotClient): Venue {
  return {
    async snapshot(symbol, q) {
      const [instrument, ticker, rows] = await Promise.all([
        c.getSymbol({ symbol }),
        c.getTicker({ symbol }),
        q &&
          c.getKlines({
            symbol,
            type: periods[q.interval],
            startAt: Math.floor(range(q).start / 1000),
            endAt: Math.floor(range(q).end / 1000),
          }),
      ]);
      const r = instrument.data,
        t = ticker.data;
      check(r.symbol === symbol, 'Unknown KuCoin pair');
      quote(r.quoteCurrency);
      return {
        ...prices(t.price, t.bestBid, t.bestAsk),
        rules: rules(r.priceIncrement, r.baseIncrement, 1, r.baseMinSize, r.minFunds),
        candles: (rows?.data ?? []).map((r) => candle(Number(r[0]) * 1000, r[1], r[3], r[4], r[2], r[5])),
      };
    },
    async place(symbol, o) {
      const params = {
        symbol,
        side: o.side,
        type: 'limit' as const,
        stop: o.side === 'sell' ? 'loss' : 'entry',
        size: o.size,
        price: o.limit,
        stopPrice: o.stop,
        clientOid: o.clientId,
      };
      return id((await c.submitStopOrder(params)).data.orderId);
    },
    async status(symbol, ref) {
      const r = (await c.getStopOrderByOrderId({ orderId: ref.id })).data;
      owned(ref, r.id, r.clientOid);
      check(r.symbol === symbol, 'Order market mismatch');
      return classify(r.status, ['NEW'], ['CANCELLED', 'CANCELED'], ['TRIGGERED']);
    },
    async cancel(_, ref) {
      accepted((await c.cancelStopOrderById({ orderId: ref.id })).data.cancelledOrderIds.includes(ref.id));
    },
  };
}
export function kucoinPerp(c: FuturesClient): Venue {
  return {
    async snapshot(symbol, q) {
      const [instrument, ticker, rows] = await Promise.all([
        c.getSymbol({ symbol }),
        c.getTicker({ symbol }),
        q &&
          c.getKlines({ symbol, granularity: minutes[q.interval], from: range(q).start, to: range(q).end }),
      ]);
      const r = instrument.data,
        t = ticker.data;
      check(
        r.symbol === symbol && !r.isInverse && r.settleCurrency === 'USDT',
        'Expected a USDT linear contract',
      );
      return {
        ...prices(r.markPrice ?? t.price, t.bestBidPrice, t.bestAskPrice),
        rules: rules(r.tickSize, r.lotSize, r.multiplier, r.lotSize),
        candles: (rows?.data ?? []).map((r) => candle(r[0], r[1], r[2], r[3], r[4], r[5])),
      };
    },
    async place(symbol, o) {
      return id(
        (
          await c.submitOrder({
            symbol,
            clientOid: o.clientId,
            side: o.side,
            size: numberValue(o.size),
            type: 'market',
            stop: o.side === 'sell' ? 'down' : 'up',
            stopPriceType: 'MP',
            stopPrice: o.stop,
            reduceOnly: true,
          })
        ).data.orderId,
      );
    },
    async status(symbol, ref) {
      const r = (await c.getOrderByOrderId({ orderId: ref.id })).data;
      owned(ref, r.id, r.clientOid);
      check(r.symbol === symbol, 'Order market mismatch');
      if (r.isActive) return r.stopTriggered || decimal(r.dealSize ?? 0, false).gt(0) ? 'working' : 'open';
      if (r.cancelExist && decimal(r.dealSize ?? 0, false).isZero()) return 'cancelled';
      return classify(r.status, [], [], ['done']);
    },
    async cancel(_, ref) {
      accepted((await c.cancelOrderById({ orderId: ref.id })).data.cancelledOrderIds.includes(ref.id));
    },
  };
}
