# trailing-stop-guardian

## Install

Use Node.js 20 or newer.

### From npm

```sh
npm install trailing-stop-guardian
npx trailing-stop-guardian --help
```

Or run directly without installing:

```sh
npx trailing-stop-guardian --help
```

### From GitHub

To run the CLI from a checkout:

```sh
git clone https://github.com/LostInSpacexoxo/trailing-stop-guardian.git
cd trailing-stop-guardian
npm install
node dist/cli.js --help
```

To install the library and CLI from GitHub in another project:

```sh
npm install git+https://github.com/LostInSpacexoxo/trailing-stop-guardian.git
npx trailing-stop-guardian --help
```

Version 0.1.0 guards an existing position with a trailing stop, an optional breakeven level, and a durable order journal. Dry-run is the default. It uses the Siebly SDKs because their request signing, typed models, and consistent exchange wrappers make exchange APIs easy to use. The six SDKs and `decimal.js` are pinned npm dependencies. MIT license. No telemetry.

## Try a two-cycle dry run

This Bash example uses a fresh journal and the bundled fixture. The second price reaches the 1% breakeven trigger and moves the protective sell stop from 63700 to the entry price of 65000.

```bash
JOURNAL="$(mktemp -d)/demo.jsonl"
POSITION=(--exchange gateio --market spot --symbol BTC_USDT --side long
          --size 0.01 --entry-price 65000 --trail-pct 2
          --breakeven-trigger-pct 1 --fixture fixtures/market.json)

node dist/cli.js plan "${POSITION[@]}" --format json
node dist/cli.js watch "${POSITION[@]}" --run-id demo --journal "$JOURNAL" \
  --max-cycles 2 --poll-interval-ms 0 --cooldown-ms 0 --format json
node dist/cli.js cancel --run-id demo --journal "$JOURNAL" --format json
node dist/cli.js status --run-id demo --journal "$JOURNAL" --format json
```

Captured output follows in command order. Each watch cycle emits one JSON line, followed by its summary. Order IDs are generated per placement.

**plan**

```jsonl
{"price":"65000","size":"0.01","notional":"650","watermark":"65000","trailDistance":"1300","trailingActive":true,"breakevenTrigger":"65650","breakevenLevel":"65000","breakevenArmed":false,"stop":"63700","limit":"63540.75","violations":[],"caps":{"maxNotional":"1000","maxOpenOrders":1,"maxUpdates":25,"maxDurationSec":300}}
```

**watch**

```jsonl
{"runId":"demo","cycle":1,"mode":"dry-run","action":"place","price":"65000","size":"0.01","notional":"650","watermark":"65000","trailDistance":"1300","trailingActive":true,"breakevenTrigger":"65650","breakevenLevel":"65000","breakevenArmed":false,"stop":"63700","limit":"63540.75","violations":[],"caps":{"maxNotional":"1000","maxOpenOrders":1,"maxUpdates":25,"maxDurationSec":300}}
{"runId":"demo","cycle":2,"mode":"dry-run","action":"replace","price":"65650","size":"0.01","notional":"656.5","watermark":"65650","trailDistance":"1313","trailingActive":true,"breakevenTrigger":"65650","breakevenLevel":"65000","breakevenArmed":true,"stop":"65000","limit":"64837.5","violations":[],"caps":{"maxNotional":"1000","maxOpenOrders":1,"maxUpdates":25,"maxDurationSec":300}}
{"runId":"demo","summary":"max-cycles","updates":2,"activeOrderId":"dry-tsg-cu0LTjSEUa7DCB5L849laSn6"}
```

**cancel**

```jsonl
{"runId":"demo","action":"preview","order":{"id":"dry-tsg-cu0LTjSEUa7DCB5L849laSn6","clientId":"tsg-cu0LTjSEUa7DCB5L849laSn6"}}
```

**status**

```jsonl
{"runs":[{"runId":"demo","mode":"dry-run","exchange":"gateio","market":"spot","symbol":"BTC_USDT","watermark":"65650","stop":"65000","breakevenArmed":true,"updates":2,"activeOrderId":"dry-tsg-cu0LTjSEUa7DCB5L849laSn6","summary":"max-cycles"}]}
```

## Public markets and credentials

`plan` and dry-run `watch` use keyless public market data when you omit `--fixture`. The table gives native symbols from the fixture and the environment variables for live execution. Spot sizes use base-asset units. Perpetual sizes use venue order units. For example, 2 contracts with a BTC multiplier of 0.001 correspond to 0.002 BTC. The USD notional cap values USD, USDC and USDT at par.

