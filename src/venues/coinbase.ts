import type {
  CBAdvancedTradeClient,
  CBAdvancedTradeGlobalClient,
  AdvTradeGlobalGetTradingviewChartDataResult,
} from 'coinbase-api';
import { D, decimal } from '../math.js';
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
const granularity = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '30m': 'THIRTY_MINUTE',
  '1h': 'ONE_HOUR',
  '1d': 'ONE_DAY',
} as const;
const label = (clientId: string) => 'cbnode' + clientId;

export function coinbaseSpot(c: CBAdvancedTradeClient): Venue {
  return {
    async snapshot(symbol, q) {
      const pair = { product_id: symbol };
      const [r, book, rows] = await Promise.all([
        c.getPublicProduct(pair),
        c.getPublicProductBook({ ...pair, limit: 1 }),
        q &&
          c.getPublicProductCandles({
            ...pair,
            start: String(Math.floor(range(q).start / 1000)),
            end: String(Math.floor(range(q).end / 1000)),
            granularity: granularity[q.interval],
            limit: q.count,
          }),
      ]);
      check(r.product_id === symbol && r.product_type === 'SPOT', 'Unknown Coinbase spot product');
      quote(r.quote_currency_id);
      return {
        ...prices(r.price, book.pricebook.bids[0]?.price, book.pricebook.asks[0]?.price),
        rules: rules(
          r.price_increment || r.quote_increment,
          r.base_increment,
          1,
          r.base_min_size,
          r.quote_min_size,
        ),
        candles: (rows?.candles ?? []).map((r) =>
          candle(Number(r.start) * 1000, r.open, r.high, r.low, r.close, r.volume),
        ),
      };
    },
    async place(symbol, o) {
      const r = await c.submitOrder({
        product_id: symbol,
        client_order_id: label(o.clientId),
        side: o.side === 'sell' ? 'SELL' : 'BUY',
        order_configuration: {
          stop_limit_stop_limit_gtc: {
            base_size: o.size,
            limit_price: o.limit,
            stop_price: o.stop,
            stop_direction: o.side === 'sell' ? 'STOP_DIRECTION_STOP_DOWN' : 'STOP_DIRECTION_STOP_UP',
          },
        },
      });
      accepted(r.success);
      return id(r.success_response?.order_id);
    },
    async status(symbol, ref) {
      const { order: r } = await c.getOrder({ order_id: ref.id });
      owned(ref, r.order_id, r.client_order_id, label(ref.clientId));
      check(r.product_id === symbol, 'Order market mismatch');
      if (
        r.status === 'OPEN' &&
        (new D(r.filled_size || 0).gt(0) || r.trigger_status === 'TRIGGER_STATUS_TRIGGERED')
      )
        return 'working';
      if (r.status === 'CANCELLED' && new D(r.filled_size || 0).gt(0)) return 'terminal';
      return classify(r.status, ['OPEN'], ['CANCELLED'], ['FILLED', 'EXPIRED', 'FAILED']);
    },
    async cancel(symbol, ref) {
      const { results } = await c.cancelOrders({ order_ids: [ref.id] });
      accepted(results.some((r) => r.success && r.order_id === ref.id));
      accepted((await this.status(symbol, ref)) === 'cancelled');
    },
  };
}
export function coinbasePerp(c: CBAdvancedTradeGlobalClient): Venue {
  return {
    async snapshot(symbol, q) {
      const p = { instrument_name: symbol };
      const [r, t, chart] = await Promise.all([
        c.getInstrument(p),
        c.getTicker(p),
        q &&
          (c.get('/api/v2/public/get_tradingview_chart_data', {
            ...p,
            start_timestamp: range(q).start,
            end_timestamp: range(q).end,
            resolution: q.interval === '1d' ? '1D' : String(minutes[q.interval]),
          }) as Promise<AdvTradeGlobalGetTradingviewChartDataResult> | undefined),
      ]);
      check(
        r.instrument_name === symbol &&
          r.settlement_currency === 'USDC' &&
          (r.instrument_type ?? r.future_type) === 'linear' &&
          r.settlement_period === 'perpetual',
        'Expected a Global USDC linear perpetual',
      );
      const multiplier = decimal(r.contract_size);
      const min =
        r.min_trade_amount == null || String(r.min_trade_amount) === ''
          ? undefined
          : decimal(r.min_trade_amount, false).div(multiplier).toFixed();
      return {
        ...prices(t.mark_price ?? t.last_price, t.best_bid_price, t.best_ask_price),
        rules: rules(
          r.tick_size,
          r.qty_tick_size ? decimal(r.qty_tick_size).div(multiplier).toFixed() : 1,
          r.contract_size,
          min,
        ),
        candles: (chart?.ticks ?? []).map((time, i) =>
          candle(
            time,
            chart!.open?.[i],
            chart!.high?.[i],
            chart!.low?.[i],
            chart!.close?.[i],
            chart!.volume?.[i],
          ),
        ),
      };
    },
    async place(symbol, o) {
      const p = {
        instrument_name: symbol,
        contracts: numberValue(o.size),
        type: 'stop_market' as const,
        label: label(o.clientId),
        reduce_only: true,
        trigger: 'mark_price' as const,
        trigger_price: numberValue(o.stop),
      };
      const { order } = o.side === 'sell' ? await c.submitSell(p) : await c.submitBuy(p);
      accepted(order.label === p.label && order.order_state === 'untriggered');
      return id(order.order_id);
    },
    async status(symbol, ref) {
      const r = await c.getOrderState({ order_id: ref.id });
      owned(ref, r.order_id, r.label, label(ref.clientId));
      check(r.instrument_name === symbol, 'Order market mismatch');
      return r.order_state === 'open'
        ? 'working'
        : classify(r.order_state, ['untriggered'], ['cancelled'], ['triggered', 'filled', 'rejected']);
    },
    async cancel(_, ref) {
      const r = await c.cancelOrder({ order_id: ref.id });
      accepted(r.order_id === ref.id && r.order_state === 'cancelled');
    },
  };
}
