import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { hostname } from 'node:os';
import { link, open, readFile, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { check, GuardianError } from './types.js';
import type { Config, OrderRef, OrderRequest, TrailState } from './types.js';

type Payload =
  | { type: 'start'; config: Config; live: boolean }
  | {
      type: 'observation';
      watermark: string;
      breakevenArmed: boolean;
      price: string;
      atr?: string;
      proposedStop?: string;
      violations: string[];
    }
  | { type: 'place-intent'; order: OrderRequest }
  | { type: 'ack'; order: OrderRef; stop: string }
  | { type: 'cancel-intent'; order: OrderRef; reason: 'replace' | 'cancel'; nextStop?: string }
  | { type: 'cancel-receipt'; order: OrderRef }
  | { type: 'halt-request' }
  | { type: 'aborted-intent' }
  | { type: 'terminal'; reason: string }
  | { type: 'summary'; reason: string };
type Entry = Payload & { runId: string; at: number };
export interface RunState extends TrailState {
  runId: string;
  config: Config;
  live: boolean;
  startedAt: number;
  updates: number;
  active?: OrderRef;
  pending?: OrderRequest;
  cancelling?: 'replace' | 'cancel';
  ended?: string;
  haltRequested?: boolean;
  lastUpdate?: number;
  summary?: string;
}
export function runId(id: string) {
  check(typeof id === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(id), 'Invalid run ID');
  return id;
}
function replay(runs: Map<string, RunState>, e: Entry) {
  runId(e.runId);
  let s = runs.get(e.runId);
  if (e.type === 'start') {
    check(!s && typeof e.live === 'boolean', 'Invalid journal start');
    runs.set(e.runId, {
      runId: e.runId,
      config: e.config,
      live: e.live,
      startedAt: e.at,
      updates: 0,
      breakevenArmed: false,
    });
    return;
  }
  check(s, 'Journal record missing start');
  const same = (o: OrderRef) => s.active?.id === o.id && s.active.clientId === o.clientId;
  switch (e.type) {
    case 'observation':
      s.watermark = e.watermark;
      s.breakevenArmed = e.breakevenArmed;
      break;
    case 'place-intent':
      check(
        !s.ended && !s.pending && !s.active && e.order.clientId.startsWith(s.config.clientIdPrefix!),
        'Conflicting order intent',
      );
      s.pending = e.order;
      s.updates++;
      break;
    case 'ack':
      check(
        s.pending && s.pending.clientId === e.order.clientId && e.stop === s.pending.stop,
        'Unmatched order acknowledgement',
      );
      s.active = e.order;
      s.stop = e.stop;
      s.lastUpdate = e.at;
      delete s.pending;
      break;
    case 'cancel-intent':
      check(same(e.order) && !s.cancelling, 'Unmatched cancel intent');
      s.cancelling = e.reason;
      break;
    case 'cancel-receipt':
      check(s.cancelling && same(e.order), 'Unmatched cancellation');
      if (s.cancelling === 'cancel') s.ended = 'cancelled';
      delete s.active;
      delete s.cancelling;
      break;
    case 'halt-request':
      s.haltRequested = true;
      break;
    case 'aborted-intent':
      check(s.pending, 'Missing placement intent');
      delete s.pending;
      s.updates--;
      break;
    case 'terminal':
      s.ended = e.reason;
      delete s.active;
      delete s.cancelling;
      break;
    case 'summary':
      s.summary = e.reason;
      break;
    default:
      throw new GuardianError('Unknown journal record');
  }
}
function errno(e: unknown, code: string) {
  return (e as NodeJS.ErrnoException)?.code === code;
}
async function contents(path: string) {
  try {
    return await readFile(path);
  } catch (e) {
    if (errno(e, 'ENOENT')) return Buffer.alloc(0);
    throw e;
  }
}
function parse(bytes: Buffer) {
  const end = bytes.lastIndexOf(10) + 1;
  const runs = new Map<string, RunState>();
  for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
    if (!line) continue;
    try {
      replay(runs, JSON.parse(line));
    } catch {
      throw new GuardianError('Invalid complete journal record');
    }
  }
  return { runs, end };
}
type Owner = { pid: number; host: string; nonce: string };
async function readOwner(path: string): Promise<Owner | undefined> {
  const bytes = await contents(path);
  if (!bytes.length) return undefined;
  const o = JSON.parse(bytes.toString());
  check(Number.isSafeInteger(o.pid) && o.pid > 0 && /^[a-f0-9-]{36}$/.test(o.nonce), 'Invalid lock owner');
  return o;
}
function dead(o: Owner) {
  if (o.host !== hostname()) return false;
  try {
    process.kill(o.pid, 0);
    return false;
  } catch (e) {
    return errno(e, 'ESRCH');
  }
}
async function recover(path: string, owner: Owner) {
  // Serialize reapers for this particular dead owner. Another writer can
  // acquire the main lock immediately after unlink without being reaped.
  const claim = path + '.reap-' + owner.nonce;
  let handle;
  try {
    handle = await open(claim, 'wx', 0o600);
  } catch (e) {
    if (errno(e, 'EEXIST')) return;
    throw e;
  }
  try {
    if ((await readOwner(path))?.nonce === owner.nonce) await unlink(path);
  } finally {
    await handle.close();
    await unlink(claim);
  }
}
async function acquire(path: string) {
  const owner = { pid: process.pid, host: hostname(), nonce: randomUUID() };
  const staged = path + '.' + owner.nonce;
  const seed = await open(staged, 'wx', 0o600);
  try {
    await seed.writeFile(JSON.stringify(owner));
  } finally {
    await seed.close();
  }
  try {
    const until = Date.now() + 5000;
    for (;;) {
      // Publish a fully initialized exclusive lock, even if killed mid-write.
      try {
        await link(staged, path);
        return;
      } catch (e) {
        if (!errno(e, 'EEXIST')) throw e;
      }
      const prior = await readOwner(path);
      if (prior && dead(prior)) await recover(path, prior);
      else await delay(20);
      check(Date.now() < until, 'Journal is locked');
    }
  } finally {
    await unlink(staged);
  }
}
export class GuardianJournal {
  readonly path: string;
  constructor(path = './trailing-stop-journal.jsonl') {
    this.path = resolve(path);
  }
  async status(id?: string) {
    const { runs } = parse(await contents(this.path));
    return id === undefined ? [...runs.values()] : [runs.get(runId(id))].filter((s): s is RunState => !!s);
  }
  /** One local filesystem transaction. Keep ownership through each exchange acknowledgement. */
  async transaction<T>(
    id: string,
    fn: (get: () => RunState | undefined, append: (event: Payload) => Promise<void>) => Promise<T>,
  ) {
    runId(id);
    const lock = this.path + '.lock';
    await acquire(lock);
    try {
      const file = await open(this.path, 'a+', 0o600);
      try {
        const dir = await open(dirname(this.path), 'r');
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
        const bytes = await file.readFile(),
          { end, runs } = parse(bytes);
        if (end !== bytes.length) {
          await file.truncate(end);
          await file.sync();
        }
        const append = async (event: Payload) => {
          const e = { ...event, at: Date.now(), runId: id };
          replay(runs, e);
          await file.writeFile(JSON.stringify(e) + '\n');
          await file.sync();
        };
        return await fn(() => runs.get(id), append);
      } finally {
        await file.close();
      }
    } finally {
      await unlink(lock);
    }
  }
}
