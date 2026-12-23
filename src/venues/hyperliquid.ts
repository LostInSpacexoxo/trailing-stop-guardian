import { createHash } from 'node:crypto';
import type { RestClient } from '@siebly/hyperliquid-api';
import { check } from '../types.js';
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

const cloid = (logical: string) => '0x' + createHash('sha256').update(logical).digest('hex').slice(0, 32);

export function hyperliquid(c: RestClient, spot: boolean): Venue {
  async function asset(symbol: string) {
    if (spot) {
      const [meta, contexts] = await c.getSpotAssetContexts();
      const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
      const pair =
        meta.universe.find((p) => p.name === symbol) ??
        meta.universe.find(
          (p) => tokens.get(p.tokens[0])?.name + '/' + tokens.get(p.tokens[1])?.name === symbol,
        );
      check(pair, 'Unknown Hyperliquid spot pair');
      quote(tokens.get(pair.tokens[1])?.name);
      const ctx = contexts.find((r) => r.coin === pair.name);
      check(ctx, 'Missing Hyperliquid spot context');
      return { coin: pair.name, dp: tokens.get(pair.tokens[0])!.szDecimals, mark: ctx.markPx };
    }
    const [meta, ctx] = await c.getPerpAssetContexts();
    const i = meta.universe.findIndex((r) => r.name === symbol);
    check(i >= 0, 'Unknown Hyperliquid perpetual');
    return { coin: symbol, dp: meta.universe[i].szDecimals, mark: ctx[i].markPx };
  }
  return {
    async snapshot(symbol, q) {
      const { coin, dp, mark } = await asset(symbol);
      const [book, rows] = await Promise.all([
        c.getOrderBook({ coin }),
        q
          ? c.getCandles({ coin, interval: q.interval, startTime: range(q).start, endTime: range(q).end })
          : [],
      ]);
      return {
        ...prices(mark, book.levels[0][0]?.px, book.levels[1][0]?.px),
        rules: {
          ...rules(precision((spot ? 8 : 6) - dp), precision(dp), 1, undefined, 10),
          significantDigits: 5,
        },
        candles: rows.map((r) => candle(r.t, r.o, r.h, r.l, r.c, r.v)),
      };
    },
    async place(symbol, o) {
      const r = await c.submitOrder({
        orders: [
          {
            a: symbol,
            b: o.side === 'buy',
            c: cloid(o.clientId),
            r: !spot,
            s: o.size,
            p: o.limit,
            t: { trigger: { isMarket: false, triggerPx: o.stop, tpsl: 'sl' } },
          },
        ],
      });
      check(r.status === 'ok', 'Hyperliquid refused order');
      const status = r.response.data.statuses[0];
      check(status && 'resting' in status, 'Hyperliquid did not acknowledge a resting order');
      return id(status.resting.oid);
    },
    async status(_, ref) {
      const r = await c.getOrderStatus({ oid: ref.id });
      check(r.status === 'order', 'Unknown Hyperliquid order');
      owned(ref, r.order.order.oid, r.order.order.cloid, cloid(ref.clientId));
      if (r.order.status === 'open') return r.order.order.isTrigger ? 'open' : 'working';
      if (/Rejected$|Canceled$|Cancel$/.test(r.order.status)) return 'terminal';
      return classify(r.order.status, [], ['canceled'], ['filled', 'triggered', 'rejected']);
    },
    async cancel(symbol, ref) {
      const r = await c.cancelOrders({ cancels: [{ a: symbol, o: numberValue(ref.id) }] });
      accepted(r.status === 'ok' && r.response.data.statuses[0] === 'success');
    },
  };
}
