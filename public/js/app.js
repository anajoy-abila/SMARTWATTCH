/**
 * SmartWattch — Application Controller
 */

const API_BASE = '/api';

let currentRate = { rate_per_kwh: 11.95, source: 'Meralco' };
let currentUser = { username: 'User', streak: 1, dailyLimitKwh: 10, monthlyGoalKwh: 200, profilePic: null };
let appliances = [];
let usageLogs = [];
let pendingLogSubmission = null;
let auditTargetLog = null;
let pendingArchiveId = null;
let pendingRestoreId = null;
let editingApplianceId = null;

// Floating in-app toast notification
function showToast(message, type = 'success', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  const bg = type === 'success' ? 'bg-[#336a29]' : type === 'warning' ? 'bg-amber-600' : 'bg-rose-600';
  const icon = type === 'success' ? '✓' : type === 'warning' ? '!' : '✕';

  toast.className = `${bg} text-white text-xs font-bold px-4 py-3 rounded-2xl shadow-xl flex items-center gap-2.5 transition-all transform duration-300 pointer-events-auto opacity-0 translate-y-2 border border-white/20`;
  toast.innerHTML = `<span>${icon}</span><span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.remove('opacity-0', 'translate-y-2');
  }, 10);

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// Authenticated API Request
async function apiRequest(endpoint, method = 'GET', body = null) {
  const token = localStorage.getItem('smartwattch_token');
  if (!token && !endpoint.includes('/auth/')) {
    window.location.href = 'login.html';
    return null;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : null
  });

  if (res.status === 401 || res.status === 403) {
    localStorage.removeItem('smartwattch_token');
    localStorage.removeItem('smartwattch_user');
    window.location.href = 'login.html';
    return null;
  }

  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : {}; } catch (_) {}
  if (data === null) {
    throw new Error(res.status === 404
      ? 'Feature not available on the server yet. Restart the server (Ctrl+C, then node server.js).'
      : `Unexpected server response (HTTP ${res.status}).`);
  }
  if (!res.ok) throw new Error(data.error || 'Server error');
  return data;
}

function getTodayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

// Hours that can be logged for a date: 24 for past days, only the time passed so far for today
function maxHoursForDate(dateStr) {
  if (dateStr !== getTodayStr()) return 24;
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date()).split(':').map(Number);
  return Math.floor(((h * 60 + m) / 60) * 100) / 100;
}

function hoursLimitText(maxHours) {
  if (maxHours < 0.01) return "It's just past midnight, so no usage can be logged for today yet.";
  return `Only ${maxHours.toFixed(2)} hours of today have passed so far, so you can log at most ${maxHours.toFixed(2)} hours for today.`;
}

// Normalise any date value from the API to a plain YYYY-MM-DD string (Manila calendar day).
// Plain dates pass through untouched; full ISO timestamps are converted to Manila time
// instead of being cut at 10 characters, which used to show the previous day.
function toDateKey(value) {
  if (!value) return '';
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s.substring(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(d);
}

// Dark Mode Slider Controller
function initTheme() {
  const saved = localStorage.getItem('smartwattch_theme') || 'light';
  applyTheme(saved === 'dark');

  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem('smartwattch_theme', isDark ? 'dark' : 'light');
    applyTheme(isDark);
  });
}

function applyTheme(isDark) {
  const sunIcon = document.getElementById('theme-icon-sun');
  const moonIcon = document.getElementById('theme-icon-moon');
  if (isDark) {
    document.documentElement.classList.add('dark');
    if (sunIcon) sunIcon.classList.add('hidden');
    if (moonIcon) moonIcon.classList.remove('hidden');
  } else {
    document.documentElement.classList.remove('dark');
    if (sunIcon) sunIcon.classList.remove('hidden');
    if (moonIcon) moonIcon.classList.add('hidden');
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  initTheme();

  const savedUser = localStorage.getItem('smartwattch_user');
  if (savedUser) {
    try { currentUser = JSON.parse(savedUser); } catch(e) {}
  }

  initTabs();
  initDateInput();
  setupEventListeners();
  await loadAllData();
});

function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const target = document.getElementById(btn.dataset.tab);
      if (target) target.classList.add('active');
    });
  });
}

function initDateInput() {
  const dateInput = document.getElementById('log-date');
  if (dateInput) {
    const today = getTodayStr();
    dateInput.value = today;
    dateInput.max = today;
  }
}

async function loadAllData() {
  try {
    const rateData = await apiRequest('/rates/current').catch(() => null);
    if (rateData) {
      currentRate = rateData;
      document.getElementById('rate-display').innerText = `₱${parseFloat(currentRate.rate_per_kwh).toFixed(2)}`;
    }

    const appData = await apiRequest('/appliances').catch(() => []);
    appliances = appData || [];
    renderAppliances();

    const logsData = await apiRequest('/usage').catch(() => []);
    usageLogs = logsData || [];
    renderUsageHistory();

    const summaryData = await apiRequest('/dashboard/summary').catch(() => null);
    if (summaryData) {
      renderSummary(summaryData);
      renderEnergyTips(summaryData.tips || []);
    }

    if (typeof window.renderConsumptionInsights === 'function') {
      window.renderConsumptionInsights(usageLogs, (summaryData && summaryData.monthlyGoalKwh) || 200);
    }

    renderUserHeader();
  } catch (err) {
    showToast('Failed to load dashboard: ' + err.message, 'error');
  }
}

function renderUserHeader() {
  const nameEl = document.getElementById('nav-username');
  if (nameEl) nameEl.innerText = currentUser.username || 'Account';

  const avatarBox = document.getElementById('nav-avatar-box');
  if (avatarBox) {
    if (currentUser.profilePic) {
      avatarBox.innerHTML = `<img src="${currentUser.profilePic}" alt="Avatar" class="w-full h-full object-cover">`;
    } else {
      avatarBox.innerHTML = `<span id="avatar-initial">${(currentUser.username || 'U').charAt(0).toUpperCase()}</span>`;
    }
  }

  const streakEl = document.getElementById('streak-login-val');
  if (streakEl) streakEl.innerText = currentUser.streak || 1;
}

function renderSummary(summary) {
  document.getElementById('metric-power-draw').innerText = parseFloat(summary.powerDraw || 0).toFixed(1);
  document.getElementById('metric-daily-kwh').innerText = parseFloat(summary.todayKwh || 0).toFixed(2);
  document.getElementById('metric-monthly-kwh').innerText = parseFloat(summary.monthKwh || 0).toFixed(2);
  document.getElementById('metric-yearly-kwh').innerText = parseFloat(summary.yearlyKwh || 0).toFixed(2);

  document.getElementById('hub-kwh').innerText = parseFloat(summary.monthKwh || 0).toFixed(2);
  document.getElementById('hub-cost').innerText = `₱${parseFloat(summary.monthCost || 0).toFixed(2)}`;
  document.getElementById('hub-carbon').innerText = parseFloat(summary.carbonFootprint || 0).toFixed(2);

  const goalKwh = summary.monthlyGoalKwh || 200;
  const forecast = summary.forecast || null;
  const hasProjection = summary.projectedKwh !== null && summary.projectedKwh !== undefined;
  const projectedKwh = hasProjection ? parseFloat(summary.projectedKwh) : null;

  // The month-end projection comes from the Usage Forecast; before enough days are logged it says so.
  document.getElementById('proj-kwh').innerText = hasProjection ? projectedKwh.toFixed(2) : 'Not enough data yet';
  const unitEl = document.getElementById('proj-unit');
  if (unitEl) unitEl.classList.toggle('hidden', !hasProjection);
  const noteEl = document.getElementById('proj-note');
  if (noteEl) {
    noteEl.textContent = `Log at least ${(forecast && forecast.minDays) || 3} days of usage to see your month-end projection.`;
    noteEl.classList.toggle('hidden', hasProjection);
  }
  document.getElementById('goal-kwh').innerText = parseFloat(goalKwh).toFixed(2);

  const projPct = hasProjection ? Math.min((projectedKwh / goalKwh) * 100, 100) : 0;
  document.getElementById('bar-proj').style.width = `${projPct}%`;

  renderGoalStatus(parseFloat(summary.monthKwh || 0), parseFloat(goalKwh), projectedKwh);
  renderForecast(forecast, parseFloat(goalKwh));
  renderBreakdown(summary.breakdown, summary.monthKwh);
}

// Monthly goal notification: in-card banner + one-time toast per month and level
const GOAL_NEAR_PCT = 80;

function renderGoalStatus(monthKwh, goalKwh, projectedKwh) {
  const box = document.getElementById('goal-status');
  const bar = document.getElementById('bar-proj');
  if (!box || !goalKwh || goalKwh <= 0) return;

  const usedPct = (monthKwh / goalKwh) * 100;
  const level = usedPct >= 100 ? 'reached' : usedPct >= GOAL_NEAR_PCT ? 'near' : 'ok';

  const styles = {
    reached: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800/60',
    near: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800/60'
  };

  box.className = 'hidden items-start gap-3 p-3.5 rounded-2xl border text-xs';
  if (bar) bar.classList.remove('!bg-none', '!bg-rose-500');

  if (level === 'ok') return;

  const used = monthKwh.toFixed(2);
  const goal = goalKwh.toFixed(2);
  let title, text;
  if (level === 'reached') {
    title = 'Monthly goal reached';
    text = `You've used ${used} kWh this month, which meets or exceeds your ${goal} kWh goal. Consider reducing usage for the rest of the month.`;
    if (bar) bar.classList.add('!bg-none', '!bg-rose-500');
  } else {
    title = `You've used ${Math.floor(usedPct)}% of your monthly goal`;
    text = `${used} of ${goal} kWh used so far.` + (projectedKwh > goalKwh ? ` At this pace you'll reach about ${projectedKwh.toFixed(2)} kWh by month-end.` : '');
  }

  box.className = `flex items-start gap-3 p-3.5 rounded-2xl border text-xs ${styles[level]}`;
  document.getElementById('goal-status-icon').textContent = level === 'reached' ? '⚠️' : '🔔';
  document.getElementById('goal-status-title').textContent = title;
  document.getElementById('goal-status-text').textContent = text;

  notifyGoalOnce(level, title, used, goal);
}

