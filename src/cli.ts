#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createAdapters, fixtureAdapter } from './adapters.js';
import { GuardianJournal } from './journal.js';
import { watchTrailingStop, cancelRunOrders } from './guardian.js';
import { normalize } from './math.js';
import { planStop } from './plan.js';
import { check, GuardianError } from './types.js';
import type { Config } from './types.js';

const help = `trailing-stop-guardian 0.1.0

  plan    --exchange NAME --market spot|perp --symbol SYMBOL --side long|short
          --size QTY --entry-price PRICE (--trail-pct PCT | --trail-atr MULT)
  watch   Same position and trail options as plan. Dry-run by default.
  cancel  --run-id ID     Preview or cancel the run's active order.
  status  [--run-id ID]   Read journaled state.

Markets    gateio, kucoin, coinbase, hyperliquid, kraken, htx
Planning   --activation-pct --breakeven-trigger-pct --breakeven-offset-bps
           --initial-stop --atr-period --candle-interval --min-step-bps
           --min-step-ticks --stop-limit-offset-bps
Limits     --max-notional --max-open-orders --max-updates --max-duration-sec
           --allow-exchanges --allow-symbols (comma-separated)
Execution  --max-cycles --poll-interval-ms --cooldown-ms --client-id-prefix
           --run-id ID --live --confirm
I/O        --fixture FILE --journal FILE --format table|json --help`;
const position = [
  'exchange',
  'market',
  'symbol',
  'side',
  'size',
  'entry-price',
  'trail-pct',
  'trail-atr',
  'atr-period',
  'candle-interval',
  'activation-pct',
  'breakeven-trigger-pct',
  'breakeven-offset-bps',
  'initial-stop',
  'min-step-bps',
  'min-step-ticks',
  'stop-limit-offset-bps',
  'max-notional',
  'max-open-orders',
  'max-updates',
  'max-duration-sec',
  'allow-exchanges',
  'allow-symbols',
  'client-id-prefix',
  'cooldown-ms',
];
const numeric = [
  'atr-period',
  'min-step-ticks',
  'max-open-orders',
  'max-updates',
  'max-duration-sec',
  'cooldown-ms',
];
function print(value: Record<string, unknown>, format: string) {
  if (format === 'json') {
    console.log(JSON.stringify(value));
    return;
  }
  console.log(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => k.padEnd(19) + ' ' + (typeof v === 'object' ? JSON.stringify(v) : v))
      .join('\n'),
  );
}
async function main(args: string[]) {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  const [cmd, ...rest] = args;
  check(['plan', 'watch', 'status', 'cancel'].includes(cmd), 'Unknown command; use --help');
  const keys = ['format', 'fixture'];
  if (cmd === 'plan' || cmd === 'watch') keys.push(...position);
  if (cmd !== 'plan') keys.push('run-id', 'journal');
  if (cmd === 'watch') keys.push('max-cycles', 'poll-interval-ms');
  if (cmd === 'cancel' || cmd === 'watch') keys.push('live', 'confirm');
  let v;
  try {
    v = parseArgs({
      args: rest,
      options: Object.fromEntries(
        keys.map((k) => [k, { type: k === 'live' || k === 'confirm' ? 'boolean' : 'string' }]),
      ),
    }).values;
  } catch {
    throw new GuardianError('Invalid command option; use --help');
  }
  const str = (k: string) => v[k] as string | undefined;
  const format = str('format') ?? 'table';
  check(format === 'table' || format === 'json', 'Invalid format');
  const journal = new GuardianJournal(str('journal')),
    runId = str('run-id');
  const fixture = str('fixture');
  const adapter = fixture ? fixtureAdapter(fixture) : undefined;
  const exec = { adapter, journal, live: v.live === true, confirm: v.confirm === true };
  if (cmd === 'status') {
    const runs = (await journal.status(runId)).map((s) => ({
      runId: s.runId,
      mode: s.live ? 'live' : 'dry-run',
      exchange: s.config.exchange,
      market: s.config.market,
      symbol: s.config.symbol,
      watermark: s.watermark,
      stop: s.stop,
      breakevenArmed: s.breakevenArmed,
      updates: s.updates,
      activeOrderId: s.active?.id ?? null,
      pendingClientId: s.pending?.clientId,
      cancelling: s.cancelling,
      summary: s.summary,
      ended: s.ended,
    }));
    if (format === 'json' || !runs.length) print({ runs }, format);
    else for (const s of runs) print(s, format);
    return;
  }
  if (cmd === 'cancel') {
    check(runId, 'cancel requires --run-id');
    print(await cancelRunOrders(runId, exec), format);
    return;
  }
  const fields: Record<string, unknown> = {};
  for (const key of position) {
    const val = str(key);
    if (val === undefined) continue;
    fields[key.replace(/-([a-z])/g, (_, s: string) => s.toUpperCase())] = numeric.includes(key)
      ? Number(val)
      : key.startsWith('allow-')
        ? val.split(',').map((s) => s.trim())
        : val;
  }
  const c = normalize(fields as unknown as Config);
  if (cmd === 'plan') {
    print(await planStop(c, adapter ?? createAdapters()[c.exchange]), format);
    return;
  }
  const s = await watchTrailingStop(c, {
    ...exec,
    runId,
    maxCycles: str('max-cycles') === undefined ? undefined : Number(str('max-cycles')),
    pollIntervalMs: str('poll-interval-ms') === undefined ? undefined : Number(str('poll-interval-ms')),
    onCycle: ({ runId, cycle, action, plan }) =>
      print({ runId, cycle, mode: exec.live ? 'live' : 'dry-run', action, ...plan }, format),
  });
  print(
    { runId: s.runId, summary: s.summary, updates: s.updates, activeOrderId: s.active?.id ?? null },
    format,
  );
}
main(process.argv.slice(2)).catch((e) => {
  console.error(
    e instanceof GuardianError
      ? e.message
      : 'Guardian command failed; check the fixture, journal and SDK configuration',
  );
  process.exitCode = 1;
});
