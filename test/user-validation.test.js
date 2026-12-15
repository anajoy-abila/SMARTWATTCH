const test = require('node:test');
const assert = require('node:assert/strict');
const { isDailyLimitWithinMonthlyGoal, isValidApplianceWattage } = require('../services/userValidation');

test('accepts realistic positive appliance wattage up to 10000 W', () => {
  assert.equal(isValidApplianceWattage(850.5), true);
  assert.equal(isValidApplianceWattage(10000), true);
});

test('rejects invalid appliance wattage', () => {
  for (const value of [0, -1, NaN, Infinity, 10000.01, '', 'not a number', true, null]) {
    assert.equal(isValidApplianceWattage(value), false, `expected ${String(value)} to be rejected`);
  }
});

test('allows a daily limit up to the monthly goal and rejects larger limits', () => {
  assert.equal(isDailyLimitWithinMonthlyGoal(10, 10), true);
  assert.equal(isDailyLimitWithinMonthlyGoal(9, 10), true);
  assert.equal(isDailyLimitWithinMonthlyGoal(10.01, 10), false);
});

const { maxUsageHoursForDate, hoursLimitMessage } = require('../services/userValidation');

test('today only allows the hours that have passed in Manila', () => {
  const now = new Date('2026-12-04T18:13:00Z'); // 2:13 AM, Dec 5 in Manila
  assert.equal(maxUsageHoursForDate('2026-12-05', now), 2.21);
  assert.equal(maxUsageHoursForDate('2026-12-04', now), 24, 'yesterday allows a full day');
  assert.equal(maxUsageHoursForDate('2026-12-05', new Date('2026-12-04T16:00:30Z')), 0, 'just after midnight');
  assert.equal(maxUsageHoursForDate('2026-12-05', new Date('2026-12-05T15:59:00Z')), 23.98, '11:59 PM');
});

test('hours limit message explains the limit', () => {
  assert.match(hoursLimitMessage(2.21), /2\.21 hours/);
  assert.match(hoursLimitMessage(0), /just past midnight/);
});
