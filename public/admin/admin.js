// SmartWattch Admin Console — shared helpers (auth, API, header/nav, theme, modals, toasts)
(function () {
  const TOKEN_KEY = 'smartwattch_admin_token';
  const THEME_KEY = 'smartwattch_admin_theme';

  const ICON = {
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    user: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>',
    medal: '<circle cx="12" cy="8" r="6"/><path d="M15.5 13.5 17 22l-5-3-5 3 1.5-8.5"/>',
    bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
    warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    chev: '<path d="m9 18 6-6-6-6"/>',
    arrow: '<path d="M7 17 17 7M8 7h9v9"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    cam: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10Z"/><path d="M2 21c0-3 1.9-5.4 5-6"/>'
  };

  function svg(name, size = 18, extra = '') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${ICON[name] || ''}</svg>`;
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso) {
    if (!iso) return '—';
    const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    return `${MON[m - 1]} ${d}, ${y}`;
  }
  function fmtShort(iso) {
    if (!iso) return '—';
    const [, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    return `${MON[m - 1]} ${d}`;
  }
  function fmtTs(ts) {
    if (!ts) return '—';
    return `${fmtDate(ts)} · ${String(ts).slice(11, 16)}`;
  }
  function fmtPeriod(start, end) {
    return end ? `${fmtDate(start)} – ${fmtDate(end)}` : `${fmtDate(start)} onward`;
  }
  function peso(n, dp = 2) {
    return '₱' + Number(n || 0).toFixed(dp);
  }
  function num(n) {
    return Number(n || 0).toLocaleString('en-US');
  }
  function todayManila() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  }
  function initials(name) {
    return String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'AD';
  }

  function token() {
    return localStorage.getItem(TOKEN_KEY);
  }

  function goLogin() {
    localStorage.removeItem(TOKEN_KEY);
    window.location.href = 'login.html';
  }

  function syncAdminPasswordValidation() {
    const current = document.getElementById('p1');
    const next = document.getElementById('p2');
    const confirm = document.getElementById('p3');
    const save = document.getElementById('passSave');
    if (!current || !next || !confirm || !save) return;
    const password = next.value;
    const valid = password.length >= 8
      && /[A-Z]/.test(password)
      && /[a-z]/.test(password)
      && /\d/.test(password)
      && /[^A-Za-z0-9]/.test(password);
    save.disabled = !current.value || !valid || password !== confirm.value;
  }

  document.addEventListener('input', (event) => {
    if (['p1', 'p2', 'p3'].includes(event.target.id)) setTimeout(syncAdminPasswordValidation, 0);
  });

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    const method = opts.method || 'GET';
    const requestPath = path === '/rates/overview' ? '/rates' : path;
    let res;
    try {
      res = await fetch('/api/admin' + requestPath, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      });
    } catch (e) {
      throw new Error('Unable to reach the SmartWattch API. Check that the server is running.');
    }

    const data = await res.json();
    if ((res.status === 401 || res.status === 403) && !opts.noRedirect) {
      goLogin();
      throw new Error(data.error || 'Please sign in again.');
    }
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed (' + res.status + ')');
      err.data = data;
      err.status = res.status;
      throw err;
    }
    data.__status = res.status;
        if (!(res.headers.get('content-type') || '').includes('application/json')) {
      throw new Error(res.status === 404
        ? 'That API route does not exist (404). Replace server.js with the updated one and restart the server.'
        : 'The SmartWattch API returned an invalid response (HTTP ' + res.status + ').');
    }
    return data;
  }

  // ---- Theme ----
  const SUN_ICON = '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 2a1 1 0 011 1v1a1 1 0 11-2 0V3a1 1 0 011-1zm4 8a4 4 0 11-8 0 4 4 0 018 0zm-.464 4.95l.707.707a1 1 0 001.414-1.414l-.707-.707a1 1 0 00-1.414 1.414zm2.12-10.607a1 1 0 010 1.414l-.706.707a1 1 0 11-1.414-1.414l.707-.707a1 1 0 011.414 0zM17 11a1 1 0 100-2h-1a1 1 0 100 2h1zm-5 4a1 1 0 011 1v1a1 1 0 11-2 0v-1a1 1 0 011-1zM5.05 6.464A1 1 0 106.465 5.05l-.708-.707a1 1 0 00-1.414 1.414l.707.707zm1.414 8.486l-.707.707a1 1 0 01-1.414-1.414l.707-.707a1 1 0 011.414 1.414zM4 11a1 1 0 100-2H3a1 1 0 000 2h1z" clip-rule="evenodd"/></svg>';
  const MOON_ICON = '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M17.293 13.293A8 8 0 016.707 2.707a8.001 8.001 0 1010.586 10.586z"/></svg>';

  function applyTheme(root) {
    const light = (localStorage.getItem(THEME_KEY) || 'light') === 'light';
    document.documentElement.classList.toggle('admin-light-first-paint', light);
    root.classList.toggle('light', light);
    document.body.classList.toggle('light-bg', light);
    const b = document.getElementById('themeBtn');
    if (b) {
      b.classList.toggle('is-dark', !light);
      b.innerHTML = `<span class="theme-switch-knob">${light ? SUN_ICON : MOON_ICON}</span>`;
    }
  }
  function toggleTheme(root) {
    const light = (localStorage.getItem(THEME_KEY) || 'light') === 'light';
    localStorage.setItem(THEME_KEY, light ? 'dark' : 'light');
    applyTheme(root);
  }

  // ---- Toast ----
  let toastTimer;
  function toast(msg, bad = false) {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      document.getElementById('app').appendChild(el);
    }
    el.className = 'toast' + (bad ? ' bad' : '');
    el.innerHTML = svg(bad ? 'warn' : 'check') + '<span>' + esc(msg) + '</span>';
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 5200 : 3400);
  }

  // ---- Modal ----
  function openModal(html, { onClose } = {}) {
    closeModal();
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.id = 'scrim';
    scrim.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) closeModal(); });
    scrim._onClose = onClose;
    document.getElementById('app').appendChild(scrim);
    const first = scrim.querySelector('input, textarea, select');
    if (first) first.focus();
    return scrim.querySelector('.modal');
  }
  function closeModal() {
    const s = document.getElementById('scrim');
    if (s) {
      if (s._onClose) s._onClose();
      s.remove();
    }
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  function confirmSignOut() {
    const m = openModal(`
      <h2>Sign out?</h2>
      <p class="sub">You’ll be returned to the admin sign-in page. Any unsaved changes on this screen will be lost.</p>
      <div class="mact">
        <button class="btn ghost" data-x>Stay signed in</button>
        <button class="btn" data-out>Sign out</button>
      </div>`);
    m.querySelector('[data-x]').onclick = closeModal;
    m.querySelector('[data-out]').onclick = async () => {
      try { await api('/auth/logout', { method: 'POST', noRedirect: true }); } catch (e) {}
      try { sessionStorage.setItem('smartwattch_admin_signed_out', '1'); } catch (e) {} // login page confirms it
      goLogin();
    };
  }

  // ---- Shell (header + side nav) ----
  const NAV = [
    ['dashboard', 'index.html', 'grid', 'Dashboard'],
    ['users', 'users.html', 'users', 'User Management'],
    ['achievements', 'achievements.html', 'medal', 'Achievements'],
    ['rates', 'rates.html', 'bolt', 'Rate Management'],
    ['audit', 'audit.html', 'doc', 'Audit Logs']
  ];

  /**
   * Builds the header (and side nav unless profile mode), checks the session,
   * and resolves with the signed-in admin.
   */
  async function initShell(active, { profileMode = false } = {}) {
    const root = document.getElementById('app');
    if (!token()) { goLogin(); return new Promise(() => {}); }
    applyTheme(root);

    const top = document.getElementById('top');
    top.innerHTML = `
      <a class="brand" href="index.html" aria-label="SmartWattch admin home"><img src="../IMG/logo.png" alt="">SmartWattch</a>
      <span class="adm">ADMIN</span>
      <span class="sp"></span>
      ${profileMode ? '' : '<a class="pill" id="ratePill" href="rates.html" title="View rate details"><span class="dot"></span><span>Rate: …</span><svg class="pill-info" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path stroke-linecap="round" d="M12 11v5M12 8h.01"/></svg></a>'}
      <button class="theme-switch" id="themeBtn" type="button" aria-label="Toggle light or dark mode"></button>
      ${profileMode
        ? '<a class="btn" href="index.html">← Dashboard</a>'
        : '<a class="me" href="profile.html" aria-label="Your profile"><span class="av" id="meAv">··</span><span id="meName">…</span></a>'}
      <button class="signout-btn" id="outBtn" type="button" aria-label="Sign out">${svg('out')}</button>`;
    applyTheme(root);
    document.getElementById('themeBtn').onclick = () => toggleTheme(root);
    // Uses signout.js when it's loaded; falls back to the built-in dialog below
    document.getElementById('outBtn').onclick = () => (window.swAdminSignOut || confirmSignOut)();

    const nav = document.getElementById('nav');
    if (nav) {
      nav.innerHTML = NAV.map(([k, href, ic, label]) =>
        `<a href="${href}" class="${k === active ? 'on' : ''}" ${k === active ? 'aria-current="page"' : ''}>${svg(ic)}${label}</a>`).join('');
    }

    const me = await api('/me');
    if (!profileMode) setMe(me);

    if (!profileMode) {
      fetch('/api/rates/current').then((r) => r.json()).catch(() => ({ rate_per_kwh: 11.95 })).then((r) => {
        const p = document.getElementById('ratePill');
        if (p && r && r.rate_per_kwh) p.innerHTML = `<span class="dot"></span><span>Rate: ${peso(r.rate_per_kwh)}/kWh</span><svg class="pill-info" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path stroke-linecap="round" d="M12 11v5M12 8h.01"/></svg>`;
      }).catch(() => {});
    }
    return me;
  }

  function setMe(me) {
    const av = document.getElementById('meAv');
    const nm = document.getElementById('meName');
    if (av) av.innerHTML = me.profilePic ? `<img src="${esc(me.profilePic)}" alt="">` : esc(initials(me.displayName));
    if (nm) nm.textContent = me.displayName;
  }

  // Disable a button while an async action runs
  async function busy(btn, label, fn) {
    const old = btn.innerHTML;
    btn.disabled = true;
    if (label) btn.textContent = label;
    try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = old; }
  }

  // Shrinks a photo to a 256×256 center-cropped JPEG (a few KB) before saving it
  function resizeImage(file, size = 256) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const c = document.createElement('canvas');
        c.width = size; c.height = size;
        c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a supported image. Use JPG, PNG, GIF or WebP.')); };
      img.src = url;
    });
  }
  
 // Makes any element with data-sort="key" a clickable sort header.
  function sortable(root, st, reload) {
    root.querySelectorAll('[data-sort]').forEach((th) => {
      const key = th.dataset.sort;
      if (!th.dataset.label) th.dataset.label = th.textContent.trim();
      const active = st.sort === key;
      th.textContent = th.dataset.label + (active ? (st.dir === 'asc' ? ' ▲' : ' ▼') : '');
      th.style.cursor = 'pointer';
      th.style.userSelect = 'none';
      th.tabIndex = 0;
      th.setAttribute('role', 'button');
      th.setAttribute('aria-sort', active ? (st.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      const go = () => {
        if (st.sort === key) st.dir = st.dir === 'asc' ? 'desc' : 'asc';
        else { st.sort = key; st.dir = 'asc'; }
        st.page = 0;
        reload();
      };
      th.onclick = go;
      th.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    });
  }

  window.SW = { sortable, api, resizeImage, esc, svg, fmtDate, fmtShort, fmtTs, fmtPeriod, peso, num, todayManila, initials, initShell, setMe, toast, openModal, closeModal, busy, applyTheme, toggleTheme, TOKEN_KEY, THEME_KEY };
})();