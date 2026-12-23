import { readFile } from 'node:fs/promises';
import { RestClient as Gate } from 'gateio-api';
import { SpotClient as KuSpot, FuturesClient as KuPerp } from 'kucoin-api';
import { CBAdvancedTradeClient as CbSpot, CBAdvancedTradeGlobalClient as CbPerp } from 'coinbase-api';
import { SpotClient as KrSpot, DerivativesClient as KrPerp } from '@siebly/kraken-api';
import { SpotClient as HtxSpot, FuturesClient as HtxPerp } from '@siebly/htx-api';
import { RestClient as Hyper, type CustomFetchRequestInit } from '@siebly/hyperliquid-api';
import { gateSpot, gatePerp } from './venues/gateio.js';
import { kucoinSpot, kucoinPerp } from './venues/kucoin.js';
import { coinbaseSpot, coinbasePerp } from './venues/coinbase.js';
import { krakenSpot, krakenPerp } from './venues/kraken.js';
import { hyperliquid } from './venues/hyperliquid.js';
import { htxSpot, htxPerp } from './venues/htx.js';
import { range, type Venue } from './venues/common.js';
import { check, exchanges, GuardianError, integer, minutes, validSymbol } from './types.js';
import type { Adapter, Adapters, CandleQuery, Exchange, Instrument, Market, Snapshot } from './types.js';

type Clients = {
  gateio: { spot: Gate; perp: Gate };
  kucoin: { spot: KuSpot; perp: KuPerp };
  coinbase: { spot: CbSpot; perp: CbPerp };
  kraken: { spot: KrSpot; perp: KrPerp };
  hyperliquid: { spot: Hyper; perp: Hyper };
  htx: { spot: HtxSpot; perp: HtxPerp };
};
export interface AdapterOptions {
  clients?: { [E in Exchange]?: { [M in Market]?: Partial<Clients[E][M]> } };
  env?: NodeJS.ProcessEnv;
}
const traceEnabled = () =>
  ['GATETRACE', 'KUCOINTRACE', 'CBTRACE', 'KRAKENTRACE', 'HTXTRACE'].some((name) => !!process.env[name]);
const traceAtImport = traceEnabled();