function notifyGoalOnce(level, title, used, goal) {
  const monthKey = getTodayStr().slice(0, 7);
  const userKey = (currentUser && (currentUser.id || currentUser.username)) || 'user';
  const storageKey = `smartwattch_goal_notice_${userKey}_${monthKey}`;
  let shown = null;
  try { shown = localStorage.getItem(storageKey); } catch (e) {}

  // Show each level once per month; 'reached' still shows if only 'near' was shown before.
  if (shown === level || shown === 'reached') return;

  const message = level === 'reached'
    ? `Monthly goal reached: ${used} / ${goal} kWh used.`
    : `${title} (${used} / ${goal} kWh).`;
  showToast(message, level === 'reached' ? 'error' : 'warning', 7000);
  try { localStorage.setItem(storageKey, level); } catch (e) {}
}

function renderEnergyTips(tips) {
  const container = document.getElementById('tips-container');
  if (!container) return;

  if (!tips || tips.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400 py-4">Add your household appliances to receive tailored tips.</p>';
    return;
  }

  container.innerHTML = tips.map(tip => `
    <div class="p-4 rounded-2xl bg-black/[0.02] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex gap-3.5 items-start">
      <div class="w-8 h-8 rounded-xl bg-[#498428]/10 text-[#498428] dark:text-[#c1d95c] flex items-center justify-center shrink-0 mt-0.5">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
      </div>
      <div>
        <div class="flex items-center gap-2 mb-1">
          <span class="text-[9px] font-bold uppercase tracking-wider text-[#498428] dark:text-[#c1d95c] bg-white dark:bg-black/40 border border-black/[0.08] dark:border-white/[0.1] px-2 py-0.5 rounded-full">${escapeHtml(tip.category)}</span>
          <h4 class="text-xs font-bold text-slate-800 dark:text-white leading-tight">${escapeHtml(tip.title)}</h4>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">${escapeHtml(tip.text)}</p>
      </div>
    </div>
  `).join('');
}

