import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAtr, computeTrailingStop } from '../dist/index.js';
const config = { exchange: 'gateio', market: 'perp', symbol: 'ETH_USDT', side: 'long', entryPrice: '100', size: '2.98', trailPct: '2' };
const snap = price => ({ ...config, price, rules: { tickSize: '0.1', stepSize: '0.1', multiplier: '0.5', minSize: null, minNotional: '' }, candles: [] });
test('activation, breakeven and hysteresis persist across a reversal', () => {
  const c = { ...config, activationPct: '5', breakevenTriggerPct: '2', breakevenOffsetBps: '10', initialStop: '95', minStepBps: '100' };
  let s = computeTrailingStop(c, snap('101'));
  assert.equal(s.stop, '95');
  assert.equal(s.size, '2.9');
  s = computeTrailingStop(c, snap('102'), s);
  assert.equal(s.stop, '100.1');
  s = computeTrailingStop(c, snap('110'), s);
  assert.equal(s.stop, '107.8');
  s = computeTrailingStop(c, snap('110.2'), s);
  assert.equal(s.stop, '107.8');
  s = computeTrailingStop(c, snap('109'), s);
  assert.equal(s.watermark, '110.2');
  assert.equal(s.breakevenArmed, true);
});
test('Wilder seed, gap and smoothing use chronological true ranges', () => {
  const candles = [[10,8,9],[15,12,14],[16,13,15]].map(([high,low,close], time) => ({time, open: String(close), high: String(high), low: String(low), close: String(close), volume:'1'}));
  assert.equal(computeAtr(candles, 2), '3.5');
  const p = computeTrailingStop({...config, side:'short', trailPct:undefined, trailAtr:'1.01', atrPeriod:2}, {...snap('90'), candles});
  assert.equal(p.stop,'93.6');
  assert.equal(p.limit,'93.9');
});
