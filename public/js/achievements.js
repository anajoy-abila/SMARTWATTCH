/**
 * SmartWattch — User Achievements card (Achievements tab)
 * Playful badge cards: large badge art, status pill, progress bar and a summary strip.
 * Badge icon can be an image path (e.g. IMG/badges/badge-123.png) or plain text/emoji.
 * Depends on showToast() from js/app.js (optional).
 */
(function () {
  const SEEN_KEY = 'smartwattch_achievements_seen';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // True when the icon value points to an image file instead of plain text/emoji
  function isImageIcon(value) {
    return /^(https?:\/\/|\/|IMG\/|img\/).*\.(png|jpe?g|svg|webp|gif)$/i.test(String(value || '').trim());
  }

  function badgeArt(a) {
    const dim = a.earned ? '' : 'grayscale opacity-45';
    if (isImageIcon(a.icon)) {
      return `<img src="${esc(a.icon)}" alt="" class="w-16 h-16 object-contain ${dim}">`;
    }
    return `<span class="text-4xl leading-none ${dim}" aria-hidden="true">${esc(a.icon)}</span>`;
  }

  function formatDate(value) {
    if (!value) return '';
    const d = new Date(value);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function statusPill(a) {
    if (a.earned) {
      return '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-brand-forest text-white shadow-sm">✓ Earned</span>';
    }
    if (!a.supported) {
      return '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-amber-500/15 text-amber-700 dark:text-amber-400">Coming soon</span>';
    }
    return '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-slate-500/10 text-slate-500 dark:text-slate-400">Locked</span>';
  }

  // Summary strip across the top of the grid
  function summaryHtml(data) {
    const pct = data.total ? Math.round((data.earnedCount / data.total) * 100) : 0;
    return `
      <div class="col-span-full rounded-3xl p-4 sm:p-5 bg-gradient-to-br from-brand-cream/60 to-brand-lime/25 dark:from-brand-forest/30 dark:to-brand-pine/40 border border-brand-matcha/30 flex flex-col sm:flex-row sm:items-center gap-4">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-12 h-12 rounded-2xl bg-white dark:bg-black/30 shadow-sm flex items-center justify-center text-2xl" aria-hidden="true">🏆</div>
          <div class="min-w-0">
            <p class="text-sm font-extrabold text-slate-800 dark:text-white">Badge collection</p>
            <p class="text-[11px] font-semibold text-slate-600 dark:text-slate-300">${data.earnedCount} of ${data.total} unlocked</p>
          </div>
        </div>
        <div class="flex-1 min-w-[140px]">
          <div class="w-full bg-white/70 dark:bg-black/30 h-3 rounded-full overflow-hidden">
            <div class="bg-gradient-to-r from-brand-forest to-brand-matcha h-full rounded-full transition-all duration-700" style="width:${pct}%"></div>
          </div>
        </div>
        <span class="self-start sm:self-auto px-3 py-1 rounded-full text-xs font-extrabold bg-brand-forest text-white whitespace-nowrap">${pct}%</span>
      </div>`;
  }

  function cardHtml(a) {
    const ring = a.earned
      ? 'ring-4 ring-brand-lime/50 bg-brand-cream/40 dark:bg-brand-forest/25'
      : 'bg-slate-100/70 dark:bg-slate-800/50';
    const tone = a.earned
      ? 'bg-white dark:bg-slate-900/60 border-brand-matcha/40 shadow-md shadow-brand-forest/10'
      : 'bg-white/60 dark:bg-slate-900/40 border-slate-200/70 dark:border-slate-700/60';
    const barColor = a.earned
      ? 'bg-gradient-to-r from-brand-forest to-brand-matcha'
      : 'bg-gradient-to-r from-slate-300 to-slate-400 dark:from-slate-600 dark:to-slate-500';
    const earnedOn = a.earned && formatDate(a.awardedAt)
      ? `<p class="text-[10px] font-semibold text-brand-pine dark:text-brand-lime">Earned ${esc(formatDate(a.awardedAt))}</p>`
      : '';

    return `
      <article class="relative rounded-3xl border p-4 pt-3 flex flex-col items-center text-center gap-2.5 transition hover:-translate-y-0.5 ${tone}">
        <div class="self-end">${statusPill(a)}</div>
        <div class="w-24 h-24 rounded-full flex items-center justify-center ${ring}">${badgeArt(a)}</div>
        <div class="min-w-0">
          <p class="text-sm font-extrabold text-slate-800 dark:text-white leading-tight">${esc(a.title)}</p>
          <p class="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">${esc(a.description)}</p>
        </div>
        <div class="w-full mt-auto">
          <div class="w-full bg-slate-200/70 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
            <div class="${barColor} h-full rounded-full transition-all duration-700" style="width:${a.progress}%"></div>
          </div>
          <p class="mt-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">${esc(a.label)}</p>
          ${earnedOn}
        </div>
      </article>`;
  }

  function renderCard(data) {
    const box = document.getElementById('achievements-container');
    const count = document.getElementById('achievements-count');
    if (!box) return;
    if (count) count.textContent = `${data.earnedCount} / ${data.total} earned`;

    if (!data.items.length) {
      box.innerHTML = '<p class="col-span-full text-xs text-slate-400 text-center py-6">No achievements are available yet.</p>';
      return;
    }

    box.innerHTML = summaryHtml(data) + data.items.map(cardHtml).join('');
  }

  // Toast for badges that were not yet seen on this device
  function notifyNew(data) {
    let seen;
    try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch (e) { seen = null; }
    const earnedIds = data.items.filter(i => i.earned).map(i => i.id);
    if (Array.isArray(seen)) {
      data.items.filter(i => i.earned && !seen.includes(i.id)).forEach(i => {
        if (typeof showToast === 'function') showToast(`🏆 Achievement unlocked: ${i.title}`, 'success', 4500);
      });
    }
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(earnedIds)); } catch (e) {}
  }

  window.loadUserAchievements = async function () {
    const token = localStorage.getItem('smartwattch_token');
    if (!token) return;
    try {
      const res = await fetch('/api/user/achievements', { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load achievements.');
      renderCard(data);
      notifyNew(data);
    } catch (err) {
      const box = document.getElementById('achievements-container');
      if (box) box.innerHTML = `<p class="col-span-full text-xs text-rose-500 text-center py-6">${esc(err.message)}</p>`;
    }
  };

  document.addEventListener('DOMContentLoaded', () => window.loadUserAchievements());
})();