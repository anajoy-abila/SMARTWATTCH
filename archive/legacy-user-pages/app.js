/**
 * SmartWattch — Application Controller
 */

const API_BASE = '/api';

// When the pages are opened without the Node server (e.g. Live Server), /api calls come back as
// HTML 404s or fail. Instead of bouncing to login, the pages stay open with empty data.
function swNoBackend() { const e = new Error('Could not save right now. Please try again later.'); e.noBackend = true; return e; }
async function swFetchJson(url, options) {
  let res;
  try { res = await fetch(url, options); } catch (e) { throw swNoBackend(); }
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw swNoBackend();
  return { res, data: await res.json() };
}

let currentRate = { rate_per_kwh: 11.95, source: 'Meralco' };
let currentUser = { username: 'User', streak: 1, dailyLimitKwh: 10, monthlyGoalKwh: 200, profilePic: null };
let appliances = [];
let usageLogs = [];
let pendingLogSubmission = null;
let auditTargetLog = null;
let pendingArchiveId = null;

// Floating in-app toast notification
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  const bg = type === 'success' ? 'bg-[#336a29]' : 'bg-rose-600';
  const icon = type === 'success' ? '✓' : '✕';

  toast.className = `${bg} text-white text-xs font-bold px-4 py-3 rounded-2xl shadow-xl flex items-center gap-2.5 transition-all transform duration-300 pointer-events-auto opacity-0 translate-y-2 border border-white/20`;
  toast.innerHTML = `<span>${icon}</span><span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.remove('opacity-0', 'translate-y-2');
  }, 10);

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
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

  let res, data;
  try {
    ({ res, data } = await swFetchJson(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : null
    }));
  } catch (err) {
    throw err;
  }

  if (res.status === 401 || res.status === 403) {
    localStorage.removeItem('smartwattch_token');
    localStorage.removeItem('smartwattch_user');
    window.location.href = 'login.html';
    return null;
  }

  if (!res.ok) throw new Error(data.error || 'Server error');
  return data;
}

function getTodayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

// Dark Mode Slider Controller
function initTheme() {
  const saved = localStorage.getItem('smartwattch_theme') || 'dark'; // dark by default, like the admin console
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
    } else {
      renderEnergyTips([]); // no data yet (e.g. preview mode without backend)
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
  document.getElementById('proj-kwh').innerText = parseFloat(summary.projectedKwh || 0).toFixed(2);
  document.getElementById('goal-kwh').innerText = parseFloat(goalKwh).toFixed(2);

  const projPct = Math.min((summary.projectedKwh / goalKwh) * 100, 100);
  document.getElementById('bar-proj').style.width = `${projPct}%`;

  renderBreakdown(summary.breakdown, summary.monthKwh);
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

function renderBreakdown(breakdown, monthKwh) {
  const container = document.getElementById('breakdown-container');
  if (!container) return;

  if (!breakdown || breakdown.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">No usage logged yet this month.</p>';
    return;
  }

  const baseKwh = monthKwh || 1;
  container.innerHTML = breakdown.map(item => {
    const kwh = parseFloat(item.kwh);
    const pct = ((kwh / baseKwh) * 100).toFixed(0);
    return `
      <div>
        <div class="flex justify-between text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
          <span>${escapeHtml(item.name)}</span>
          <span class="text-[#498428] dark:text-[#c1d95c]">${kwh.toFixed(2)} kWh (${pct}%)</span>
        </div>
        <div class="w-full bg-slate-200/60 dark:bg-slate-800 h-2 rounded-full overflow-hidden">
          <div class="bg-[#498428] dark:bg-[#c1d95c] h-full rounded-full" style="width:${pct}%;"></div>
        </div>
      </div>
    `;
  }).join('');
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
      item.className = 'p-3 rounded-2xl bg-black/[0.02] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between cursor-default glass-interactive';
      item.innerHTML = `
        <div class="flex items-center gap-3">
          <div class="w-8 h-8 rounded-xl bg-white dark:bg-black/30 flex items-center justify-center border border-black/[0.06] dark:border-white/[0.08] shadow-sm">
            ${getCategoryIcon(a.category)}
          </div>
          <div>
            <p class="text-xs font-bold text-slate-800 dark:text-slate-100">${escapeHtml(a.name)}</p>
            <p class="text-[10px] text-slate-400 font-semibold">${a.category} &bull; ${parseFloat(a.wattage).toFixed(1)} W</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <button onclick="openLogForAppliance(${a.id})" class="text-[11px] font-bold text-[#498428] dark:text-[#c1d95c] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] px-2 py-1 rounded-lg">Log</button>
          <button onclick="confirmArchiveModal(${a.id}, '${escapeHtml(a.name)}')" class="text-[11px] text-slate-400 hover:text-rose-500 p-1 rounded-lg" title="Archive">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
          </button>
        </div>
      `;
      list.appendChild(item);
    }
  });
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
        <td class="p-3.5 font-semibold text-slate-600 dark:text-slate-300">${l.usage_date ? l.usage_date.substring(0, 10) : ''}</td>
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
  // Sign-out confirmation is bound by signout.js.

  // Modal Closers
  document.querySelectorAll('.btn-close-modal').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.fixed.inset-0').forEach(m => m.classList.add('hidden'));
    });
  });

  document.getElementById('btn-open-appliance-modal').addEventListener('click', () => {
    document.getElementById('form-appliance').reset();
    document.getElementById('appliance-error').classList.add('hidden');
    document.getElementById('modal-appliance').classList.remove('hidden');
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
    btn.disabled = true;
    btn.innerText = 'Saving...';

    try {
      await apiRequest('/appliances', 'POST', { name, category, wattage });
      document.getElementById('modal-appliance').classList.add('hidden');
      document.getElementById('form-appliance').reset();
      await loadAllData();
      showToast('Appliance saved successfully!');
    } catch (err) {
      if (/wattage/i.test(err.message)) {
        applianceError.textContent = err.message;
        applianceError.classList.remove('hidden');
      } else {
        showToast(err.message, 'error');
      }
    } finally {
      btn.disabled = false;
      btn.innerText = 'Save Appliance';
    }
  });

  // Log Daily Usage Form -> Review Calculation
  document.getElementById('form-log-usage').addEventListener('submit', (e) => {
    e.preventDefault();
    const date = document.getElementById('log-date').value;
    const applianceId = parseInt(document.getElementById('log-appliance').value);
    const hours = parseFloat(document.getElementById('log-hours').value);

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
        await apiRequest(`/usage/${auditTargetLog.id}/correct`, 'PUT', { newHours, reason });
      }
      document.getElementById('modal-audit').classList.add('hidden');
      await loadAllData();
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
      showToast(res.message);
    } catch (err) {
      showToast(err.message || 'No records from yesterday to copy', 'error');
    }
  };
  document.querySelectorAll('[data-copy-yesterday]').forEach(button => button.addEventListener('click', copyYesterdayUsage));
}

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
window.confirmArchiveModal = function(id, name) {
  pendingArchiveId = id;
  const nameEl = document.getElementById('archive-app-name');
  if (nameEl) nameEl.innerText = `"${name}"`;
  document.getElementById('modal-confirm-archive').classList.remove('hidden');
};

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
    document.getElementById('audit-hours').value = log ? log.hours_used : 0;
  }
  modal.classList.remove('hidden');
};

function escapeHtml(str) {
  return str ? String(str).replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])) : '';
}