import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createAdapters } from './adapters.js';
import { D, normalize } from './math.js';
import { planStop } from './plan.js';
import { GuardianJournal, runId, type RunState } from './journal.js';
import { check, GuardianError, integer } from './types.js';
import type { Adapter, Config, OrderRequest } from './types.js';

type Plan = Awaited<ReturnType<typeof planStop>>;
interface Execution {
  journal?: GuardianJournal;
  adapter?: Adapter;
  live?: boolean;
  confirm?: boolean;
}
export interface WatchOptions extends Execution {
  runId?: string;
  maxCycles?: number;
  pollIntervalMs?: number;
  onCycle?: (cycle: { runId: string; cycle: number; action: string; plan: Plan }) => void;
}
function liveMode(o: Execution) {
  check(o.live === undefined || typeof o.live === 'boolean', 'Invalid live option');
  check(!o.live || o.confirm === true, 'Live mode requires confirmation');
  return o.live === true;
}
function clientId(c: Config) {
  const prefix = c.clientIdPrefix!;
  const length = c.exchange === 'kraken' && c.market === 'spot' ? 18 : 28;
  return (
    prefix +
    randomBytes(20)
      .toString('base64url')
      .replace(/_/g, '-')
      .slice(0, length - prefix.length)
  );
}
async function status(s: RunState, a: Adapter) {
  check(
    s.active && s.active.clientId.startsWith(s.config.clientIdPrefix!),
    'Missing journaled order identity',
  );
  return s.live ? a.status(s.config, s.active) : 'open';
}
type Append = Parameters<Parameters<GuardianJournal['transaction']>[1]>[1];
async function cancelActive(s: RunState, a: Adapter, append: Append, deadline?: number) {
  const ref = s.active!;
  if (s.live)
    await a.cancel(s.config, ref, { deadline, allowWorking: s.haltRequested || s.cancelling === 'cancel' });
  await append({ type: 'cancel-receipt', order: ref });
}
async function inspectActive(s: RunState, a: Adapter, append: Append) {
  if (!s.active) return;
  const state = await status(s, a);
  if (state === 'open' || state === 'working') return state;
  check(state === 'cancelled' || state === 'terminal', 'Unexpected order state');
  if (state === 'cancelled' && s.cancelling) await append({ type: 'cancel-receipt', order: s.active });
  else await append({ type: 'terminal', reason: 'order-' + state });
}
async function safeExecution<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GuardianError) throw e;
    throw new GuardianError('Guardian operation failed; inspect run status before retrying');
  }
}

