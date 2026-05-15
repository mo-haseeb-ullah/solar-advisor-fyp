/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — APP BOOTSTRAP
   Loaded immediately after model.js on every page.
   Handles: theme init, shared utilities (toast, formatters,
   escHtml), and the global toggleTheme() / showToast() APIs
   that components and controllers call by name.
   ═══════════════════════════════════════════════════════════ */
'use strict';

/* ── 1. Theme: apply before first paint (prevents flash) ─── */
(function applyTheme() {
  const t = SA.UserModel.getTheme();
  if (t === 'dark') {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
})();


/* ════════════════════════════════════════════
   SAApp  — shared application utilities
   ════════════════════════════════════════════ */
const SAApp = {

  /* ── Formatters ─────────────────────────── */

  /** Escape HTML to prevent XSS in innerHTML */
  escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  /** Fixed-decimal formatter */
  fmt(n, dec = 1) {
    return Number(n).toFixed(dec);
  },

  /** Pakistani Rupees compact formatter */
  fmtRs(n) {
    n = Number(n);
    if (n >= 1_000_000) return 'Rs. ' + (n / 1_000_000).toFixed(1) + 'M';
    if (n >= 1_000)     return 'Rs. ' + Math.round(n / 1_000) + 'K';
    return 'Rs. ' + Math.round(n).toLocaleString();
  },


  /* ── Toast ──────────────────────────────── */

  _toastTimer: null,

  /**
   * showToast(message, type)
   * type: 'success' | 'error' | 'info'
   */
  showToast(msg, type = 'success') {
    clearTimeout(this._toastTimer);
    let t = document.getElementById('sa-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'sa-toast';
      document.body.appendChild(t);
    }

    const ICONS = {
      success: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>',
      error:   '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"/>',
      info:    '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>',
    };

    t.className = `sa-toast sa-toast--${type}`;
    t.innerHTML = `
      <svg class="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        ${ICONS[type] || ICONS.info}
      </svg>
      <span>${this.escHtml(msg)}</span>`;

    // Trigger reflow so transition fires even on re-show
    void t.offsetWidth;
    t.classList.add('sa-toast--show');

    this._toastTimer = setTimeout(() => t.classList.remove('sa-toast--show'), 3200);
  },


  /* ── Theme ──────────────────────────────── */

  toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    SA.UserModel.setTheme(isDark ? 'dark' : 'light');
    this._syncThemeIcons();
  },

  _syncThemeIcons() {
    const isDark = document.documentElement.classList.contains('dark');
    document.querySelectorAll('.sa-moon-icon').forEach(el => el.classList.toggle('hidden', !isDark));
    document.querySelectorAll('.sa-sun-icon').forEach(el =>  el.classList.toggle('hidden',  isDark));
  },


  /* ── Scroll reveal (Intersection Observer) ─ */

  initReveal(selector = '.sa-reveal') {
    const els = document.querySelectorAll(selector);
    if (!els.length) return;
    const obs = new IntersectionObserver(
      entries => entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('visible'); obs.unobserve(e.target); } }),
      { threshold: 0.12 }
    );
    els.forEach(el => obs.observe(el));
  },


  /* ── Stat counter animation ─────────────── */

  animateCounter(el, target, duration = 1800, suffix = '') {
    const start = performance.now();
    const step = ts => {
      const p = Math.min((ts - start) / duration, 1);
      const ease = 1 - Math.pow(1 - p, 3); // ease-out-cubic
      el.textContent = Math.round(ease * target).toLocaleString() + suffix;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  },
};

/* ── Expose globals that HTML onclick="" attributes need ──── */
window.SAApp      = SAApp;
window.toggleTheme = () => SAApp.toggleTheme();
window.showToast   = (m, t) => SAApp.showToast(m, t);

/* ── Sync theme icons once DOM is ready ──────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  SAApp._syncThemeIcons();
  SAApp.initReveal();
});
