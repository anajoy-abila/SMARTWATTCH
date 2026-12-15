const test = require('node:test');
const assert = require('node:assert/strict');
const { computeForecast, FORECAST_MIN_DAYS } = require('../services/forecast');

const days = (month, values) => values.map((kwh, i) => ({ date: `${month}-${String(i + 1).padStart(2, '0')}`, kwh }));

test('fewer than the minimum logged days gives no forecast', () => {
  const r = computeForecast({ today: '2026-12-05', dailyKwh: days('2026-12', [5, 6]), baselineDailyKwh: 6 });
  assert.equal(r.status, 'insufficient');
  assert.equal(r.loggedDays, 2);
  assert.equal(r.minDays, FORECAST_MIN_DAYS);
});

test('exactly the minimum days produces a low-confidence forecast', () => {
  const r = computeForecast({ today: '2026-12-05', dailyKwh: days('2026-12', [6, 6, 6]), baselineDailyKwh: 6 });
  assert.equal(r.status, 'ok');
  assert.equal(r.confidence, 'low');
  assert.equal(r.forecastKwh, 6 * 3 + 26 * 6); // 174: observed equals baseline
});

test('weight leans on the baseline when few days are logged', () => {
  // 3 days of 10 kWh, baseline 6: w = 3/10 = 0.3, blended = 0.3*10 + 0.7*6 = 7.2
  const r = computeForecast({ today: '2026-12-05', dailyKwh: days('2026-12', [10, 10, 10]), baselineDailyKwh: 6 });
  assert.equal(r.weight, 0.3);
  assert.equal(r.blendedDailyKwh, 7.2);
  assert.equal(r.forecastKwh, round2(30 + 26 * 7.2));
});

test('more logged days shift the weight toward the current pace', () => {
  const r = computeForecast({ today: '2026-12-15', dailyKwh: days('2026-12', Array(14).fill(10)), baselineDailyKwh: 6 });
  assert.equal(r.weight, round2(14 / 21));
  assert.ok(r.blendedDailyKwh > 8 && r.blendedDailyKwh < 10);
});

test('without a baseline the observed pace is used and confidence stays low until 15 days', () => {
  const r = computeForecast({ today: '2026-12-10', dailyKwh: days('2026-12', Array(10).fill(8)), baselineDailyKwh: null });
  assert.equal(r.blendedDailyKwh, 8);
  assert.equal(r.baselineDailyKwh, null);
  assert.equal(r.confidence, 'low');
});

test('confidence levels follow the number of logged days', () => {
  // n completed logged days, today is the day after
  const run = (n, base) => computeForecast({ today: `2026-12-${String(n + 1).padStart(2, '0')}`, dailyKwh: days('2026-12', Array(n).fill(7)), baselineDailyKwh: base }).confidence;
  assert.equal(run(5, 7), 'low');
  assert.equal(run(10, 7), 'medium');
  assert.equal(run(20, 7), 'high');
});

test('range brackets the forecast and never drops below usage so far', () => {
  const r = computeForecast({ today: '2026-12-05', dailyKwh: days('2026-12', [2, 9, 3, 12, 4]), baselineDailyKwh: 6 });
  assert.ok(r.lowKwh <= r.forecastKwh && r.forecastKwh <= r.highKwh);
  assert.ok(r.lowKwh >= r.monthKwh);
});

test('unlogged days are not counted as zero and the actual curve carries over', () => {
  const rows = [{ date: '2026-12-01', kwh: 5 }, { date: '2026-12-03', kwh: 7 }, { date: '2026-12-05', kwh: 6 }];
  const r = computeForecast({ today: '2026-12-06', dailyKwh: rows, baselineDailyKwh: null });
  assert.equal(r.loggedDays, 3);
  assert.equal(r.observedDailyKwh, 6);
  assert.deepEqual(r.actual, [5, 5, 12, 12, 18, 18]);
});

test("today's partial log counts toward the total but not the daily average", () => {
  const rows = [...days('2026-12', [6, 6, 6]), { date: '2026-12-05', kwh: 2 }];
  const r = computeForecast({ today: '2026-12-05', dailyKwh: rows, baselineDailyKwh: null });
  assert.equal(r.loggedDays, 3);
  assert.equal(r.observedDailyKwh, 6);
  assert.equal(r.monthKwh, 20);
  assert.equal(r.forecastKwh, 20 + 26 * 6);
});

test('February in a leap year and a non-leap year', () => {
  const a = computeForecast({ today: '2028-02-10', dailyKwh: days('2028-02', Array(10).fill(5)), baselineDailyKwh: null });
  const b = computeForecast({ today: '2027-02-10', dailyKwh: days('2027-02', Array(10).fill(5)), baselineDailyKwh: null });
  assert.equal(a.daysInMonth, 29);
  assert.equal(b.daysInMonth, 28);
  assert.equal(a.forecastKwh, 5 * 29);
  assert.equal(b.forecastKwh, 5 * 28);
});

test('on the last day the forecast equals usage so far', () => {
  const r = computeForecast({ today: '2026-12-31', dailyKwh: days('2026-12', Array(31).fill(6)), baselineDailyKwh: 6 });
  assert.equal(r.daysLeft, 0);
  assert.equal(r.forecastKwh, r.monthKwh);
});

test('rows from other months or future dates are ignored', () => {
  const rows = [...days('2026-12', [5, 5, 5]), { date: '2026-11-30', kwh: 99 }, { date: '2026-12-20', kwh: 99 }];
  const r = computeForecast({ today: '2026-12-05', dailyKwh: rows, baselineDailyKwh: null });
  assert.equal(r.loggedDays, 3);
  assert.equal(r.monthKwh, 15);
});

test('cost uses the rate and the goal comparison is reported', () => {
  const r = computeForecast({ today: '2026-12-05', dailyKwh: days('2026-12', [10, 10, 10]), baselineDailyKwh: 10, ratePerKwh: 15.55, goalKwh: 200 });
  assert.equal(r.forecastKwh, 290);
  assert.equal(r.forecastCost, round2(290 * 15.55));
  assert.equal(r.overGoalKwh, 90);
});

test('an invalid date is rejected', () => {
  assert.throws(() => computeForecast({ today: 'Dec 5', dailyKwh: [] }));
});

function round2(v) { return Math.round(v * 100) / 100; }