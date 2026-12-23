import test from 'node:test';
import assert from 'node:assert/strict';
import { getOrderIdPrefix } from '@siebly/htx-api';
import { createAdapters, fetchMarketSnapshot } from '../dist/index.js';

const order = { side: 'sell', size: '2', stop: '95', limit: '94.7', clientId: 'tsg-example' };
const ref = { id: '123', clientId: order.clientId };
const env = new Proxy({}, { get: () => 'placeholder' });
const val = (x) => async () => x;
const row = { time: 1000, open: 90, high: 101, low: 80, close: 100, volume: 2 };
const short = { t: 1, o: 90, h: 101, l: 80, c: 100, v: 2 };
const htxRow = { ...row, id: 1, amount: 2, vol: 2 };
function lifecycle(exchange, market, symbol, client, verify) {
  test(exchange + ' ' + market + ' snapshot, order lifecycle and identity', async () => {
    const i = { exchange, market, symbol };
    const adapters = createAdapters({ clients: { [exchange]: { [market]: client } }, env });
    const s = await fetchMarketSnapshot(i, { interval: '15m', count: 1 }, adapters);
    assert.deepEqual([s.price, s.bid, s.ask], ['100', '99', '101']);
    assert.deepEqual(s.candles, [
      { time: 1000, open: '90', high: '101', low: '80', close: '100', volume: '2' },
    ]);
    assert.ok(s.rules.tickSize && s.rules.stepSize && s.rules.multiplier);
    verify?.(s);
    const a = adapters[exchange];
    assert.equal(await a.place(i, order), ref.id);
    assert.equal(await a.status(i, ref), 'open');
    await assert.rejects(a.status(i, { ...ref, clientId: 'someone-else' }), /identity/);
    await assert.rejects(a.cancel(i, { ...ref, clientId: 'someone-else' }), /identity/);
    await assert.rejects(a.cancel(i, ref, { deadline: 0 }), /deadline/);
    await a.cancel(i, ref);
  });
}
function request(check, result) {
  return async (p) => {
    check(p);
    return result;
  };
}
const gateText = 't-' + ref.clientId;
lifecycle('gateio', 'spot', 'BTC_USDT', {
  getSpotCurrencyPair: val({ id: 'BTC_USDT', quote: 'USDT', precision: 1, amount_precision: 5 }),
  getSpotTicker: val([{ currency_pair: 'BTC_USDT', last: 100, highest_bid: 99, lowest_ask: 101 }]),
  getSpotCandles: val([['1', '200', '100', '101', '80', '90', '2', true]]),
  submitSpotPriceTriggerOrder: request(
    (p) => assert.deepEqual([p.trigger.rule, p.put.side, p.put.text], ['<=', 'sell', gateText]),
    { id: 123 },
  ),
  getPriceTriggeredOrder: val({ id: 123, put: { text: gateText }, market: 'BTC_USDT', status: 'open' }),
  cancelSpotTriggeredOrder: request((p) => assert.equal(p.order_id, '123'), { id: 123, status: 'cancelled' }),
});
lifecycle(
  'gateio',
  'perp',
  'BTC_USDT',
  {
    getFuturesContract: val({
      name: 'BTC_USDT',
      type: 'direct',
      order_price_round: '0.1',
      enable_decimal: true,
      order_size_min: '0.01',
      quanto_multiplier: '0.001',
    }),
    getFuturesTickers: val([{ contract: 'BTC_USDT', mark_price: 100, highest_bid: 99, lowest_ask: 101 }]),
    getFuturesCandles: val([short]),
    submitFuturesPriceTriggeredOrder: request(
      (p) =>
        assert.deepEqual(
          [p.initial.amount, p.initial.reduce_only, p.trigger.rule, p.initial.text],
          ['-2', true, 2, gateText],
        ),
      { id_string: '123' },
    ),
    getFuturesPriceTriggeredOrder: val({
      id_string: '123',
      initial: { text: gateText, contract: 'BTC_USDT' },
      status: 'open',
    }),
    cancelFuturesPriceTriggeredOrder: request((p) => assert.equal(p.order_id, '123'), {
      id_string: '123',
      finish_as: 'cancelled',
    }),
  },
  (s) => assert.equal(s.rules.stepSize, '0.01'),
);
const data = (x) => val({ code: '200000', data: x });
lifecycle(
  'kucoin',
  'spot',
  'BTC-USDT',
  {
    getSymbol: data({
      symbol: 'BTC-USDT',
      quoteCurrency: 'USDT',
      baseIncrement: 0.01,
      priceIncrement: 0.1,
      baseMinSize: '',
      minFunds: null,
    }),
    getTicker: data({ price: 100, bestBid: 99, bestAsk: 101 }),
    getKlines: data([[1, 90, 100, 101, 80, 2, 200]]),
    submitStopOrder: request((p) => assert.equal(p.clientOid, ref.clientId), { data: { orderId: '123' } }),
    getStopOrderByOrderId: data({ id: '123', clientOid: ref.clientId, symbol: 'BTC-USDT', status: 'NEW' }),
    cancelStopOrderById: request((p) => assert.equal(p.orderId, '123'), {
      data: { cancelledOrderIds: ['123'] },
    }),
  },
  (s) => assert.deepEqual([s.rules.minSize, s.rules.minNotional], [undefined, undefined]),
);
lifecycle('kucoin', 'perp', 'XBTUSDTM', {
  getSymbol: data({
    symbol: 'XBTUSDTM',
    settleCurrency: 'USDT',
    markPrice: 100,
    tickSize: 0.1,
    lotSize: 1,
    multiplier: 0.001,
  }),
  getTicker: data({ price: 98, bestBidPrice: 99, bestAskPrice: 101 }),
  getKlines: data([[1000, 90, 101, 80, 100, 2, 200]]),
  submitOrder: request(
    (p) =>
      assert.deepEqual(
        [p.reduceOnly, p.stop, p.stopPriceType, p.clientOid],
        [true, 'down', 'MP', ref.clientId],
      ),
    { data: { orderId: '123' } },
  ),
  getOrderByOrderId: data({ id: '123', clientOid: ref.clientId, symbol: 'XBTUSDTM', isActive: true }),
  cancelOrderById: request((p) => assert.equal(p.orderId, '123'), { data: { cancelledOrderIds: ['123'] } }),
});
const cbLabel = 'cbnode' + ref.clientId;
let cbCancelled = false;
lifecycle('coinbase', 'spot', 'BTC-USD', {
  getPublicProduct: val({
    product_id: 'BTC-USD',
    product_type: 'SPOT',
    quote_currency_id: 'USD',
    price: '100',
    base_increment: '0.01',
    price_increment: '0.1',
  }),
  getPublicProductBook: val({ pricebook: { bids: [{ price: 99 }], asks: [{ price: 101 }] } }),
  getPublicProductCandles: val({ candles: [{ ...row, start: '1' }] }),
  submitOrder: request(
    (p) =>
      assert.deepEqual(
        [p.client_order_id, p.order_configuration.stop_limit_stop_limit_gtc.stop_direction],
        [cbLabel, 'STOP_DIRECTION_STOP_DOWN'],
      ),
    { success: true, success_response: { order_id: '123' } },
  ),
  getOrder: async () => ({
    order: {
      order_id: '123',
      client_order_id: cbLabel,
      product_id: 'BTC-USD',
      filled_size: '0',
      status: cbCancelled ? 'CANCELLED' : 'OPEN',
    },
  }),
  cancelOrders: async (p) => {
    assert.deepEqual(p.order_ids, ['123']);
    cbCancelled = true;
    return { results: [{ success: true, order_id: '123' }] };
  },
});
const cbOrder = {
  order_id: '123',
  order_state: 'untriggered',
  label: cbLabel,
  instrument_name: 'BTC_USDC-PERPETUAL',
};
lifecycle('coinbase', 'perp', cbOrder.instrument_name, {
  getInstrument: val({
    instrument_name: cbOrder.instrument_name,
    settlement_currency: 'USDC',
    instrument_type: 'linear',
    settlement_period: 'perpetual',
    contract_size: 0.001,
    min_trade_amount: 0.001,
    tick_size: 0.1,
  }),
  getTicker: val({ mark_price: 100, best_bid_price: 99, best_ask_price: 101 }),
  get: async (path, p) => {
    assert.equal(path, '/api/v2/public/get_tradingview_chart_data');
    assert.equal(p.resolution, '15');
    return { ticks: [1000], open: [90], high: [101], low: [80], close: [100], volume: [2] };
  },
  submitSell: request((p) => assert.deepEqual([p.reduce_only, p.label, p.contracts], [true, cbLabel, 2]), {
    order: cbOrder,
  }),
  getOrderState: val(cbOrder),
  cancelOrder: request((p) => assert.equal(p.order_id, '123'), { ...cbOrder, order_state: 'cancelled' }),
});
lifecycle('kraken', 'spot', 'XBTUSD', {
  getAssetPairs: val({ result: { XXBTZUSD: { quote: 'ZUSD', tick_size: '0.1', lot_decimals: 8 } } }),
  getTicker: val({ result: { XXBTZUSD: { c: ['100'], a: ['101'], b: ['99'] } } }),
  getCandles: val({ result: { last: 1, XXBTZUSD: [[1, 90, 101, 80, 100, 95, 2, 4]] } }),
  submitOrder: request((p) => assert.deepEqual([p.ordertype, p.cl_ord_id], ['stop-loss', ref.clientId]), {
    result: { txid: ['123'] },
  }),
  getOrders: val({ result: { 123: { cl_ord_id: ref.clientId, status: 'open', vol_exec: '0' } } }),
  cancelOrder: request((p) => assert.equal(p.txid, '123'), { result: { count: 1 } }),
});
lifecycle('kraken', 'perp', 'PF_XBTUSD', {
  getInstruments: val({
    instruments: [
      { symbol: 'PF_XBTUSD', quote: 'USD', tickSize: 0.1, contractValueTradePrecision: 4, contractSize: 1 },
    ],
  }),
  getTicker: val({ ticker: { tag: 'perpetual', markPrice: 100 } }),
  getOrderbook: val({
    orderBook: {
      bids: [
        [90, 1],
        [99, 1],
      ],
      asks: [
        [103, 1],
        [101, 1],
      ],
    },
  }),
  getCandles: val({ candles: [row] }),
  submitOrder: request(
    (p) => assert.deepEqual([p.orderType, p.cliOrdId, p.reduceOnly], ['stp', ref.clientId, true]),
    { sendStatus: { status: 'placed', order_id: '123' } },
  ),
  getOrderStatus: val({
    orders: [
      { order: { orderId: '123', cliOrdId: ref.clientId, symbol: 'PF_XBTUSD' }, status: 'TRIGGER_PLACED' },
    ],
  }),
  cancelOrder: request((p) => assert.equal(p.order_id, '123'), {
    cancelStatus: { status: 'cancelled', order_id: '123' },
  }),
});
for (const market of ['spot', 'perp']) {
  let cloid;
  lifecycle(
    'hyperliquid',
    market,
    market === 'spot' ? 'PURR/USDC' : 'BTC',
    {
      getPerpAssetContexts: val([{ universe: [{ name: 'BTC', szDecimals: 3 }] }, [{ markPx: '100' }]]),
      getSpotAssetContexts: val([
        {
          tokens: [
            { index: 5, name: 'PURR', szDecimals: 2 },
            { index: 0, name: 'USDC' },
          ],
          universe: [{ name: '@2', index: 2, tokens: [5, 0] }],
        },
        [{ coin: '@2', markPx: '100' }],
      ]),
      getOrderBook: val({ levels: [[{ px: '99' }], [{ px: '101' }]] }),
      getCandles: val([{ ...short, t: 1000 }]),
      submitOrder: request(
        ({ orders: [o] }) => {
          cloid = o.c;
          assert.match(cloid, /^0x[0-9a-f]{32}$/);
          assert.equal(o.r, market === 'perp');
          assert.equal(o.t.trigger.triggerPx, '95');
        },
        { status: 'ok', response: { data: { statuses: [{ resting: { oid: 123 } }] } } },
      ),
      getOrderStatus: async () => ({
        status: 'order',
        order: { status: 'open', order: { oid: 123, cloid, isTrigger: true } },
      }),
      cancelOrders: request((p) => assert.equal(p.cancels[0].o, 123), {
        status: 'ok',
        response: { data: { statuses: ['success'] } },
      }),
    },
    (s) => assert.equal(s.rules.significantDigits, 5),
  );
}
const htxTicker = val({ tick: { close: '100', bid: [99, 1], ask: [101, 1] } });
let htxCancelled = false;
lifecycle('htx', 'spot', 'btcusdt', {
  getMarketSymbolsSettings: data([{ symbol: 'btcusdt', qc: 'usdt', ap: 5, pp: 1 }]),
  getTicker: htxTicker,
  getKlines: data([htxRow]),
  submitOrder: request(
    (p) =>
      assert.deepEqual(
        [p.type, p.operator, p['client-order-id']],
        ['sell-stop-limit', 'lte', getOrderIdPrefix() + ref.clientId],
      ),
    { status: 'ok', data: '123' },
  ),
  getOrder: async () => ({
    data: {
      id: 123,
      symbol: 'btcusdt',
      'client-order-id': getOrderIdPrefix() + ref.clientId,
      state: htxCancelled ? 'canceled' : 'submitted',
    },
  }),
  cancelOrderById: async (p) => {
    assert.equal(p.orderId, '123');
    htxCancelled = true;
    return { status: 'ok', data: '123' };
  },
});
let algoCancelled = false;
lifecycle('htx', 'perp', 'BTC-USDT', {
  getLinearSwapContractInfo: data([{ contract_code: 'BTC-USDT', contract_size: 0.001, price_tick: 0.1 }]),
  getLinearSwapTicker: htxTicker,
  getLinearSwapKlines: data([htxRow]),
  submitMultiAssetAlgoOrder: request(
    (p) => assert.deepEqual([p.reduce_only, p.algo_client_order_id, p.type], [true, ref.clientId, 'sl']),
    { data: { algo_id: '123' } },
  ),
  getMultiAssetAlgoOrder: async () => ({
    data: {
      contract_code: 'BTC-USDT',
      algo_id: '123',
      algo_client_order_id: ref.clientId,
      state: algoCancelled ? 'canceled' : 'live',
    },
  }),
  cancelMultiAssetAlgoOrders: async (p) => {
    assert.equal(p[0].algo_id, '123');
    algoCancelled = true;
    return { data: [{ algo_id: '123' }] };
  },
});
test('private credential gate and SDK errors omit original sensitive data', async () => {
  const i = { exchange: 'kucoin', market: 'spot', symbol: 'BTC-USDT' };
  const a = createAdapters({
    env: {},
    clients: {
      kucoin: {
        spot: {
          getTicker: val({}),
          getSymbol: async () => {
            throw Error('sensitive marker');
          },
        },
      },
    },
  }).kucoin;
  assert.throws(() => a.authorize(i), /Missing KUCOIN_API_KEY/);
  await assert.rejects(a.snapshot(i), (e) => e.message === 'kucoin market snapshot failed');
});