export async function watchTrailingStop(config: Config, options: WatchOptions = {}) {
  const live = liveMode(options),
    c = normalize(config),
    id = runId(options.runId ?? randomUUID());
  const journal = options.journal ?? new GuardianJournal(),
    adapter = options.adapter ?? createAdapters()[c.exchange];
  const cycles = integer(options.maxCycles ?? Number.MAX_SAFE_INTEGER, 1),
    poll = integer(options.pollIntervalMs ?? 5000, 0, 2147483647);
  let reason = 'max-cycles';
  return safeExecution(async () => {
    if (live) adapter.authorize(c);
    // Compare normalized JSON so optional undefined settings round trip through JSONL.
    const stored: Config = JSON.parse(JSON.stringify(c));
    await journal.transaction(id, async (get, append) => {
      const s = get();
      if (s)
        check(
          s.live === live && isDeepStrictEqual(s.config, stored),
          'Run configuration or execution mode differs',
        );
      else await append({ type: 'start', config: stored, live });
    });
    try {
      for (let cycle = 1; cycle <= cycles; cycle++) {
        const result = await journal.transaction(id, async (get, append) => {
          const s = get()!,
            deadline = s.startedAt + c.maxDurationSec * 1000;
          const finish = (reason: string) => ({ done: true, reason, deadline });
          if (s.ended) return finish(s.ended);
          check(!s.pending, 'Unacknowledged placement; reconcile the journaled client ID at the venue');
          if (Date.now() >= deadline) return finish('max-duration');
          const exchangeState = await inspectActive(s, adapter, append);
          if (s.ended) return finish(s.ended);
          if (s.haltRequested || s.cancelling === 'cancel') {
            if (s.active) {
              if (!s.cancelling) await append({ type: 'cancel-intent', reason: 'cancel', order: s.active });
              if (Date.now() >= deadline) return finish('max-duration');
              await cancelActive(s, adapter, append, deadline);
            }
            if (!s.ended) await append({ type: 'terminal', reason: 'cancelled' });
            return finish('cancelled');
          }
          if (exchangeState === 'working') return finish('order-triggered');
          const plan = await planStop(c, adapter, s);
          await append({
            type: 'observation',
            price: plan.price,
            watermark: plan.watermark,
            breakevenArmed: plan.breakevenArmed,
            atr: plan.atr,
            proposedStop: plan.stop,
            violations: plan.violations,
          });
          let action = 'hold',
            done = false;
          if (
            !live &&
            s.active &&
            s.stop &&
            (c.side === 'long' ? new D(plan.price).lte(s.stop) : new D(plan.price).gte(s.stop))
          ) {
            await append({ type: 'terminal', reason: 'dry-stop-triggered' });
            action = 'dry-stop-triggered';
            done = true;
          } else if (plan.violations.length) {
            action = 'safety-blocked';
            done = true;
          } else if (Date.now() >= deadline) {
            action = 'max-duration';
            done = true;
          } else if (s.updates >= c.maxUpdates) {
            action = 'max-updates';
            done = true;
          } else if (s.active && Date.now() - (s.lastUpdate ?? 0) < c.cooldownMs) action = 'cooldown';
          else if (plan.stop && plan.limit && (!s.active || s.stop !== plan.stop || s.cancelling)) {
            const order: OrderRequest = {
              side: c.side === 'long' ? 'sell' : 'buy',
              size: plan.size,
              stop: plan.stop,
              limit: plan.limit,
              clientId: clientId(c),
            };
            action = s.active ? 'replace' : 'place';
            if (s.active) {
              if (!s.cancelling)
                await append({
                  type: 'cancel-intent',
                  order: s.active,
                  reason: 'replace',
                  nextStop: order.stop,
                });
              if (Date.now() >= deadline) return finish('max-duration');
              await cancelActive(s, adapter, append, deadline);
            }
            if (Date.now() >= deadline) return finish('max-duration');
            await append({ type: 'place-intent', order });
            // Intent is durable before dispatch. A crash or uncertain reply
            // leaves it pending and prevents a second submission on resume.
            if (Date.now() >= deadline) {
              await append({ type: 'aborted-intent' });
              return finish('max-duration');
            }
            const exchangeId = live ? await adapter.place(c, order) : 'dry-' + order.clientId;
            await append({
              type: 'ack',
              order: { id: exchangeId, clientId: order.clientId },
              stop: order.stop,
            });
          }
          return { done, reason: action, deadline, plan };
        });
        if ('plan' in result && result.plan)
          options.onCycle?.({ runId: id, cycle, action: result.reason, plan: result.plan });
        if (result.done) {
          reason = result.reason;
          break;
        }
        if (cycle < cycles) await delay(Math.max(0, Math.min(poll, result.deadline - Date.now())));
      }
    } catch (e) {
      await journal.transaction(id, async (_, append) => append({ type: 'summary', reason: 'interrupted' }));
      throw e;
    }
    await journal.transaction(id, async (_, append) => append({ type: 'summary', reason }));
    return (await journal.status(id))[0];
  });
}
export async function cancelRunOrders(id: string, options: Execution = {}) {
  const live = liveMode(options),
    journal = options.journal ?? new GuardianJournal();
  return safeExecution(() =>
    journal.transaction(id, async (get, append) => {
      const s = get();
      check(s, 'Unknown run ID');
      check(!live || s.live, 'Cannot live-cancel a dry run');
      if (!live) return { runId: id, action: 'preview', order: s.active, pending: s.pending?.clientId };
      check(!s.pending, 'Unacknowledged placement; reconcile the journaled client ID at the venue');
      const a = options.adapter ?? createAdapters()[s.config.exchange];
      a.authorize(s.config);
      if (!s.ended && !s.haltRequested) await append({ type: 'halt-request' });
      await inspectActive(s, a, append);
      const order = s.active;
      if (order) {
        if (!s.cancelling) await append({ type: 'cancel-intent', order, reason: 'cancel' });
        await cancelActive(s, a, append);
      }
      if (!s.ended) await append({ type: 'terminal', reason: 'cancelled' });
      await append({ type: 'summary', reason: s.ended ?? 'cancelled' });
      return { runId: id, action: order ? 'cancelled' : 'no-active-order', order };
    }),
  );
}