// Top consuming appliances as a donut: the top 4 appliances plus "Others".
const BREAKDOWN_COLORS = ['#498428', '#7fb069', '#c1d95c', '#0e7490', '#94a3b8'];

function renderBreakdown(breakdown, monthKwh) {
  const container = document.getElementById('breakdown-container');
  if (!container) return;

  const total = parseFloat(monthKwh) || 0;
  if (!breakdown || breakdown.length === 0 || total <= 0) {
    container.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">No usage logged yet this month.</p>';
    return;
  }

  const top = breakdown.slice(0, 4).map(item => ({ name: item.name, kwh: parseFloat(item.kwh) || 0 }));
  const others = total - top.reduce((sum, item) => sum + item.kwh, 0);
  const slices = others > 0.005 ? [...top, { name: 'Others', kwh: others }] : top;

  let offset = 25; // start at 12 o'clock
  const rings = slices.map((slice, i) => {
    const pct = (slice.kwh / total) * 100;
    const dash = slices.length > 1 ? Math.max(pct - 0.6, 0.1) : pct;
    const ring = `<circle cx="21" cy="21" r="15.9155" fill="none" stroke="${BREAKDOWN_COLORS[i % BREAKDOWN_COLORS.length]}" stroke-width="5" stroke-dasharray="${dash.toFixed(2)} ${(100 - dash).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>`;
    offset -= pct;
    return ring;
  }).join('');

  const legend = slices.map((slice, i) => {
    const pct = Math.round((slice.kwh / total) * 100);
    return `
      <li class="flex items-center justify-between gap-2 text-xs">
        <span class="flex items-center gap-2 min-w-0">
          <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${BREAKDOWN_COLORS[i % BREAKDOWN_COLORS.length]}"></span>
          <span class="truncate font-bold text-slate-700 dark:text-slate-300">${escapeHtml(slice.name)}</span>
        </span>
        <span class="shrink-0 text-slate-500 dark:text-slate-400">${slice.kwh.toFixed(2)} kWh · ${pct}%</span>
      </li>`;
  }).join('');

  container.innerHTML = `
    <div class="flex flex-col items-center gap-4">
      <svg viewBox="0 0 42 42" class="w-40 h-40" role="img" aria-label="Donut chart of this month's usage by appliance">
        <circle cx="21" cy="21" r="15.9155" fill="none" stroke="currentColor" stroke-width="5" class="text-slate-200 dark:text-slate-800"></circle>
        ${rings}
        <text x="21" y="21.5" text-anchor="middle" font-size="5.4" font-weight="800" fill="currentColor" class="text-slate-800 dark:text-white">${total.toFixed(1)}</text>
        <text x="21" y="26.5" text-anchor="middle" font-size="2.8" fill="currentColor" class="text-slate-400">kWh this month</text>
      </svg>
      <ul class="w-full space-y-2">${legend}</ul>
    </div>`;
}

