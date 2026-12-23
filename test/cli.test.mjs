import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const file = (p) => fileURLToPath(new URL(p, import.meta.url));
const run = (...args) =>
  promisify(execFile)(process.execPath, ['--import', file('./offline.mjs'), file('../dist/cli.js'), ...args]);
const position = [
  '--exchange',
  'gateio',
  '--market',
  'spot',
  '--symbol',
  'BTC_USDT',
  '--entry-price',
  '65000',
  '--size',
  '0.01',
  '--side',
  'long',
  '--trail-pct',
  '2',
  '--fixture',
  file('../fixtures/market.json'),
];
test('CLI fixture plans, concurrent resume, cancel preview and status', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'guardian-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = ['--journal', join(dir, 'journal.jsonl'), '--run-id', 'cli-run', '--format', 'json'];
  assert.match((await run('--help')).stdout, /max-duration-sec/);
  assert.equal(JSON.parse((await run('plan', ...position, '--format', 'json')).stdout).stop, '63700');
  const cmd = ['watch', ...position, ...journal, '--max-cycles', '1'];
  await Promise.all([run(...cmd), run(...cmd)]);
  const {
    runs: [s],
  } = JSON.parse((await run('status', ...journal)).stdout);
  assert.equal(s.updates, 1);
  assert.equal(s.mode, 'dry-run');
  const r = JSON.parse((await run('cancel', ...journal)).stdout);
  assert.equal(r.action, 'preview');
  assert.equal(r.order.id, s.activeOrderId);
  await assert.rejects(run(...cmd, '--live'), (e) => e.stderr.includes('requires confirmation'));
  await assert.rejects(run(...cmd, '--live', '--confirm'), (e) =>
    e.stderr.includes('Fixture permits dry runs only'),
  );
  await assert.rejects(run('plan', ...position, '--live'), (e) =>
    e.stderr.includes('Invalid command option'),
  );
});