| Exchange | Spot / linear perpetual example | Live environment variables | Pinned SDK |
| --- | --- | --- | --- |
| Gate.io | `BTC_USDT` / `BTC_USDT` (USDT) | `GATEIO_API_KEY`, `GATEIO_API_SECRET` | [gateio-api 1.8.0](https://www.npmjs.com/package/gateio-api/v/1.8.0) · [GitHub](https://github.com/sieblyio/gateio-api) |
| KuCoin | `BTC-USDT` / `XBTUSDTM` (USDT) | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` | [kucoin-api 2.8.0](https://www.npmjs.com/package/kucoin-api/v/2.8.0) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| Coinbase | `BTC-USD` / `BTC_USDC-PERPETUAL` (Advanced Trade Global, USDC) | Spot uses `COINBASE_API_KEY`, `COINBASE_API_SECRET`. Global uses `COINBASE_FUTURES_API_KEY`, `COINBASE_FUTURES_API_SECRET`. | [coinbase-api 1.5.0](https://www.npmjs.com/package/coinbase-api/v/1.5.0) · [GitHub](https://github.com/sieblyio/coinbase-api) |
| Hyperliquid | `PURR/USDC` / `BTC` (USDC) | `HYPERLIQUID_PRIVATE_KEY`, `HYPERLIQUID_ACCOUNT_ADDRESS` | [@siebly/hyperliquid-api 1.1.0](https://www.npmjs.com/package/@siebly/hyperliquid-api/v/1.1.0) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| Kraken | `XBTUSD` / `PF_XBTUSD` (USD) | Spot uses `KRAKEN_API_KEY`, `KRAKEN_API_SECRET`. Futures uses `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET`. | [@siebly/kraken-api 1.3.0](https://www.npmjs.com/package/@siebly/kraken-api/v/1.3.0) · [GitHub](https://github.com/sieblyio/kraken-api) |
| HTX | `btcusdt` / `BTC-USDT` (USDT) | `HTX_API_KEY`, `HTX_API_SECRET`. Spot also requires `HTX_ACCOUNT_ID`. | [@siebly/htx-api 1.2.0](https://www.npmjs.com/package/@siebly/htx-api/v/1.2.0) · [GitHub](https://github.com/sieblyio/htx-api) |

Example keyless ATR plan:

```sh
node dist/cli.js plan --exchange kraken --market perp --symbol PF_XBTUSD \
  --side long --size 0.001 --entry-price 65000 --trail-atr 2 \
  --atr-period 14 --candle-interval 15m --activation-pct 0.5 \
  --initial-stop 63500 --breakeven-trigger-pct 1 --breakeven-offset-bps 5
```

## Stop calculation

- The watermark starts at entry and tracks the highest observed price for a long or lowest for a short. The engine polls the mark where available, otherwise the last price, with a book-midpoint fallback. Historical candles supply ATR. Only observed prices advance the watermark.
- Choose one trail distance. `--trail-pct 2` means 2% of the watermark. `--trail-atr 2` means twice Wilder’s ATR. The ATR seed averages the first N true ranges in the fetched window, starting with high minus low. Subsequent ranges include gaps from the previous close. Each new range updates the average as `(previousATR × (N − 1) + range) / N`. The default is 14 completed 15-minute bars per seed. The live window requests up to three periods, capped at 200 bars. Supported intervals are `1m`, `5m`, `15m`, `30m`, `1h`, and `1d`. The fixture contains 15-minute candles.
- `--initial-stop` supplies immediate protection while trailing waits for `--activation-pct`. Without an initial stop or an armed breakeven level, the run waits until the trail activates. Breakeven arms independently and stays armed. Its level is entry plus the offset for longs and entry minus the offset for shorts. The default offset is zero.
- Long stops ratchet up and short stops ratchet down. The default improvement threshold is the larger of 10 bps and one tick. Supplying only `--min-step-ticks` selects tick-only hysteresis. Breakeven can improve a stop by less than the hysteresis threshold. The execution cooldown still applies.
- Size rounds down to the lot step. Sell triggers and limits round down to a valid tick, buy triggers and limits round up. The default stop-limit offset is 25 bps. A stop-limit order can remain unfilled after triggering. Hyperliquid tick precision depends on the individual trigger or limit price and the asset’s size decimals. [Hyperliquid tick and lot sizes](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)
- Minimum size, minimum notional, and the USD cap apply after rounding. `plan` reports a `violations` array. A blocked watch preserves the last acknowledged order.

## Execution and recovery

`watch` accepts the same position and trail arguments as `plan`. Supply the size that is still open. The guardian derives its position from those arguments. Spot shorts submit a buy stop and require sufficient quote balance. HTX perpetual live execution uses the V5 multi-asset cross, one-way order API.

| Control | Default | Scope |
| --- | --- | --- |
| `--live --confirm` | Dry-run | Both flags and venue credentials are required for live mutations. Fixtures permit dry runs only. |
| `--max-notional` | 1000 | Caps rounded exposure at the observed, trigger and limit prices. |
| `--max-open-orders` | 1 | Each run can own one active stop. Zero blocks placement. |
| `--max-updates` | 25 | Counts placement intents, including the initial stop. A replacement needs remaining capacity before cancellation. |
| `--max-duration-sec` | 300 | Deadline starts with the original journaled run. In-flight requests can take time to settle. |
| `--max-cycles` / `--poll-interval-ms` | Duration-bounded / 5000 ms | Limits observations per invocation and controls polling. |
| `--cooldown-ms` | 1000 | Minimum elapsed time after an acknowledgement before replacing the stop. |
| `--allow-exchanges` / `--allow-symbols` | All supported | Comma-separated, exact-match allowlists. |
| `--client-id-prefix` | `tsg-` | 1–8 letters, digits or hyphens. The journal stores this logical prefix and a unique suffix. Gate, Coinbase and HTX spot add venue or SDK tags. Hyperliquid encodes the logical ID as a 128-bit cloid. |

A bounded watch leaves its last stop in place. A live replacement records its intent, cancels the journaled order, records the receipt, then submits the new stop. The position can be unprotected between those calls. Perpetual orders use the venue’s reduce-only flag. Gate spot receives the prefixed ID in the trigger’s `put.text` field. The adapter requires the same value on lookup, including on venues that normalize order tags. The guardian checks exchange and client order identities before cancellation. A changed identity or unrecognized order state interrupts execution.

Use a journal on a local filesystem with hard-link support. Its default path is `./trailing-stop-journal.jsonl`. A single-host PID lock serializes each observation and order transaction across processes. Journal records are synced to disk before dispatch and after acknowledgement. A subsequent writer discards a torn final line. Complete malformed records interrupt replay.

Resume with the same `--run-id`, journal, mode and position configuration. The watermark, breakeven latch, last acknowledged stop, update count, cooldown and deadline survive a restart. With an unacknowledged place intent, `status` shows the pending client ID and the guardian pauses. Check the venue’s order history and remaining position before starting a new run. A pending cancellation retains the active ID for a status check and retry. A dry-run cancel previews ownership. For an existing live run, `cancel --run-id ID --live --confirm` requests cancellation of its journaled active order.

SDK HTTP tracing must be disabled for live execution. SDK errors are reduced to operation names before they reach CLI output. The journal contains trading configuration and order identities, so store it with the same care as trade history.

## Typed ESM API

```js
import {
  createAdapters, fetchMarketSnapshot, fixtureAdapter, planStop,
  watchTrailingStop, cancelRunOrders, GuardianJournal,
} from 'trailing-stop-guardian';

const position = {
  exchange: 'gateio', market: 'spot', symbol: 'BTC_USDT', side: 'long',
  size: '0.01', entryPrice: '65000', trailPct: '2',
};
const adapter = fixtureAdapter('fixtures/market.json');
const journal = new GuardianJournal('./demo.jsonl');
const plan = await planStop(position, adapter);
const run = await watchTrailingStop(position, { adapter, journal, maxCycles: 1 });
const preview = await cancelRunOrders(run.runId, { journal });
console.log(plan.stop, preview.order?.id);

// Public SDK snapshot with no credentials.
const adapters = createAdapters({ env: {} });
const snapshot = await fetchMarketSnapshot(position, { interval: '15m', count: 42 }, adapters);
console.log(snapshot.price, snapshot.rules);
```

`exchanges` lists the supported names. `computeAtr(candles, period)` returns a decimal string. `computeTrailingStop(config, snapshot, previousState?)` is the pure planner and returns a proposed next state. Use the acknowledged stop as `previousState.stop` in an execution loop. Candle timestamps are Unix milliseconds. Inject SDK-shaped clients through `createAdapters({ clients: { kucoin: { spot: client } }, env })`. Public clients initialize without credentials. The high-level watch and cancel functions enforce run ownership, budgets and confirmation.

## Verification

```sh
npm run typecheck
npm run build
npm test
npm run verify:package
```

The offline suite blocks TCP, exercises twelve SDK-shaped market and order lifecycles, and runs CLI subprocesses. Package verification installs both a tarball and the current Git commit in temporary consumer directories. To opt in to a real public market-data check across twelve markets with candle and rule checks, run `npm run test:live`. The smoke script supplies an empty credential environment and only calls snapshot methods.
