import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  GuardianJournal,
  watchTrailingStop,
  cancelRunOrders,
  fixtureAdapter,
  computeTrailingStop,
} from '../dist/index.js';

const c = {
  exchange: 'gateio',
  market: 'spot',
  symbol: 'BTC_USDT',
  side: 'long',
  entryPrice: '100',
  size: '1',
  trailPct: '2',
  cooldownMs: 0,
};
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'guardian-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = new GuardianJournal(join(dir, 'journal.jsonl'));
  const opts = { runId: 'demo', journal, maxCycles: 1, pollIntervalMs: 0 };
  const calls = [],
    prices = ['100', '110', '120'];
  const orders = new Map();
  const adapter = {
    async snapshot() {
      return {
        ...c,
        price: prices.shift() ?? '120',
        candles: [],
        rules: { stepSize: '0.1', tickSize: '0.1', multiplier: '1' },
      };
    },
    authorize() {
      calls.push('authorize');
    },
    async place(_, o) {
      const records = (await readFile(journal.path, 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      assert.equal(records.at(-1).type, 'place-intent');
      const id = 'id-' + o.clientId;
      orders.set(id, o.clientId);
      calls.push('place');
      return id;
    },
    async status(_, o) {
      assert.equal(orders.get(o.id), o.clientId);
      calls.push('status');
      return 'open';
    },
    async cancel(_, o) {
      assert.equal(orders.get(o.id), o.clientId);
      orders.delete(o.id);
      calls.push('cancel');
    },
  };
  return { journal, opts: { ...opts, adapter }, calls, orders, prices };
}
test('dry watch journals every move, replays a run and previews cancellation without private calls', async (t) => {
  const { opts, calls, journal } = await setup(t);
  const a = await watchTrailingStop(c, { ...opts, maxCycles: 2 });
  assert.equal(a.stop, '107.8');
  assert.equal(a.watermark, '110');
  assert.equal(a.updates, 2);
  assert.equal(calls.length, 0);
  assert.deepEqual((await cancelRunOrders('demo', opts)).order, a.active);
  assert.deepEqual((await journal.status('demo'))[0], a);
  const events = (await readFile(journal.path, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).type);
  assert.deepEqual(events, [
    'start',
    'observation',
    'place-intent',
    'ack',
    'observation',
    'cancel-intent',
    'cancel-receipt',
    'place-intent',
    'ack',
    'summary',
  ]);
  await assert.rejects(watchTrailingStop({ ...c, size: '2' }, opts), /configuration/);
  await assert.rejects(cancelRunOrders('demo', { ...opts, live: true, confirm: true }), /dry run/);
});
test('caps and cooldown preserve the prior stop, including across resume', async (t) => {
  const { opts, journal } = await setup(t);
  const cap = { ...c, maxUpdates: 1 };
  const a = await watchTrailingStop(cap, { ...opts, maxCycles: 3 });
  assert.equal(a.summary, 'max-updates');
  assert.equal(a.updates, 1);
  assert.deepEqual((await watchTrailingStop(cap, opts)).active, a.active);
  const b = await watchTrailingStop({ ...c, cooldownMs: 60000 }, { ...opts, runId: 'cool', maxCycles: 3 });
  assert.equal(b.updates, 1);
  const old = await readFile(journal.path, 'utf8');
  await writeFile(journal.path, old.replace(/"at":\d+/, '"at":1'));
  assert.equal((await watchTrailingStop(cap, opts)).summary, 'max-duration');
});
test('size, notional, allowlists and order caps block initial placement', async (t) => {
  const { opts, calls } = await setup(t);
  for (const settings of [
    { maxOpenOrders: 0 },
    { maxNotional: '1' },
    { allowExchanges: ['htx'] },
    { allowSymbols: [] },
    { size: '0.001' },
  ]) {
    const s = await watchTrailingStop(
      { ...c, ...settings },
      { ...opts, runId: randomUUID(), live: true, confirm: true },
    );
    assert.equal(s.summary, 'safety-blocked');
    assert.equal(s.updates, 0);
  }
  assert.ok(calls.every((k) => k === 'authorize'));
});
test('live confirmation and own-order cancellation span replacement and two runs', async (t) => {
  const { opts, calls, orders } = await setup(t);
  await assert.rejects(watchTrailingStop(c, { ...opts, live: true }), /confirmation/);
  const live = { ...opts, live: true, confirm: true };
  const a = await watchTrailingStop(c, { ...live, maxCycles: 2 });
  const b = await watchTrailingStop(c, { ...live, runId: 'other' });
  assert.equal(orders.size, 2);
  assert.equal((await cancelRunOrders('demo', opts)).action, 'preview');
  const r = await cancelRunOrders('demo', live);
  assert.deepEqual(r.order, a.active);
  assert.deepEqual([...orders.keys()], [b.active.id]);
  assert.equal((await cancelRunOrders('demo', live)).action, 'no-active-order');
  assert.equal((await watchTrailingStop(c, live)).ended, 'cancelled');
  assert.equal(calls.filter((s) => s === 'place').length, 3);
});
test('ambiguous placement blocks replay, puts no SDK error data in journal', async (t) => {
  const { opts, journal } = await setup(t);
  let attempts = 0;
  opts.adapter.place = async () => {
    attempts++;
    throw Error('sensitive marker');
  };
  const live = { ...opts, live: true, confirm: true };
  await assert.rejects(watchTrailingStop(c, live), (e) => !e.message.includes('sensitive marker'));
  assert.ok((await journal.status('demo'))[0].pending);
  assert.doesNotMatch(await readFile(journal.path, 'utf8'), /sensitive marker/);
  await assert.rejects(watchTrailingStop(c, live), /Unacknowledged/);
  await assert.rejects(cancelRunOrders('demo', live), /Unacknowledged/);
  assert.equal(attempts, 1);
});
test('uncertain cancel leaves the order recorded until a definitive receipt', async (t) => {
  const { opts, orders } = await setup(t);
  const live = { ...opts, live: true, confirm: true };
  const first = await watchTrailingStop(c, live);
  opts.adapter.cancel = async () => {
    throw Error('transport');
  };
  await assert.rejects(watchTrailingStop(c, live));
  const pending = (await opts.journal.status('demo'))[0];
  assert.deepEqual(pending.active, first.active);
  assert.equal(pending.cancelling, 'replace');
  assert.equal(orders.size, 1);
  opts.adapter.status = async () => 'cancelled';
  const after = await watchTrailingStop(c, live);
  assert.equal(after.updates, 2);
  assert.notEqual(after.active.id, first.active.id);
});
test('exclusive transactions recover dead locks, truncate torn tails and reject corruption', async (t) => {
  const { opts, journal } = await setup(t);
  await writeFile(
    journal.path + '.lock',
    JSON.stringify({ host: hostname(), pid: 2147483647, nonce: randomUUID() }),
  );
  await Promise.all([
    watchTrailingStop({ ...c, maxUpdates: 1 }, opts),
    watchTrailingStop({ ...c, maxUpdates: 1 }, opts),
  ]);
  assert.equal((await journal.status('demo'))[0].updates, 1);
  await appendFile(journal.path, '{"type":"interrupted');
  await watchTrailingStop({ ...c, maxUpdates: 1 }, opts);
  assert.doesNotMatch(await readFile(journal.path, 'utf8'), /interrupted/);
  let concurrent = 0;
  await Promise.all(
    Array.from({ length: 6 }, () =>
      journal.transaction('demo', async () => {
        assert.equal(++concurrent, 1);
        await delay(5);
        concurrent--;
      }),
    ),
  );
  await appendFile(journal.path, 'invalid json\n');
  await assert.rejects(journal.status(), /Invalid complete/);
});
test('bundled fixture covers all twelve markets and rejects live use', async () => {
  const data = JSON.parse(await readFile(new URL('../fixtures/market.json', import.meta.url)));
  const a = fixtureAdapter(data);
  assert.equal(data.markets.length, 12);
  for (const i of data.markets) {
    const s = await a.snapshot(i, { interval: '15m', count: 14 });
    assert.equal(s.candles.length, 14);
    assert.ok(
      computeTrailingStop({ ...c, ...i, trailPct: undefined, trailAtr: '2', entryPrice: s.price }, s).atr,
    );
  }
  assert.throws(() => a.authorize(c), /dry runs only/);
});
test('a triggered working order remains visible for explicit cancellation', async (t) => {
  const { opts, orders } = await setup(t);
  const live = { ...opts, live: true, confirm: true };
  const first = await watchTrailingStop(c, live);
  opts.adapter.status = async () => 'working';
  const after = await watchTrailingStop(c, live);
  assert.equal(after.summary, 'order-triggered');
  assert.deepEqual(after.active, first.active);
  await cancelRunOrders('demo', live);
  assert.equal(orders.size, 0);
});
test('failed cancellation stops a resumed run from rearming', async (t) => {
  const { opts, orders } = await setup(t);
  const live = { ...opts, live: true, confirm: true };
  await watchTrailingStop(c, live);
  const cancel = opts.adapter.cancel;
  opts.adapter.cancel = async () => {
    throw Error();
  };
  await assert.rejects(cancelRunOrders('demo', live));
  opts.adapter.cancel = cancel;
  const after = await watchTrailingStop(c, live);
  assert.equal(after.ended, 'cancelled');
  assert.equal(after.updates, 1);
  assert.equal(orders.size, 0);
});
test('a late quote cannot dispatch a live order beyond the deadline', async (t) => {
  const { opts, calls } = await setup(t);
  const snapshot = opts.adapter.snapshot;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  opts.adapter.snapshot = async () => {
    now += 2000;
    return snapshot();
  };
  const s = await watchTrailingStop({ ...c, maxDurationSec: 1 }, { ...opts, live: true, confirm: true });
  assert.equal(s.summary, 'max-duration');
  assert.deepEqual(calls, ['authorize']);
});
