// Month-end usage forecast: a weighted average that leans on the user's usual
// daily use when few days are logged, and on this month's own pace as logs grow.

const FORECAST_K = 7;          // smoothing constant: w = n / (n + K)
const FORECAST_MIN_DAYS = 3;   // fewer logged days than this -> no forecast
const RANGE_Z = 1.28;          // about an 80% likely range

const round2 = (v) => Math.round(v * 100) / 100;

function parseDateStr(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function sampleStdDev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function confidenceLevel(loggedDays, hasBaseline, cv) {
  if (loggedDays < 7) return 'low';
  if (loggedDays < 15) return hasBaseline ? 'medium' : 'low';
  return cv <= 0.5 ? 'high' : 'medium';
}

/**
 * @param {object} input
 * @param {string} input.today              'YYYY-MM-DD' in Manila time
 * @param {Array<{date:string,kwh:number}>} input.dailyKwh  one row per logged day this month (today may be included)
 * @param {number|null} input.baselineDailyKwh  usual daily kWh from earlier months, or null
 * @param {number} [input.ratePerKwh]
 * @param {number} [input.goalKwh]
 */
function computeForecast({ today, dailyKwh = [], baselineDailyKwh = null, ratePerKwh = 0, goalKwh = null }) {
  const t = parseDateStr(today);
  if (!t) throw new Error('today must be a YYYY-MM-DD date');

  const monthPrefix = `${String(t.year).padStart(4, '0')}-${String(t.month).padStart(2, '0')}-`;
  const daysInMonth = new Date(Date.UTC(t.year, t.month, 0)).getUTCDate();
  const daysLeft = daysInMonth - t.day;

  const days = (dailyKwh || [])
    .map((row) => ({ date: String(row.date), kwh: Number(row.kwh) }))
    .filter((row) => row.date.startsWith(monthPrefix) && row.date <= today && Number.isFinite(row.kwh) && row.kwh >= 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  // Today's log is usually a partial day, so it counts toward the month total
  // but not toward the daily average, the weight or the spread.
  const completed = days.filter((row) => row.date < today);
  const loggedDays = completed.length;
  const completedKwh = completed.reduce((sum, row) => sum + row.kwh, 0);
  const monthKwh = days.reduce((sum, row) => sum + row.kwh, 0);
  const base = {
    loggedDays,
    minDays: FORECAST_MIN_DAYS,
    daysInMonth,
    dayOfMonth: t.day,
    daysLeft,
    monthKwh: round2(monthKwh)
  };

  if (loggedDays < FORECAST_MIN_DAYS) return { status: 'insufficient', ...base };

  const baseline = Number.isFinite(baselineDailyKwh) && baselineDailyKwh > 0 ? baselineDailyKwh : null;
  const observed = completedKwh / loggedDays;
  const weight = loggedDays / (loggedDays + FORECAST_K);
  const blended = baseline === null ? observed : weight * observed + (1 - weight) * baseline;

  const forecastKwh = monthKwh + daysLeft * blended;

  let sd = sampleStdDev(completed.map((row) => row.kwh));
  if (loggedDays < 7) sd = Math.max(sd, 0.25 * observed);
  const halfRange = RANGE_Z * sd * Math.sqrt(daysLeft);
  const lowKwh = Math.max(monthKwh, forecastKwh - halfRange);
  const highKwh = forecastKwh + halfRange;
  const cv = observed > 0 ? sd / observed : 0;

  // Cumulative actual usage for each calendar day up to today (carried over on unlogged days).
  const byDate = new Map(days.map((row) => [row.date, row.kwh]));
  const actual = [];
  let running = 0;
  for (let d = 1; d <= t.day; d += 1) {
    running += byDate.get(`${monthPrefix}${String(d).padStart(2, '0')}`) || 0;
    actual.push(round2(running));
  }

  const rate = Number(ratePerKwh) || 0;
  return {
    status: 'ok',
    ...base,
    observedDailyKwh: round2(observed),
    baselineDailyKwh: baseline === null ? null : round2(baseline),
    weight: round2(weight),
    blendedDailyKwh: round2(blended),
    forecastKwh: round2(forecastKwh),
    lowKwh: round2(lowKwh),
    highKwh: round2(highKwh),
    forecastCost: round2(forecastKwh * rate),
    ratePerKwh: rate,
    goalKwh: goalKwh === null ? null : Number(goalKwh),
    overGoalKwh: goalKwh === null ? 0 : round2(Math.max(0, forecastKwh - Number(goalKwh))),
    confidence: confidenceLevel(loggedDays, baseline !== null, cv),
    actual
  };
}

module.exports = { computeForecast, FORECAST_K, FORECAST_MIN_DAYS };