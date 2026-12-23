import { getOrderIdPrefix, type SpotClient, type FuturesClient } from '@siebly/htx-api';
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
const periods = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '60min',
  '1d': '1day',
} as const;

export function htxSpot(c: SpotClient, account?: string): Venue {
  return {
    async snapshot(symbol, q) {
      const [settings, ticker, rows] = await Promise.all([
        c.getMarketSymbolsSettings({ symbols: symbol }),
        c.getTicker({ symbol }),
        q && c.getKlines({ symbol, period: periods[q.interval], size: q.count + 1 }),
      ]);
      const r = settings.data.find((r) => r.symbol === symbol),
        t = ticker.tick;
      check(r, 'Unknown HTX pair');
      quote(r.qc);
      return {
        ...prices(t.close, t.bid?.[0], t.ask?.[0]),
        rules: rules(precision(r.pp), precision(r.ap), 1, r.lominoa ?? r.minoa, r.minov),
        candles: (rows?.data ?? []).map((r) => candle(r.id * 1000, r.open, r.high, r.low, r.close, r.amount)),
      };
    },
    async place(symbol, o) {
      check(account, 'Missing HTX spot account ID');
      const r = await c.submitOrder({
        symbol,
        'account-id': account,
        'client-order-id': getOrderIdPrefix() + o.clientId,
        type: o.side === 'sell' ? 'sell-stop-limit' : 'buy-stop-limit',
        amount: o.size,
        price: o.limit,
        'stop-price': o.stop,
        operator: o.side === 'sell' ? 'lte' : 'gte',
      });
      accepted(r.status === 'ok');
      return id(r.data);
    },
    async status(symbol, ref) {
      const r = (await c.getOrder({ orderId: ref.id })).data;
      owned(ref, r.id, r['client-order-id'], getOrderIdPrefix() + ref.clientId);
      check(r.symbol === symbol, 'Order market mismatch');
      if (r.state === 'partial-filled') return 'working';
      if (new D(r['field-amount'] || 0).gt(0) && r.state === 'canceled') return 'terminal';
      return classify(
        r.state,
        ['submitted', 'created'],
        ['canceled'],
        ['filled', 'partial-canceled', 'rejected'],
      );
    },
    async cancel(symbol, ref) {
      const r = await c.cancelOrderById({ orderId: ref.id, symbol });
      accepted(
        r.status === 'ok' && id(r.data) === ref.id && (await this.status(symbol, ref)) === 'cancelled',
      );
    },
  };
}
export function htxPerp(c: FuturesClient): Venue {
  return {
    async snapshot(symbol, q) {
      const p = { contract_code: symbol };
      const [info, ticker, rows] = await Promise.all([
        c.getLinearSwapContractInfo(p),
        c.getLinearSwapTicker(p),
        q && c.getLinearSwapKlines({ ...p, period: periods[q.interval], size: q.count + 1 }),
      ]);
      const r = info.data.find((r) => r.contract_code === symbol),
        t = ticker.tick;
      check(r && symbol.endsWith('-USDT'), 'Expected HTX USDT swap');
      return {
        ...prices(t.close, t.bid?.[0], t.ask?.[0]),
        rules: rules(r.price_tick, 1, r.contract_size, 1),
        candles: (rows?.data ?? []).map((r) => candle(r.id * 1000, r.open, r.high, r.low, r.close, r.vol)),
      };
    },
    async place(symbol, o) {
      const r = await c.submitMultiAssetAlgoOrder({
        contract_code: symbol,
        type: 'sl',
        margin_mode: 'cross',
        position_side: 'both',
        side: o.side,
        algo_client_order_id: o.clientId,
        volume: o.size,
        sl_type: 'market',
        sl_trigger_price: o.stop,
        sl_trigger_price_type: 'last',
        reduce_only: true,
      });
      return id(r.data.algo_id);
    },
    async status(symbol, ref) {
      const r = (await c.getMultiAssetAlgoOrder({ type: 'sl', algo_id: ref.id })).data;
      owned(ref, r.algo_id, r.algo_client_order_id);
      check(r.contract_code === symbol, 'Order market mismatch');
      return classify(
        r.state,
        ['live', 'created', 'submitted', 'open'],
        ['canceled', 'cancelled'],
        ['effective', 'triggered', 'failed', 'order_failed'],
      );
    },
    async cancel(symbol, ref) {
      const r = await c.cancelMultiAssetAlgoOrders([{ contract_code: symbol, algo_id: ref.id }]);
      accepted(
        r.data.some((item) => item.algo_id === ref.id && (!item.code || item.code === 200)) &&
          (await this.status(symbol, ref)) === 'cancelled',
      );
    },
  };
}
