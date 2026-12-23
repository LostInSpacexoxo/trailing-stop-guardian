import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAtr, computeTrailingStop } from '../dist/index.js';
const config = {
  exchange: 'gateio',
  market: 'perp',
  symbol: 'ETH_USDT',
  side: 'long',
  entryPrice: '100',
  size: '2.98',
  trailPct: '2',
};
const snap = (price) => ({
  ...config,
  price,
  rules: { tickSize: '0.1', stepSize: '0.1', multiplier: '0.5', minSize: null, minNotional: '' },
  candles: [],
});
test('activation, breakeven and hysteresis persist across a reversal', () => {
  const c = {
    ...config,
    activationPct: '5',
    breakevenTriggerPct: '2',
    breakevenOffsetBps: '10',
    initialStop: '95',
    minStepBps: '100',
  };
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
  const candles = [
    [10, 8, 9],
    [15, 12, 14],
    [16, 13, 15],
  ].map(([high, low, close], time) => ({
    time,
    open: String(close),
    high: String(high),
    low: String(low),
    close: String(close),
    volume: '1',
  }));
  assert.equal(computeAtr(candles, 2), '3.5');
  const p = computeTrailingStop(
    { ...config, side: 'short', trailPct: undefined, trailAtr: '1.01', atrPeriod: 2 },
    { ...snap('90'), candles },
  );
  assert.equal(p.stop, '93.6');
  assert.equal(p.limit, '93.9');
});
test('short breakeven is immediate despite hysteresis, then cannot unwind', () => {
  const c = {
    ...config,
    side: 'short',
    minStepBps: '500',
    activationPct: '10',
    initialStop: '100.3',
    breakevenTriggerPct: '1',
    breakevenOffsetBps: '10',
  };
  const a = computeTrailingStop(c, snap('100'));
  const b = computeTrailingStop(c, snap('99'), a);
  assert.equal(b.stop, '99.9');
  assert.equal(computeTrailingStop(c, snap('99.8'), b).stop, '99.9');
});
test('price-dependent ticks apply independently to Hyperliquid stop and limit', () => {
  const s = {
    ...snap('1001'),
    rules: { stepSize: '0.001', tickSize: '0.0001', multiplier: '1', significantDigits: 5 },
  };
  const c = { ...config, entryPrice: '1001', trailPct: '0.1234', size: '0.1' };
  const p = computeTrailingStop(c, s);
  assert.equal(p.stop, '999.76');
  assert.equal(p.limit, '997.26');
  const short = computeTrailingStop({ ...c, side: 'short' }, s);
  assert.equal(short.stop, '1002.3');
  assert.equal(short.limit, '1004.9');
});
test('tick-only hysteresis and minimum notional use the rounded order', () => {
  const c = { ...config, minStepTicks: 3, trailPct: '1', size: '1.99' };
  const s = {
    ...snap('100'),
    rules: { tickSize: '0.01', stepSize: '1', multiplier: '0.1', minNotional: '10' },
  };
  const a = computeTrailingStop(c, s);
  assert.ok(a.violations.includes('min-notional'));
  assert.equal(a.stop, '99');
  assert.equal(computeTrailingStop(c, { ...s, price: '100.02' }, a).stop, '99');
  assert.equal(computeTrailingStop(c, { ...s, price: '100.04' }, a).stop, '99.03');
});
test('rejects invalid numbers and ambiguous configuration', () => {
  for (const settings of [
    { trailAtr: '1' },
    { trailPct: 'NaN' },
    { trailPct: '-1' },
    { entryPrice: 'Infinity' },
    { size: '0' },
    { atrPeriod: 0 },
  ])
    assert.throws(() => computeTrailingStop({ ...config, ...settings }, snap('100')));
});
test('a configured activation threshold must be exceeded', () => {
  const c = { ...config, activationPct: '5' };
  assert.equal(computeTrailingStop(c, snap('105')).trailingActive, false);
  assert.equal(computeTrailingStop(c, snap('105.01')).trailingActive, true);
});
