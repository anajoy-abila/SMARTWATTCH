function isValidApplianceWattage(value) {
  if ((typeof value !== 'number' && typeof value !== 'string')
    || (typeof value === 'string' && !value.trim())) {
    return false;
  }
  const wattage = Number(value);
  return Number.isFinite(wattage) && wattage > 0 && wattage <= 10000;
}

function isDailyLimitWithinMonthlyGoal(dailyLimit, monthlyGoal) {
  return Number.isFinite(dailyLimit)
    && Number.isFinite(monthlyGoal)
    && dailyLimit <= monthlyGoal;
}

// Most hours that can be logged for one appliance on a date. Past days allow the full 24 hours;
// today only allows the time that has actually passed since midnight (Asia/Manila).
function maxUsageHoursForDate(usageDate, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  if (usageDate !== today) return 24;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return Math.floor((minutes / 60) * 100) / 100;
}

function hoursLimitMessage(maxHours) {
  if (maxHours < 0.01) return "It's just past midnight, so no usage can be logged for today yet.";
  return `Only ${maxHours.toFixed(2)} hours of today have passed so far, so you can log at most ${maxHours.toFixed(2)} hours for today.`;
}

module.exports = { isDailyLimitWithinMonthlyGoal, isValidApplianceWattage, maxUsageHoursForDate, hoursLimitMessage };
