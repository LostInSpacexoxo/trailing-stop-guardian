import test from 'node:test';
import assert from 'node:assert/strict';
import { CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { createAdapters } from '../dist/index.js';

test('pinned Gate SDK sends the decimal contract header on the wire', async (t) => {
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new Headers(init.headers).get('X-Gate-Size-Decimal'), '1');
    assert.equal(new Headers(init.headers).has('KEY'), false);
    const path = new URL(url).pathname;
    paths.push(path);
    const body = path.endsWith('/tickers')
      ? [{ contract: 'ETH_USDT', mark_price: '2100', highest_bid: '2099', lowest_ask: '2101' }]
      : {
          name: 'ETH_USDT',
          enable_decimal: true,
          order_size_min: '0.1',
          order_price_round: '0.01',
          quanto_multiplier: '0.01',
        };
    return Response.json(body);
  });
  const a = createAdapters({ env: {} }).gateio;
  const s = await a.snapshot({ exchange: 'gateio', market: 'perp', symbol: 'ETH_USDT' });
  assert.equal(s.rules.stepSize, '0.1');
  assert.deepEqual(paths.sort(), ['/api/v4/futures/usdt/contracts/ETH_USDT', '/api/v4/futures/usdt/tickers']);
});
test('pinned Global SDK issues a public GET with flat candle query parameters', async () => {
  const symbol = 'BTC_USDC-PERPETUAL';
  let candleRequests = 0;
  const client = new CBAdvancedTradeGlobalClient({
    customFetchFn: async (url, init) => {
      assert.equal(new Headers(init.headers).has('Authorization'), false);
      const u = new URL(url);
      if (init.method.toUpperCase() === 'GET') {
        assert.equal(u.pathname, '/api/v2/public/get_tradingview_chart_data');
        assert.equal(u.searchParams.get('instrument_name'), symbol);
        assert.equal(u.searchParams.get('resolution'), '15');
        candleRequests++;
        return Response.json({
          result: { ticks: [1000], open: [100], high: [101], low: [99], close: [100], volume: [2] },
        });
      }
      const rpc = JSON.parse(init.body);
      const result =
        rpc.method === 'public/get_instrument'
          ? {
              instrument_name: symbol,
              settlement_currency: 'USDC',
              instrument_type: 'linear',
              settlement_period: 'perpetual',
              contract_size: 0.0001,
              tick_size: 0.1,
            }
          : { mark_price: 100, last_price: 100, best_bid_price: 99, best_ask_price: 101 };
      return Response.json({ id: rpc.id, result });
    },
  });
  const a = createAdapters({ env: {}, clients: { coinbase: { perp: client } } }).coinbase;
  const s = await a.snapshot({ exchange: 'coinbase', market: 'perp', symbol }, { interval: '15m', count: 1 });
  assert.equal(candleRequests, 1);
  assert.equal(s.candles[0].close, '100');
});