// ---- Usage Forecast card ----
const FORECAST_CONFIDENCE = {
  low: { label: 'Low confidence', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  medium: { label: 'Medium confidence', cls: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200' },
  high: { label: 'High confidence', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' }
};

function niceScale(maxVal) {
  const steps = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  const step = steps.find(s => maxVal / s <= 5) || 10000;
  return { step, max: Math.max(step, Math.ceil(maxVal / step) * step) };
}

function formatPeso(value) {
  return `₱${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function buildForecastChart(f, goalKwh) {
  const W = 640, H = 230, L = 46, R = 28, T = 22, B = 30;
  const scale = niceScale(Math.max(f.highKwh, f.monthKwh, goalKwh || 0) * 1.08);
  const x = day => L + ((day - 1) / Math.max(f.daysInMonth - 1, 1)) * (W - L - R);
  const y = v => T + (1 - v / scale.max) * (H - T - B);

  const [yr, mo] = getTodayStr().split('-').map(Number);
  const monthName = new Date(Date.UTC(yr, mo - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });

  let grid = '';
  for (let v = 0; v <= scale.max; v += scale.step) {
    grid += `<line x1="${L}" y1="${y(v).toFixed(1)}" x2="${W - R}" y2="${y(v).toFixed(1)}" stroke="currentColor" class="text-slate-200 dark:text-slate-800" stroke-width="1"></line>`;
    grid += `<text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" class="text-slate-400">${v}</text>`;
  }
  const xTicks = [...new Set([1, 8, 15, 22, f.daysInMonth])];
  const xLabels = xTicks.map(d => `<text x="${x(d).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="currentColor" class="text-slate-400">${monthName} ${d}</text>`).join('');

  const tx = x(f.dayOfMonth), ty = y(f.monthKwh), ex = x(f.daysInMonth);
  const band = `<polygon points="${tx.toFixed(1)},${ty.toFixed(1)} ${ex.toFixed(1)},${y(f.highKwh).toFixed(1)} ${ex.toFixed(1)},${y(f.lowKwh).toFixed(1)}" fill="#f59e0b" fill-opacity="0.2"></polygon>`;
  const goal = goalKwh > 0 ? `<line x1="${L}" y1="${y(goalKwh).toFixed(1)}" x2="${W - R}" y2="${y(goalKwh).toFixed(1)}" stroke="#e11d48" stroke-width="1.5" stroke-dasharray="3 4"></line><text x="${L + 6}" y="${(y(goalKwh) - 6).toFixed(1)}" font-size="11" font-weight="700" fill="#e11d48">Goal ${goalKwh.toFixed(0)} kWh</text>` : '';
  const actualPts = f.actual.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="Chart of usage so far this month, forecast about ${f.forecastKwh.toFixed(0)} kWh by month-end, likely range ${f.lowKwh.toFixed(0)} to ${f.highKwh.toFixed(0)} kWh">
      ${grid}${xLabels}${band}${goal}
      <line x1="${tx.toFixed(1)}" y1="${T - 6}" x2="${tx.toFixed(1)}" y2="${H - B}" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3 3"></line>
      <text x="${(tx + 5).toFixed(1)}" y="${T + 16}" font-size="11" font-weight="700" fill="#94a3b8">Today</text>
      <polyline points="${actualPts}" fill="none" stroke="#498428" class="dark:stroke-[#c1d95c]" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"></polyline>
      <line x1="${tx.toFixed(1)}" y1="${ty.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${y(f.forecastKwh).toFixed(1)}" stroke="#f59e0b" stroke-width="2.8" stroke-dasharray="7 6" stroke-linecap="round"></line>
      <circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="4.5" fill="#498428"></circle>
      <circle cx="${ex.toFixed(1)}" cy="${y(f.forecastKwh).toFixed(1)}" r="4.5" fill="#f59e0b"></circle>
    </svg>`;
}

function renderForecast(forecast, goalKwh) {
  const body = document.getElementById('forecast-body');
  const chip = document.getElementById('forecast-confidence');
  if (!body) return;
  if (chip) chip.classList.add('hidden');

  if (!forecast || forecast.status === 'error') {
    body.innerHTML = '<p class="text-xs text-slate-400 text-center py-10">The forecast is unavailable right now. Please try again later.</p>';
    return;
  }

  if (forecast.status === 'insufficient') {
    const need = forecast.minDays || 3;
    const have = Math.min(forecast.loggedDays || 0, need);
    body.innerHTML = `
      <div class="py-8 text-center space-y-3">
        <p class="text-sm font-extrabold text-slate-700 dark:text-slate-200">Log at least ${need} days to unlock your forecast</p>
        <div class="max-w-xs mx-auto">
          <div class="w-full bg-slate-200/60 dark:bg-slate-800 h-2 rounded-full overflow-hidden">
            <div class="bg-[#498428] dark:bg-[#c1d95c] h-full rounded-full transition-all duration-700" style="width:${Math.round((have / need) * 100)}%;"></div>
          </div>
          <p class="text-xs text-slate-400 mt-1.5">${have} of ${need} logged days</p>
        </div>
        <p class="text-xs text-slate-400">Today's usage counts once the day is over.</p>
      </div>`;
    return;
  }

  const conf = FORECAST_CONFIDENCE[forecast.confidence] || FORECAST_CONFIDENCE.low;
  if (chip) {
    chip.textContent = `${conf.label} · ${forecast.loggedDays} logged days`;
    chip.className = `text-[10px] font-bold px-2.5 py-1 rounded-full ${conf.cls}`;
  }

  const over = forecast.overGoalKwh > 0
    ? `<span class="text-[11px] font-bold px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200">${forecast.overGoalKwh.toFixed(2)} kWh over your goal</span>`
    : '<span class="text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">On track for your goal</span>';
  const basis = forecast.baselineDailyKwh !== null
    ? ' and your usual daily use from recent months'
    : '';

  body.innerHTML = `
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
      <span class="flex items-center gap-1.5"><span class="w-4 h-0.5 rounded bg-[#498428] dark:bg-[#c1d95c]"></span>Actual</span>
      <span class="flex items-center gap-1.5"><span class="w-4 border-t-2 border-dashed border-amber-500"></span>Forecast</span>
      <span class="flex items-center gap-1.5"><span class="w-3 h-2 rounded-sm bg-amber-500/25"></span>Likely range</span>
    </div>
    ${buildForecastChart(forecast, goalKwh)}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
        <p>Forecast <span class="font-extrabold text-slate-800 dark:text-white">≈ ${forecast.forecastKwh.toFixed(2)} kWh</span> by month-end <span class="text-slate-400">(range ${forecast.lowKwh.toFixed(0)}–${forecast.highKwh.toFixed(0)})</span></p>
        <p>About <span class="font-extrabold text-slate-800 dark:text-white">${formatPeso(forecast.forecastCost)}</span> at ₱${Number(forecast.ratePerKwh).toFixed(2)}/kWh${forecast.rateProvisional ? ' (provisional rate)' : ''}</p>
      </div>
      ${over}
    </div>
    <p class="text-[11px] text-slate-400">Based on ${forecast.loggedDays} logged ${forecast.loggedDays === 1 ? 'day' : 'days'} this month${basis}. Days without a log aren't counted, and today's log is added once the day is over.</p>`;
}

function getCategoryIcon(cat) {
  switch (cat) {
    case 'Cooling':
      return `<svg class="w-4 h-4 text-sky-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v18m9-9H3m15.364 6.364l-12.728-12.728m12.728 0L6.364 18.364"></path></svg>`;
    case 'Kitchen':
      return `<svg class="w-4 h-4 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"></path></svg>`;
    case 'Entertainment':
      return `<svg class="w-4 h-4 text-purple-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"></path></svg>`;
    case 'Lighting':
      return `<svg class="w-4 h-4 text-yellow-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z"></path></svg>`;
    case 'Laundry':
      return `<svg class="w-4 h-4 text-teal-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4h16v16H4V4zm8 12a4 4 0 100-8 4 4 0 000 8z"></path></svg>`;
    default:
      return `<svg class="w-4 h-4 text-[#498428]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>`;
  }
}

function renderAppliances() {
  const select = document.getElementById('log-appliance');
  const list = document.getElementById('appliances-sidebar-list');

  if (select) select.innerHTML = '<option value="">-- Choose an appliance --</option>';
  if (list) list.innerHTML = '';

  const activeApps = appliances.filter(a => !a.is_archived);
  renderArchivedAppliances();

  if (activeApps.length === 0) {
    if (list) list.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">No appliances added yet.<br>Click "+" to add an appliance.</p>';
    return;
  }

  activeApps.forEach(a => {
    if (select) {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = `${a.name} (${parseFloat(a.wattage).toFixed(1)}W) — ${a.category}`;
      select.appendChild(opt);
    }

    if (list) {
      const item = document.createElement('div');
      item.className = 'py-3 pl-2.5 pr-1.5 rounded-2xl bg-black/[0.02] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-1.5 cursor-pointer glass-interactive';
      item.title = 'Click to view or edit appliance details';
      item.addEventListener('click', () => openEditApplianceModal(a.id));
      item.innerHTML = `
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-8 h-8 shrink-0 rounded-xl bg-white dark:bg-black/30 flex items-center justify-center border border-black/[0.06] dark:border-white/[0.08] shadow-sm">
            ${getCategoryIcon(a.category)}
          </div>
          <div class="min-w-0">
            <p class="text-xs font-bold text-slate-800 dark:text-slate-100 leading-snug break-words">${escapeHtml(a.name)}</p>
            <p class="text-[10px] text-slate-400 font-semibold whitespace-nowrap truncate" title="${escapeHtml(a.category)}"><span class="text-slate-500 dark:text-slate-300">${Number(parseFloat(a.wattage).toFixed(1))} W</span> &bull; ${escapeHtml(a.category)}</p>
          </div>
        </div>
        <div class="flex items-center gap-0.5 shrink-0">
          <button onclick="event.stopPropagation(); openLogForAppliance(${a.id})" class="text-[11px] font-bold text-[#498428] dark:text-[#c1d95c] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] px-1.5 py-1 rounded-lg">Log</button>
                   <button type="button" onclick="event.stopPropagation(); openEditApplianceModal(${a.id})" class="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-[#498428] dark:hover:text-[#c1d95c] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition" title="Edit appliance" aria-label="Edit ${escapeHtml(a.name)}"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125"></path></svg></button>
      `;
      list.appendChild(item);
    }
  });
}

function renderArchivedAppliances() {
  const archived = appliances.filter(a => Number(a.is_archived) === 1);
  const countEl = document.getElementById('archived-count');
  if (countEl) countEl.textContent = archived.length;

  const list = document.getElementById('archived-appliances-list');
  if (!list) return;

  if (archived.length === 0) {
    list.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">No archived appliances.</p>';
    return;
  }

  list.innerHTML = archived.map(a => `
    <div class="p-3 rounded-2xl bg-black/[0.02] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-8 h-8 shrink-0 rounded-xl bg-white dark:bg-black/30 flex items-center justify-center border border-black/[0.06] dark:border-white/[0.08] shadow-sm opacity-70">
          ${getCategoryIcon(a.category)}
        </div>
        <div class="min-w-0">
          <p class="text-xs font-bold text-slate-700 dark:text-slate-200 truncate">${escapeHtml(a.name)}</p>
          <p class="text-[10px] text-slate-400 font-semibold">${escapeHtml(a.category)} &bull; ${parseFloat(a.wattage).toFixed(1)} W</p>
        </div>
      </div>
      <button type="button" onclick="confirmRestoreModal(${a.id})" class="shrink-0 flex items-center gap-1 text-[11px] font-bold text-[#498428] dark:text-[#c1d95c] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] px-2.5 py-1.5 rounded-lg transition" title="Restore appliance">
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M4 4v5h5M4.6 15a8 8 0 101.9-8.3L4 9"></path></svg>
        Restore
      </button>
    </div>
  `).join('');
}

function renderUsageHistory() {
  const tbody = document.getElementById('history-table-body');
  if (!tbody) return;

  if (usageLogs.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-slate-400">No records yet.</td></tr>';
    return;
  }

  tbody.innerHTML = usageLogs.map(l => {
    const isVoided = Boolean(l.is_voided);
    const badge = isVoided
      ? `<span class="bg-slate-200/60 dark:bg-slate-800 text-slate-500 text-[10px] font-bold px-2 py-0.5 rounded uppercase">Voided</span>`
      : (l.correction_reason ? `<span class="bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold px-2 py-0.5 rounded uppercase">Corrected</span>` : `<span class="bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold px-2 py-0.5 rounded uppercase">Active</span>`);

    return `
      <tr class="${isVoided ? 'opacity-50 line-through' : ''}">
        <td class="p-3.5 font-semibold text-slate-600 dark:text-slate-300">${toDateKey(l.usage_date)}</td>
        <td class="p-3.5 font-bold text-slate-800 dark:text-slate-100">${escapeHtml(l.appliance_name)}</td>
        <td class="p-3.5 font-semibold text-slate-600 dark:text-slate-300">${parseFloat(l.hours_used).toFixed(1)} hrs</td>
        <td class="p-3.5 font-bold text-[#498428] dark:text-[#c1d95c]">${parseFloat(l.estimated_kwh).toFixed(2)}</td>
        <td class="p-3.5 font-bold">₱${parseFloat(l.estimated_cost).toFixed(2)}</td>
        <td class="p-3.5">${badge}</td>
        <td class="p-3.5 text-right">
          ${!isVoided ? `
            <button onclick="openAuditModal(${l.id}, 'correct')" class="text-[#498428] dark:text-[#c1d95c] font-bold hover:underline mr-3">Correct</button>
            <button onclick="openAuditModal(${l.id}, 'void')" class="text-rose-500 font-bold hover:underline">Void</button>
          ` : `<span class="text-[10px] text-slate-400 cursor-help" title="${escapeHtml(l.void_reason || '')}">Reason</span>`}
        </td>
      </tr>
    `;
  }).join('');
}

function setupEventListeners() {
  // Modal Closers
  document.querySelectorAll('.btn-close-modal').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.fixed.inset-0').forEach(m => m.classList.add('hidden'));
    });
  });

  document.getElementById('btn-open-archived-modal').addEventListener('click', () => {
    renderArchivedAppliances();
    document.getElementById('modal-archived').classList.remove('hidden');
  });

  document.getElementById('modal-archived').addEventListener('mousedown', (e) => {
    if (e.target.id === 'modal-archived') e.target.classList.add('hidden');
  });

  // Restore Appliance Confirmation
  const closeRestore = () => {
    pendingRestoreId = null;
    document.getElementById('modal-confirm-restore').classList.add('hidden');
  };
  document.getElementById('btn-cancel-restore').addEventListener('click', closeRestore);
  document.getElementById('modal-confirm-restore').addEventListener('mousedown', (e) => {
    if (e.target.id === 'modal-confirm-restore') closeRestore();
  });
  document.getElementById('btn-confirm-restore').addEventListener('click', async () => {
    if (!pendingRestoreId) return;
    const btn = document.getElementById('btn-confirm-restore');
    btn.disabled = true;
    try {
      await apiRequest(`/appliances/${pendingRestoreId}/restore`, 'PUT');
      closeRestore();
      await loadAllData();
      showToast('Appliance restored successfully');
      if (!appliances.some(a => Number(a.is_archived) === 1)) {
        document.getElementById('modal-archived').classList.add('hidden');
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-open-appliance-modal').addEventListener('click', () => {
    editingApplianceId = null;
    document.getElementById('form-appliance').reset();
    document.getElementById('appliance-error').classList.add('hidden');
    setApplianceModalMode(false);
    document.getElementById('modal-appliance').classList.remove('hidden');
  });

  // Archive from inside the edit popup (reuses the existing confirmation dialog)
  document.getElementById('btn-archive-from-edit').addEventListener('click', () => {
    const app = appliances.find(a => a.id === editingApplianceId);
    if (!app) return;
    document.getElementById('modal-appliance').classList.add('hidden');
    confirmArchiveModal(app.id, app.name);
  });

  const wattageInput = document.getElementById('appliance-wattage');
  const applianceError = document.getElementById('appliance-error');
  wattageInput.addEventListener('input', () => {
    const watts = Number(wattageInput.value);
    const hasInput = wattageInput.value !== '' || wattageInput.validity.badInput;
    const invalid = hasInput && (!Number.isFinite(watts) || watts <= 0 || watts > 10000);
    applianceError.textContent = invalid ? 'Enter a power rating greater than 0 and no greater than 10,000 W.' : '';
    applianceError.classList.toggle('hidden', !invalid);
  });

  // Save Appliance (Supports Decimals)
  document.getElementById('form-appliance').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('appliance-name').value.trim();
    const category = document.getElementById('appliance-category').value;
    const wattage = Number(wattageInput.value);
    if (!Number.isFinite(wattage) || wattage <= 0 || wattage > 10000) {
      applianceError.textContent = 'Enter a power rating greater than 0 and no greater than 10,000 W.';
      applianceError.classList.remove('hidden');
      return;
    }

    const btn = document.getElementById('btn-save-appliance-submit');
    const isEdit = editingApplianceId !== null;

    if (isEdit) {
      const current = appliances.find(a => a.id === editingApplianceId);
      if (current && current.name === name && current.category === category && Number(current.wattage) === wattage) {
        applianceError.textContent = 'No changes to save. Update a field first.';
        applianceError.classList.remove('hidden');
        return;
      }
    }

    btn.disabled = true;
    btn.innerText = 'Saving...';

    try {
      if (isEdit) {
        await apiRequest(`/appliances/${editingApplianceId}`, 'PUT', { name, category, wattage });
      } else {
        await apiRequest('/appliances', 'POST', { name, category, wattage });
      }
      document.getElementById('modal-appliance').classList.add('hidden');
      document.getElementById('form-appliance').reset();
      editingApplianceId = null;
      await loadAllData();
      showToast(isEdit ? 'Appliance updated successfully!' : 'Appliance saved successfully!');
    } catch (err) {
      if (/wattage/i.test(err.message)) {
        applianceError.textContent = err.message;
        applianceError.classList.remove('hidden');
      } else {
        showToast(err.message, 'error');
      }
    } finally {
      btn.disabled = false;
      btn.innerText = editingApplianceId !== null ? 'Save Changes' : 'Save Appliance';
    }
  });

  // Log Daily Usage Form -> Review Calculation
  document.getElementById('form-log-usage').addEventListener('submit', (e) => {
    e.preventDefault();
    const date = document.getElementById('log-date').value;
    const applianceId = parseInt(document.getElementById('log-appliance').value);
    const hours = parseFloat(document.getElementById('log-hours').value);
    if (isNaN(hours) || hours < 0.01 || hours > 24) {
      showToast('Usage hours must be more than 0 (for example 0.1) and at most 24.', 'error');
      return;
    }
    const maxHours = maxHoursForDate(date);
    if (hours > maxHours) {
      showToast(hoursLimitText(maxHours), 'error');
      return;
    }

    const app = appliances.find(a => a.id === applianceId);
    if (!app) return;

    const rate = parseFloat(currentRate.rate_per_kwh);
    const kwh = (parseFloat(app.wattage) * hours) / 1000;
    const cost = kwh * rate;

    pendingLogSubmission = { applianceId, usageDate: date, hours, wattage: app.wattage, kwh, cost, appName: app.name };

    document.getElementById('rev-date').innerText = date;
    document.getElementById('rev-appliance').innerText = app.name;
    document.getElementById('rev-wattage').innerText = `${parseFloat(app.wattage).toFixed(1)} W`;
    document.getElementById('rev-hours').innerText = `${hours.toFixed(1)} hrs`;
    document.getElementById('rev-kwh').innerText = `${kwh.toFixed(2)} kWh`;
    document.getElementById('rev-cost').innerText = `₱${cost.toFixed(2)}`;
    document.getElementById('review-error').classList.add('hidden');
    document.getElementById('review-error').textContent = '';

    document.getElementById('modal-review').classList.remove('hidden');
  });

  document.getElementById('btn-cancel-modal').addEventListener('click', () => {
    document.getElementById('modal-review').classList.add('hidden');
    document.getElementById('review-error').classList.add('hidden');
  });

  document.getElementById('btn-confirm-save').addEventListener('click', async () => {
    if (!pendingLogSubmission) return;
    document.getElementById('review-error').classList.add('hidden');

    try {
      await apiRequest('/usage', 'POST', {
        applianceId: pendingLogSubmission.applianceId,
        usageDate: pendingLogSubmission.usageDate,
        hours: pendingLogSubmission.hours
      });
      document.getElementById('modal-review').classList.add('hidden');
      pendingLogSubmission = null;
      document.getElementById('form-log-usage').reset();
      initDateInput();
      await loadAllData();
      refreshAchievements();
      showToast('Usage recorded successfully!');
    } catch (err) {
      const error = document.getElementById('review-error');
      error.textContent = err.message;
      error.classList.remove('hidden');
    }
  });

  // Archive Appliance Confirmation (Prevents accidental clicks)
  document.getElementById('btn-confirm-archive-btn').addEventListener('click', async () => {
    if (!pendingArchiveId) return;
    try {
      await apiRequest(`/appliances/${pendingArchiveId}/archive`, 'PUT');
      document.getElementById('modal-confirm-archive').classList.add('hidden');
      pendingArchiveId = null;
      await loadAllData();
      showToast('Appliance archived successfully');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Audit Correct/Void
  document.getElementById('btn-cancel-audit').addEventListener('click', () => {
    document.getElementById('modal-audit').classList.add('hidden');
  });

  document.getElementById('audit-hours').addEventListener('input', () => {
    document.getElementById('audit-error').classList.add('hidden');
    updateAuditConfirmState();
  });

  document.getElementById('btn-confirm-audit').addEventListener('click', async () => {
    const reason = document.getElementById('audit-reason').value.trim();
    const auditError = document.getElementById('audit-error');
    auditError.classList.add('hidden');
    if (!reason) {
      auditError.textContent = 'Audit reason is required';
      auditError.classList.remove('hidden');
      return;
    }

    try {
      if (auditTargetLog.mode === 'void') {
        await apiRequest(`/usage/${auditTargetLog.id}/void`, 'PUT', { reason });
      } else {
        const newHours = parseFloat(document.getElementById('audit-hours').value);
        if (isNaN(newHours) || newHours < 0.01 || newHours > 24) {
          auditError.textContent = 'Hours must be more than 0 (for example 0.1) and at most 24.';
          auditError.classList.remove('hidden');
          return;
        }
        const auditMax = maxHoursForDate(auditTargetLog.usageDate);
        if (newHours > auditMax) {
          auditError.textContent = hoursLimitText(auditMax);
          auditError.classList.remove('hidden');
          return;
        }
        if (isSameHours(newHours, auditTargetLog.originalHours)) {
          auditError.textContent = 'No changes in usage hours. Update the hours to correct this record.';
          auditError.classList.remove('hidden');
          return;
        }
        await apiRequest(`/usage/${auditTargetLog.id}/correct`, 'PUT', { newHours, reason });
      }
      document.getElementById('modal-audit').classList.add('hidden');
      await loadAllData();
      refreshAchievements();
      showToast('Record modified successfully!');
    } catch (err) {
      auditError.textContent = err.message;
      auditError.classList.remove('hidden');
    }
  });

  // Auto-Log (Same as Yesterday)
  const copyYesterdayUsage = async () => {
    try {
      const res = await apiRequest('/usage/copy-yesterday', 'POST');
      await loadAllData();
      refreshAchievements();
      showToast(res.message);
    } catch (err) {
      showToast(err.message || 'No records from yesterday to copy', 'error');
    }
  };
  document.querySelectorAll('[data-copy-yesterday]').forEach(button => button.addEventListener('click', copyYesterdayUsage));
}

// Reload the badge cards (and show the "Achievement unlocked" toast) after usage changes.
// The server already saved any new badge when the usage was recorded; this just refreshes the screen.
function refreshAchievements() {
  if (typeof window.loadUserAchievements === 'function') window.loadUserAchievements();
}

// Switch the shared appliance modal between "Add" and "Edit" layouts
function setApplianceModalMode(isEdit) {
  document.getElementById('appliance-modal-title').textContent = isEdit ? 'Appliance Details' : 'Add Appliance';
  document.getElementById('btn-save-appliance-submit').textContent = isEdit ? 'Save Changes' : 'Save Appliance';
  document.getElementById('btn-archive-from-edit').classList.toggle('hidden', !isEdit);
}

window.openEditApplianceModal = function(id) {
  const app = appliances.find(a => a.id === id);
  if (!app) return;
  editingApplianceId = id;

  document.getElementById('form-appliance').reset();
  document.getElementById('appliance-error').classList.add('hidden');
  document.getElementById('appliance-name').value = app.name;

  const catSelect = document.getElementById('appliance-category');
  if (![...catSelect.options].some(o => o.value === app.category)) {
    catSelect.add(new Option(app.category, app.category));
  }
  catSelect.value = app.category;
  document.getElementById('appliance-wattage').value = Number(parseFloat(app.wattage).toFixed(2));

  setApplianceModalMode(true);
  document.getElementById('modal-appliance').classList.remove('hidden');
};

window.openLogForAppliance = function(appId) {
  initDateInput();
  const select = document.getElementById('log-appliance');
  if (select) select.value = appId;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  const logTabBtn = document.querySelector('[data-tab="tab-log"]');
  if (logTabBtn) logTabBtn.classList.add('active');
  document.getElementById('tab-log').classList.add('active');
};

// Confirmation modal trigger for archiving
window.confirmRestoreModal = function(id) {
  const app = appliances.find(a => a.id === id);
  pendingRestoreId = id;
  document.getElementById('restore-app-name').textContent = app ? app.name : 'appliance';
  document.getElementById('modal-confirm-restore').classList.remove('hidden');
};

window.confirmArchiveModal = function(id, name) {
  pendingArchiveId = id;
  const nameEl = document.getElementById('archive-app-name');
  if (nameEl) nameEl.innerText = `"${name}"`;
  document.getElementById('modal-confirm-archive').classList.remove('hidden');
};

// Hours are stored with 2 decimals, so compare at that precision.
function isSameHours(a, b) {
  return Math.round(parseFloat(a) * 100) === Math.round(parseFloat(b) * 100);
}

function updateAuditConfirmState() {
  const btn = document.getElementById('btn-confirm-audit');
  if (!btn || !auditTargetLog) return;
  const unchanged = auditTargetLog.mode === 'correct'
    && isSameHours(document.getElementById('audit-hours').value, auditTargetLog.originalHours);
  btn.disabled = unchanged;
  btn.classList.toggle('opacity-50', unchanged);
  btn.classList.toggle('cursor-not-allowed', unchanged);
  btn.title = unchanged ? 'Change the usage hours to correct this record' : '';
}

window.openAuditModal = function(id, mode) {
  auditTargetLog = { id, mode };
  const modal = document.getElementById('modal-audit');
  const title = document.getElementById('audit-modal-title');
  const fields = document.getElementById('audit-correction-fields');
  document.getElementById('audit-reason').value = '';
  const auditError = document.getElementById('audit-error');
  auditError.textContent = '';
  auditError.classList.add('hidden');

  if (mode === 'void') {
    title.innerText = 'Void Usage Record';
    fields.classList.add('hidden');
  } else {
    title.innerText = 'Correct Usage Record';
    fields.classList.remove('hidden');
    const log = usageLogs.find(l => l.id === id);
    auditTargetLog.originalHours = log ? parseFloat(log.hours_used) : NaN;
    auditTargetLog.usageDate = log ? toDateKey(log.usage_date) : '';
    document.getElementById('audit-hours').value = log ? log.hours_used : 0;
  }
  updateAuditConfirmState();
  modal.classList.remove('hidden');
};

function escapeHtml(str) {
  return str ? String(str).replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])) : '';
}