import { readFile } from 'node:fs/promises';
import { createAdapters, fetchMarketSnapshot } from '../dist/index.js';
const { markets } = JSON.parse(await readFile(new URL('../fixtures/market.json', import.meta.url)));
const adapters = createAdapters({ env: {} });
for (const { exchange, market, symbol } of markets) {
  try {
    const s = await fetchMarketSnapshot(
      { exchange, market, symbol },
      { interval: '15m', count: 20 },
      adapters,
    );
    if (!s.candles.length) throw Error('Empty candle response');
    console.log(
      JSON.stringify({
        exchange,
        market,
        symbol,
        price: s.price,
        bid: s.bid,
        ask: s.ask,
        rules: s.rules,
        candles: s.candles.length,
      }),
    );
  } catch (e) {
    console.error(exchange, market, symbol, e.message);
    process.exitCode = 1;
  }
}
