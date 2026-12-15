/**
 * SmartWattch — Logging Calendar
 * Views: Heatmap (last 17 weeks), Month (calendar grid), Year (12 months).
 *
 * Depends on globals from app.js: currentRate, getTodayStr.
 * Called from app.js loadAllData() via window.renderConsumptionInsights(usageLogs, goalKwh).
 */
(function () {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const HEAT_WEEKS = 17;

  const state = { view: 'month', year: 0, month: 0, map: {}, byDay: {}, today: null, first: null, wired: false };
  const LONG_GAP_DAYS = 3; // missing this many days in a row turns the warning from yellow to red

  // ---- Helpers ----
  function pad(n) { return String(n).padStart(2, '0'); }
  function keyOf(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function fmt(n, digits = 2) { return Number(n).toFixed(digits); }
  function rate() { return parseFloat(currentRate && currentRate.rate_per_kwh) || 0; }
  function isFuture(d) { return d > state.today; }

  function todayLocal() {
    // Manila date as a local Date at midnight, avoids timezone shifts
    const [y, m, d] = getTodayStr().split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  // Total kWh per date, ignoring voided records
  function buildDailyMap(logs) {
    const map = {};
    const byDay = {};
    (logs || []).forEach(l => {
      if (Boolean(l.is_voided)) return;
      const k = toDateKey(l.usage_date);
      if (!k) return;
      const kwh = parseFloat(l.estimated_kwh) || 0;
      map[k] = (map[k] || 0) + kwh;
      (byDay[k] = byDay[k] || []).push({
        name: l.appliance_name || 'Appliance',
        hours: parseFloat(l.hours_used) || 0,
        kwh
      });
    });
    state.byDay = byDay;
    return map;
  }

  function levelFor(v, max) {
    const r = max > 0 ? v / max : 0;
    return r < 0.25 ? 1 : r < 0.5 ? 2 : r < 0.75 ? 3 : 4;
  }
  function sameDay(a, b) { return keyOf(a) === keyOf(b); }

  // Length of the run of consecutive unlogged days that contains date d
  // (bounded by the first day the user ever logged and by yesterday).
  function gapLength(d) {
    let n = 1;
    for (let p = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1); p >= state.first; p = new Date(p.getFullYear(), p.getMonth(), p.getDate() - 1)) {
      if (state.map[keyOf(p)] !== undefined) break;
      n++;
    }
    for (let q = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); q < state.today; q = new Date(q.getFullYear(), q.getMonth(), q.getDate() + 1)) {
      if (state.map[keyOf(q)] !== undefined) break;
      n++;
    }
    return n;
  }

  // 'logged' | 'today' | 'none' | 'warn-y' | 'warn-r' for a (non-future) day
  function dayStatus(d) {
    if (state.map[keyOf(d)] !== undefined) return 'logged';
    if (sameDay(d, state.today)) return 'today';              // still time to log today: not a miss yet
    if (!state.first || d < state.first) return 'none';       // before the user started logging
    return gapLength(d) >= LONG_GAP_DAYS ? 'warn-r' : 'warn-y';
  }

  function cellClass(v, max, d) {
    if (v !== undefined) return `heat-l${levelFor(v, max)}`;
    if (!d) return 'heat-missed';
    const s = dayStatus(d);
    return s === 'today' ? 'heat-today' : s === 'none' ? 'heat-none' : `heat-${s}`;
  }

  function statTile(label, value) {
    return `<div class="bg-slate-100/70 dark:bg-slate-800/60 rounded-xl p-2.5">
      <p class="text-[10px] font-bold uppercase text-slate-400">${label}</p>
      <p class="text-sm font-extrabold text-slate-800 dark:text-white mt-0.5">${value}</p>
    </div>`;
  }

  function setStats(html) {
    const el = document.getElementById('cal-stats');
    if (el) el.innerHTML = html;
  }

  function setDetail(html) {
    const el = document.getElementById('cal-detail');
    if (el) el.innerHTML = html;
  }

  function setLegend() {
    const el = document.getElementById('cal-legend');
    if (!el) return;
    el.innerHTML = `
      <span>Low</span>
      <i class="heat-l1"></i><i class="heat-l2"></i><i class="heat-l3"></i><i class="heat-l4"></i>
      <span>High</span>
      <i class="heat-warn-y ml-3"></i><span>Missed</span>
      <i class="heat-warn-r"></i><span>Missed ${LONG_GAP_DAYS}+ days</span>
      <i class="heat-today"></i><span>Today (not logged yet)</span>`;
  }

  function summaryStats(logged, days, total) {
    const pct = days > 0 ? Math.round((logged / days) * 100) : 0;
    return statTile('Days logged', `${logged}/${days} days (${pct}%)`)
      + statTile('Total kWh', `${fmt(total, 1)} kWh`)
      + statTile('Estimated cost', `₱${fmt(total * rate())}`);
  }

  // ---- Heatmap view ----
  function viewHeatmap(body) {
    const today = state.today;
    const start = new Date(today);
    start.setDate(today.getDate() - today.getDay() - (HEAT_WEEKS - 1) * 7);

    let max = 0, logged = 0, total = 0, days = 0;
    for (let w = 0; w < HEAT_WEEKS; w++) {
      for (let r = 0; r < 7; r++) {
        const d = new Date(start);
        d.setDate(start.getDate() + w * 7 + r);
        if (isFuture(d)) continue;
        days++;
        const v = state.map[keyOf(d)];
        if (v !== undefined) { logged++; total += v; if (v > max) max = v; }
      }
    }

    let html = '<div class="grid gap-1" style="grid-template-columns: 32px repeat(' + HEAT_WEEKS + ', minmax(0, 1fr));">';
    html += '<div></div>';
    let lastMonth = -1;
    for (let w = 0; w < HEAT_WEEKS; w++) {
      const first = new Date(start);
      first.setDate(start.getDate() + w * 7);
      const m = first.getMonth();
      const label = m !== lastMonth ? MONTHS_SHORT[m] : '';
      lastMonth = m;
      html += `<div class="text-[10px] text-slate-400 h-4 leading-4 whitespace-nowrap overflow-visible">${label}</div>`;
    }
    const rowLabels = { 1: 'Mon', 3: 'Wed', 5: 'Fri' };
    for (let r = 0; r < 7; r++) {
      html += `<div class="text-[10px] text-slate-400 text-right pr-1 self-center">${rowLabels[r] || ''}</div>`;
      for (let w = 0; w < HEAT_WEEKS; w++) {
        const d = new Date(start);
        d.setDate(start.getDate() + w * 7 + r);
        if (isFuture(d)) {
          html += '<div class="aspect-square rounded border border-slate-200/70 dark:border-slate-700/60"></div>';
          continue;
        }
        const k = keyOf(d);
        html += `<button type="button" data-date="${k}" class="heat-cell aspect-square rounded ${cellClass(state.map[k], max, d)}" aria-label="${k}"></button>`;
      }
    }
    html += '</div>';
    body.innerHTML = html;
    setStats(summaryStats(logged, days, total));
    setDetail('Click a day to see its details.');
  }

  // ---- Month view (calendar grid) ----
  function viewMonth(body) {
    const y = state.year, m = state.month;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const offset = new Date(y, m, 1).getDay();

    let max = 0, logged = 0, total = 0, days = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(y, m, d);
      if (isFuture(date)) continue;
      days++;
      const v = state.map[keyOf(date)];
      if (v !== undefined) { logged++; total += v; if (v > max) max = v; }
    }

    let html = '<div class="grid grid-cols-7 gap-1.5">';
    DOW_SHORT.forEach(n => {
      html += `<div class="text-[10px] font-bold uppercase text-slate-400 text-center pb-1">${n}</div>`;
    });
    for (let i = 0; i < offset; i++) html += '<div></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(y, m, d);
      const k = keyOf(date);
      if (isFuture(date)) {
        html += `<div class="h-14 rounded-lg border border-slate-200/70 dark:border-slate-700/60 flex items-start justify-start p-1 text-[11px] text-slate-400">${d}</div>`;
        continue;
      }
      const v = state.map[k];
      const value = v !== undefined ? `<span class="text-[10px] font-semibold">${fmt(v, 1)} kWh</span>` : '';
      html += `<button type="button" data-date="${k}" class="heat-cell h-14 rounded-lg ${cellClass(v, max, date)} flex flex-col items-start justify-between p-1.5 text-[11px] font-bold text-left">
        <span>${d}</span>${value}
      </button>`;
    }
    html += '</div>';
    body.innerHTML = html;
    setStats(summaryStats(logged, days, total));
    setDetail('Click a day to see its details.');
  }

  // ---- Year view (12 months) ----
  function viewYear(body) {
    const y = state.year;
    const months = [];
    let max = 0, logged = 0, total = 0, days = 0;
    for (let m = 0; m < 12; m++) {
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      let mTotal = 0, mLogged = 0, mDays = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const date = new Date(y, m, d);
        if (isFuture(date)) continue;
        mDays++;
        const v = state.map[keyOf(date)];
        if (v !== undefined) { mLogged++; mTotal += v; }
      }
      months.push({ m, mTotal, mLogged, mDays, future: isFuture(new Date(y, m, 1)) });
      logged += mLogged; total += mTotal; days += mDays;
      if (mTotal > max) max = mTotal;
    }

    let html = '<div class="grid grid-cols-3 sm:grid-cols-4 gap-2">';
    months.forEach(x => {
      if (x.future) {
        html += `<div class="rounded-xl border border-slate-200/70 dark:border-slate-700/60 p-2.5 text-slate-400">
          <p class="text-xs font-bold">${MONTHS_SHORT[x.m]}</p><p class="text-[10px] mt-1">Upcoming</p></div>`;
        return;
      }
      const cls = x.mLogged > 0 ? `heat-l${levelFor(x.mTotal, max)}` : 'heat-missed';
      html += `<button type="button" data-month="${x.m}" class="heat-cell rounded-xl ${cls} p-2.5 text-left">
        <p class="text-xs font-bold">${MONTHS_SHORT[x.m]}</p>
        <p class="text-[11px] font-semibold mt-1">${fmt(x.mTotal, 1)} kWh</p>
        <p class="text-[10px] mt-0.5">${x.mLogged}/${x.mDays} days logged</p>
      </button>`;
    });
    html += '</div>';
    body.innerHTML = html;
    setStats(summaryStats(logged, days, total));
    setDetail('Click a month to open its calendar.');
  }

  // ---- Rendering ----
  function updateNav() {
    const label = document.getElementById('cal-label');
    const nav = document.getElementById('cal-nav');
    if (nav) nav.classList.toggle('hidden', state.view === 'heatmap');
    if (!label) return;
    if (state.view === 'month') label.textContent = `${MONTHS[state.month]} ${state.year}`;
    else if (state.view === 'year') label.textContent = `${state.year}`;
    else label.textContent = 'Last 17 weeks';
  }

  function render() {
    const body = document.getElementById('cal-body');
    if (!body) return;
    document.querySelectorAll('[data-cal-view]').forEach(b => {
      b.classList.toggle('cal-tab-on', b.dataset.calView === state.view);
    });
    updateNav();
    if (state.view === 'heatmap') viewHeatmap(body);
    else if (state.view === 'month') viewMonth(body);
    else viewYear(body);
    setLegend();
  }

  function shift(step) {
    if (state.view === 'month') {
      const d = new Date(state.year, state.month + step, 1);
      state.year = d.getFullYear();
      state.month = d.getMonth();
    } else if (state.view === 'year') {
      state.year += step;
    }
    render();
  }

  // Wire the controls once
  // Detail for a logged day: total kWh plus which appliances were logged that day
  function loggedDetail(k, label, v) {
    let html = `<b class="text-slate-800 dark:text-white">${label}</b><br>Logged: ${fmt(v, 2)} kWh, estimated ₱${fmt(v * rate())}`;
    const items = state.byDay[k] || [];
    if (items.length) {
      html += '<ul class="mt-1.5 space-y-0.5">' + items
        .slice().sort((a, b) => b.kwh - a.kwh)
        .map(i => `<li class="flex justify-between gap-3"><span class="truncate">${String(i.name).replace(/</g, '&lt;')} <span class="opacity-60">(${fmt(i.hours, 1)} h)</span></span><span class="font-semibold">${fmt(i.kwh, 2)} kWh</span></li>`)
        .join('') + '</ul>';
    }
    return html;
  }

  function wire() {
    if (state.wired) return;
    state.wired = true;

    document.querySelectorAll('[data-cal-view]').forEach(b => {
      b.addEventListener('click', () => {
        state.view = b.dataset.calView;
        render();
      });
    });

    const prev = document.getElementById('cal-prev');
    const next = document.getElementById('cal-next');
    if (prev) prev.addEventListener('click', () => shift(-1));
    if (next) next.addEventListener('click', () => shift(1));

    const body = document.getElementById('cal-body');
    if (body) {
      body.addEventListener('click', e => {
        const cell = e.target.closest('button');
        if (!cell) return;

        // Year view: open that month
        if (cell.dataset.month !== undefined) {
          state.view = 'month';
          state.month = parseInt(cell.dataset.month, 10);
          render();
          return;
        }

        // Day cell: show its details
        if (cell.dataset.date) {
          body.querySelectorAll('.heat-cell').forEach(b => b.classList.remove('heat-sel'));
          cell.classList.add('heat-sel');
          const k = cell.dataset.date;
          const [y, m, d] = k.split('-').map(Number);
          const label = `${MONTHS_SHORT[m - 1]} ${d}, ${y}`;
          const v = state.map[k];
          if (v !== undefined) {
            setDetail(loggedDetail(k, label, v));
          } else {
            const status = dayStatus(new Date(y, m - 1, d));
            const note = status === 'warn-y' ? '⚠️ Missed: no usage was logged for this day.'
              : status === 'warn-r' ? `🔴 Missed: no usage logged, part of a ${gapLength(new Date(y, m - 1, d))}-day gap in a row.`
              : status === 'today' ? 'Nothing logged yet today. You can still log it.'
              : 'No usage logged for this day.';
            setDetail(`<b class="text-slate-800 dark:text-white">${label}</b><br>${note}`);
          }
        }
      });
    }
  }

  // ---- Entry point ----
  window.renderConsumptionInsights = function (logs, goalKwh) {
    try {
      state.today = todayLocal();
      state.map = buildDailyMap(logs);
      const keys = Object.keys(state.map).sort();
      state.first = keys.length ? (([y, m, d]) => new Date(y, m - 1, d))(keys[0].split('-').map(Number)) : null;
      if (!state.year) {
        state.year = state.today.getFullYear();
        state.month = state.today.getMonth();
      }
      wire();
      render();
    } catch (err) {
      console.error('Logging calendar failed:', err);
    }
  };
})();