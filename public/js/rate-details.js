// SmartWattch — Rate details panel for the user pages.
// Load it on any user page whose header has the rate badge:  <script src="js/rate-details.js"></script>
// Clicking the button with id="btn-rate-details" opens a panel showing the current
// Meralco rate, its status, source, effective date, and recent rate history.
(function () {
  const TZ = 'Asia/Manila';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function peso(value) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? '₱' + n.toFixed(2) : '—';
  }

  function fmtDate(value, withTime) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    const opts = { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric' };
    if (withTime) Object.assign(opts, { hour: 'numeric', minute: '2-digit' });
    return new Intl.DateTimeFormat('en-PH', opts).format(d);
  }

  function fmtMonth(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('en-PH', { timeZone: TZ, year: 'numeric', month: 'long' }).format(d);
  }

  function statusChip(rate) {
    return Number(rate.is_provisional) === 1
      ? '<span class="inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">Provisional</span>'
      : '<span class="inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">Active</span>';
  }

  function historyChip(rate) {
    if (Number(rate.is_active) === 1) return statusChip(rate);
    return '<span class="inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">Past</span>';
  }

  function row(label, value) {
    return '<div class="flex items-start justify-between gap-4 py-2.5 border-b border-black/[0.06] dark:border-white/[0.08] last:border-0">' +
      '<span class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">' + esc(label) + '</span>' +
      '<span class="text-sm font-semibold text-slate-800 dark:text-slate-100 text-right">' + value + '</span>' +
    '</div>';
  }

  function historyTable(history) {
    if (!history || !history.length) {
      return '<p class="text-xs text-slate-500 dark:text-slate-400">No rate history yet.</p>';
    }
    const rows = history.map((r, i) => {
      const prev = history[i + 1];
      let change = '<span class="text-slate-400">—</span>';
      if (prev) {
        const diff = parseFloat(r.rate_per_kwh) - parseFloat(prev.rate_per_kwh);
        if (Math.abs(diff) >= 0.005) {
          change = diff > 0
            ? '<span class="text-rose-600 dark:text-rose-400 font-bold">▲ ' + peso(diff) + '</span>'
            : '<span class="text-emerald-600 dark:text-emerald-400 font-bold">▼ ' + peso(Math.abs(diff)) + '</span>';
        } else {
          change = '<span class="text-slate-400">No change</span>';
        }
      }
      return '<tr class="border-b border-black/[0.06] dark:border-white/[0.08] last:border-0">' +
        '<td class="py-2 pr-3 font-semibold text-slate-700 dark:text-slate-200">' + esc(fmtMonth(r.effective_start)) + '</td>' +
        '<td class="py-2 pr-3 font-bold text-slate-800 dark:text-white">' + peso(r.rate_per_kwh) + '</td>' +
        '<td class="py-2 pr-3">' + change + '</td>' +
        '<td class="py-2">' + historyChip(r) + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="overflow-x-auto"><table class="w-full text-xs text-left">' +
      '<thead><tr class="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">' +
        '<th class="pb-2 pr-3 font-bold">Month</th><th class="pb-2 pr-3 font-bold">Rate/kWh</th>' +
        '<th class="pb-2 pr-3 font-bold">Change</th><th class="pb-2 font-bold">Status</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  async function fetchJson(url, auth) {
    const headers = {};
    const token = localStorage.getItem('smartwattch_token');
    if (auth && token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function close() {
    const bg = document.getElementById('sw-rate-details');
    if (bg) bg.remove();
    document.removeEventListener('keydown', onKey);
    const btn = document.getElementById('btn-rate-details');
    if (btn) btn.focus();
  }

  function onKey(e) { if (e.key === 'Escape') close(); }

  function render(body, rate, history) {
    const value = parseFloat(rate.rate_per_kwh);
    const example = Number.isFinite(value) ? peso(10 * value) : '—';
    const provisional = Number(rate.is_provisional) === 1;

    body.innerHTML =
      '<div class="text-center pb-5 border-b border-black/[0.06] dark:border-white/[0.08]">' +
        '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Current Meralco rate</p>' +
        '<p class="text-4xl font-extrabold text-brand-pine dark:text-brand-lime mt-1">' + peso(rate.rate_per_kwh) +
          '<span class="text-sm font-bold text-slate-500 dark:text-slate-400"> / kWh</span></p>' +
        '<div class="mt-2">' + statusChip(rate) + '</div>' +
        (provisional
          ? '<p class="text-[11px] text-amber-700 dark:text-amber-300 mt-3">This rate is provisional. Meralco has not yet published the new month’s rate, so the latest available rate is being used.</p>'
          : '') +
      '</div>' +
      '<div class="py-2">' +
        row('Rate basis', esc(rate.rate_basis || 'Overall Residential Reference Rate')) +
        row('Source', esc(rate.source || 'Meralco')) +
        row('Billing month', esc(fmtMonth(rate.effective_start))) +
        row('Effective since', esc(fmtDate(rate.effective_start))) +
        row('Last updated', esc(fmtDate(rate.retrieved_at, true))) +
      '</div>' +
      '<div class="rounded-2xl bg-[#edf5ec] dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/60 p-3.5 text-xs text-slate-700 dark:text-slate-200">' +
        '<p class="font-bold text-brand-pine dark:text-brand-lime mb-1">How your cost is estimated</p>' +
        '<p>Estimated cost = kWh used × current rate.<br>Example: 10 kWh × ' + peso(rate.rate_per_kwh) + ' = <b>' + example + '</b></p>' +
      '</div>' +
      '<div class="pt-5">' +
        '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Rate history</p>' +
        historyTable(history) +
      '</div>';
  }

  window.swOpenRateDetails = async function () {
    if (document.getElementById('sw-rate-details')) return;

    const bg = document.createElement('div');
    bg.id = 'sw-rate-details';
    bg.className = 'fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-50 flex items-center justify-center p-4';
    bg.innerHTML =
      '<div class="apple-glass user-modal max-w-lg w-full p-6 shadow-2xl max-h-[90vh] overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="rate-details-title">' +
        '<div class="flex items-center justify-between mb-4">' +
          '<h3 id="rate-details-title" class="text-lg font-extrabold text-slate-800 dark:text-white">Rate Details</h3>' +
          '<button type="button" data-close class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white transition" aria-label="Close">' +
            '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-width="2" d="M6 6l12 12M18 6L6 18"></path></svg>' +
          '</button>' +
        '</div>' +
        '<div data-body><p class="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">Loading rate details…</p></div>' +
      '</div>';

    bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
    bg.querySelector('[data-close]').addEventListener('click', close);
    document.body.appendChild(bg);
    document.addEventListener('keydown', onKey);
    bg.querySelector('[data-close]').focus();

    const body = bg.querySelector('[data-body]');
    try {
      const [rate, history] = await Promise.all([
        fetchJson('/api/rates/current', false),
        fetchJson('/api/rates/history', true).catch(() => [])
      ]);
      if (!document.body.contains(bg)) return;
      render(body, rate || {}, Array.isArray(history) ? history : []);
    } catch (err) {
      body.innerHTML = '<p class="text-sm text-rose-600 dark:text-rose-400 py-8 text-center">Unable to load rate details. Please make sure the SmartWattch server is running, then try again.</p>';
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('btn-rate-details');
    if (btn) btn.addEventListener('click', (e) => { e.preventDefault(); window.swOpenRateDetails(); });
  });
})();