function credentials(exchange: Exchange, market: Market, env: NodeJS.ProcessEnv) {
  check(!traceAtImport && !traceEnabled(), 'Disable SDK HTTP tracing before live use');
  function get(name: string) {
    check(env[name]?.trim(), 'Missing ' + name);
    return env[name]!;
  }
  if (exchange === 'hyperliquid')
    return { privateKey: get('HYPERLIQUID_PRIVATE_KEY'), accountAddress: get('HYPERLIQUID_ACCOUNT_ADDRESS') };
  const prefix =
    exchange.toUpperCase() +
    (market === 'perp' && ['coinbase', 'kraken'].includes(exchange) ? '_FUTURES' : '');
  if (exchange === 'htx' && market === 'spot') get('HTX_ACCOUNT_ID');
  return {
    apiKey: get(prefix + '_API_KEY'),
    apiSecret: get(prefix + '_API_SECRET').replace(/\\n/g, '\n'),
    apiPassphrase: exchange === 'kucoin' ? get('KUCOIN_API_PASSPHRASE') : undefined,
  };
}
function venue(i: Instrument, priv: boolean, { clients, env = process.env }: AdapterOptions): Venue {
  const keys = priv ? credentials(i.exchange, i.market, env) : {};
  const spot = i.market === 'spot',
    net = { timeout: 10000 };
  switch (i.exchange) {
    case 'gateio': {
      const c =
        (clients?.gateio?.[i.market] as Gate) ??
        new Gate(
          {
            ...keys,
            customFetchFn: (url, init) =>
              fetch(url, { ...init, headers: { ...init.headers, 'X-Gate-Size-Decimal': '1' } }),
          },
          net,
        );
      return spot ? gateSpot(c) : gatePerp(c);
    }
    case 'kucoin':
      return spot
        ? kucoinSpot((clients?.kucoin?.spot as KuSpot) ?? new KuSpot(keys, net))
        : kucoinPerp((clients?.kucoin?.perp as KuPerp) ?? new KuPerp(keys, net));
    case 'coinbase':
      return spot
        ? coinbaseSpot((clients?.coinbase?.spot as CbSpot) ?? new CbSpot(keys, net))
        : coinbasePerp((clients?.coinbase?.perp as CbPerp) ?? new CbPerp(keys, net));
    case 'kraken':
      return spot
        ? krakenSpot((clients?.kraken?.spot as KrSpot) ?? new KrSpot(keys, net))
        : krakenPerp((clients?.kraken?.perp as KrPerp) ?? new KrPerp(keys, net));
    case 'htx':
      return spot
        ? htxSpot(
            (clients?.htx?.spot as HtxSpot) ?? new HtxSpot(keys, net),
            priv ? env.HTX_ACCOUNT_ID : undefined,
          )
        : htxPerp((clients?.htx?.perp as HtxPerp) ?? new HtxPerp(keys, net));
    case 'hyperliquid': {
      // The SDK can initiate referral/fee approval actions on first use. Limit the
      // exchange transport to the two actions explicitly used by this guardian.
      function transport(url: string, init: CustomFetchRequestInit) {
        const path = new URL(url).pathname;
        check(
          path === '/info' ||
            (priv &&
              path === '/exchange' &&
              ['order', 'cancel'].includes(JSON.parse(init.body ?? '{}').action?.type)),
          'Unexpected Hyperliquid action',
        );
        return fetch(url, init);
      }
      return hyperliquid(
        (clients?.hyperliquid?.[i.market] as Hyper) ?? new Hyper({ ...keys, customFetchFn: transport }, net),
        spot,
      );
    }
  }
}
function query(q?: CandleQuery) {
  if (q) {
    integer(q.count, 1, 200);
    check(Object.hasOwn(minutes, q.interval), 'Unsupported candle interval');
  }
}
export function createAdapters(options: AdapterOptions = {}): Adapters {
  function make(exchange: Exchange): Adapter {
    const cache = new Map<string, Venue>();
    function get(i: Instrument, priv: boolean) {
      check(
        i.exchange === exchange && ['spot', 'perp'].includes(i.market) && validSymbol(i.symbol),
        'Invalid instrument',
      );
      const key = i.market + priv;
      if (!cache.has(key)) cache.set(key, venue(i, priv, options));
      return cache.get(key)!;
    }
    async function safe<T>(operation: string, fn: () => Promise<T>) {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof GuardianError) throw e;
        throw new GuardianError(exchange + ' ' + operation + ' failed');
      }
    }
    return {
      authorize(i) {
        get(i, true);
      },
      snapshot: (i, q) =>
        safe('market snapshot', async () => {
          query(q);
          const s = await get(i, false).snapshot(i.symbol, q);
          const bars = q
            ? s.candles
                .filter((r) => r.time <= range(q).end)
                .sort((a, b) => a.time - b.time)
                .slice(-q.count)
            : [];
          return { ...s, exchange, market: i.market, symbol: i.symbol, candles: bars };
        }),
      place: (i, o) => safe('stop placement', () => get(i, true).place(i.symbol, o)),
      status: (i, o) => safe('stop lookup', () => get(i, true).status(i.symbol, o)),
      cancel: (i, o, limits) =>
        safe('stop cancellation', async () => {
          const venue = get(i, true);
          const state = await venue.status(i.symbol, o);
          check(
            state === 'open' || (limits?.allowWorking && state === 'working'),
            'Order changed before cancellation',
          );
          check(
            limits?.deadline === undefined || Date.now() < limits.deadline,
            'Run deadline reached before cancellation',
          );
          await venue.cancel(i.symbol, o);
        }),
    };
  }
  return Object.fromEntries(exchanges.map((e) => [e, make(e)])) as Adapters;
}
export async function fetchMarketSnapshot(i: Instrument, candles?: CandleQuery, adapters = createAdapters()) {
  return adapters[i.exchange].snapshot(i, candles);
}
export interface Fixture {
  interval: CandleQuery['interval'];
  candles: Record<string, Snapshot['candles']>;
  markets: (Omit<Snapshot, 'candles'> & { series: string; prices: string[] })[];
}
export function fixtureAdapter(source: string | Fixture): Adapter {
  let loaded: Promise<Fixture> | undefined;
  const calls = new Map<string, number>();
  const denied = (): never => {
    throw new GuardianError('Fixture permits dry runs only');
  };
  return {
    async snapshot(i, q) {
      query(q);
      loaded ??=
        typeof source === 'string'
          ? readFile(source, 'utf8').then((s) => JSON.parse(s))
          : Promise.resolve(source);
      const data = await loaded!;
      const row = data.markets.find(
        (r) => r.exchange === i.exchange && r.market === i.market && r.symbol === i.symbol,
      );
      check(row, 'Instrument missing from fixture');
      check(!q || q.interval === data.interval, 'Fixture candle interval mismatch');
      const key = [i.exchange, i.market, i.symbol].join(':');
      const n = calls.get(key) ?? 0;
      calls.set(key, n + 1);
      const { exchange, market, symbol, rules } = row;
      const price = row.prices[Math.min(n, row.prices.length - 1)] ?? row.price;
      return {
        exchange,
        market,
        symbol,
        rules,
        price,
        bid: n ? undefined : row.bid,
        ask: n ? undefined : row.ask,
        candles: q ? data.candles[row.series].slice(-q.count) : [],
      };
    },
    authorize: denied,
    place: denied,
    status: denied,
    cancel: denied,
  };
}
