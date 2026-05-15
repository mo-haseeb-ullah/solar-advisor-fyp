/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — DASHBOARD CONTROLLER
   Reads appliance data from SA.ApplianceModel (Model layer)
   and renders all charts / KPI cards into the existing HTML
   (View layer). No DOM creation — only updates text / SVG.

   Dependencies (load order):
     js/model.js → js/app.js → js/components/sidebar.js
   ═══════════════════════════════════════════════════════════ */
'use strict';

/* ── OAuth callback handler (token in URL after Google/GitHub login) */
if (typeof SA !== 'undefined' && SA.API && SA.API.handleOAuthCallback) {
  SA.API.handleOAuthCallback();
}

/* ── Auth guard — redirect unauthenticated users to login ────── */
(function authGuard() {
  if (typeof SA !== 'undefined' && SA.API && !SA.API.isLoggedIn()) {
    window.location.href = 'login.html';
  }
}());

/* ── Mount sidebar component ─────────────────────────────────── */
SA.Sidebar.mount('#sa-sidebar-root');

/* ── Data — pulled from Model layer ──────────────────────────── */
const appliances = SA.ApplianceModel.load();

/* Pull constants from the central store so they're only defined once */
const { RATE, COST_PER_KW, SEASONAL, MONTHS } = SA.CONSTANTS;
const PSH = 5.8; /* Default city PSH — Karachi */

/* ── Helpers ─────────────────────────────────────────────────── */
/* Escape HTML to prevent XSS in user-supplied appliance names */
function escHtml(s) { return SAApp.escHtml(s); }
function fmt(n, d = 2) { return n.toFixed(d); }
function fmtRs(n) { return 'Rs.' + Math.round(n).toLocaleString(); }

/* ── Core calculation ────────────────────────────────────────── */
/* Returns all derived values used by every render function */
function computeTotals() {
  const daily   = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
  const monthly = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0);
  const annual  = monthly * 12;
  const bill    = monthly * RATE;
  /* Solar sizing: (dailyKwh × 1.25 margin) / PSH, rounded up to 0.5 kW */
  const sysKw   = daily > 0 ? Math.ceil((daily / PSH) * 1.25 * 2) / 2 : 0;
  const panels  = sysKw > 0 ? Math.ceil((sysKw * 1000) / 500) : 0;
  const cost    = sysKw * COST_PER_KW;
  const saving  = bill * 0.85; /* 85% solar coverage */
  const payback = saving > 0 ? cost / (saving * 12) : 0;
  return { daily, monthly, annual, bill, sysKw, panels, cost, saving, payback };
}

/* ── KPI cards ───────────────────────────────────────────────── */
function renderKPIs() {
  const { daily, monthly, bill, sysKw, panels, saving, payback } = computeTotals();
  const hasData = appliances.length > 0;

  /* Toggle the "no data" banner */
  document.getElementById('noBanner').classList.toggle('hidden', hasData);
  document.getElementById('subTitle').textContent = hasData
    ? `${appliances.length} appliance${appliances.length !== 1 ? 's' : ''} · Karachi (5.8 PSH)`
    : 'Daily & monthly kWh consumption overview';

  /* Basic metrics — always visible */
  document.getElementById('k_daily').textContent       = fmt(daily) + ' kWh';
  document.getElementById('k_monthly').textContent     = fmt(monthly, 1) + ' kWh';
  document.getElementById('k_bill').textContent        = fmtRs(bill) + '/mo';
  document.getElementById('k_daily_count').textContent = appliances.length + ' appliance' + (appliances.length !== 1 ? 's' : '');

  /* Solar metrics — only shown when data exists */
  if (hasData) {
    document.getElementById('k_solar').textContent   = sysKw.toFixed(1) + ' kW';
    document.getElementById('k_panels').textContent  = panels + ' × 500W';
    document.getElementById('k_saving').textContent  = fmtRs(saving) + '/mo';
    document.getElementById('k_payback').textContent = payback.toFixed(1) + ' yr';
  }
}

/* ── Bar chart (monthly consumption by season) ───────────────── */
function renderBarChart() {
  const { monthly } = computeTotals();
  const wrap = document.getElementById('barChart');
  if (!monthly) {
    wrap.innerHTML = '<p class="text-center text-gray-500 text-sm py-10">No data</p>';
    return;
  }

  const monthlyVals = SEASONAL.map(s => monthly * s);
  const max = Math.max(...monthlyVals) * 1.1;

  const bars = MONTHS.map((m, i) => {
    const h    = Math.round((monthlyVals[i] / max) * 100);
    const hot  = i >= 4 && i <= 8; /* May–Sep = summer */
    const grad = hot
      ? 'linear-gradient(180deg,#f97316,#c2410c)'
      : 'linear-gradient(180deg,#f59e0b,#d97706)';
    return `
      <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;height:100%">
        <div style="flex:1;width:100%;display:flex;flex-direction:column;justify-content:flex-end">
          <div class="bar" data-tip="${m}: ${fmt(monthlyVals[i], 1)} kWh"
               style="height:${h}%;background:${grad}"></div>
        </div>
      </div>`;
  }).join('');

  wrap.innerHTML = `<div style="display:flex;gap:3px;height:100%;align-items:flex-end">${bars}</div>`;
}

/* ── Donut chart (category breakdown) ────────────────────────── */
function renderDonut() {
  /* Category → colour mapping. Change values here to retheme. */
  const CAT_COLORS = {
    cooling: '#3b82f6', heating: '#ef4444', kitchen: '#22c55e',
    entertainment: '#f97316', lighting: '#fbbf24', washing: '#8b5cf6',
    pumping: '#06b6d4', other: '#64748b',
  };

  /* Aggregate monthly kWh per category */
  const cats = {};
  appliances.forEach(a => {
    const kwh = (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30;
    cats[a.cat] = (cats[a.cat] || 0) + kwh;
  });
  const entries = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  const total   = entries.reduce((s, [, v]) => s + v, 0) || 1;

  const svg    = document.getElementById('donutSvg');
  const legend = document.getElementById('donutLegend');

  if (!entries.length) {
    svg.innerHTML = `<circle cx="70" cy="70" r="50" fill="none" stroke="rgba(255,255,255,.05)" stroke-width="22"/>
      <text x="70" y="75" text-anchor="middle" fill="#4b5563" font-size="10" font-family="Space Grotesk">No data</text>`;
    legend.innerHTML = '<p class="text-xs text-gray-500 text-center">Add appliances</p>';
    return;
  }

  /* Build SVG segments using stroke-dasharray trick */
  const r = 50, cx = 70, cy = 70, sw = 22, circ = 2 * Math.PI * r;
  let offset = 0, segs = '';
  entries.forEach(([cat, kwh]) => {
    const pct  = kwh / total;
    const dash = pct * circ;
    const col  = CAT_COLORS[cat] || '#64748b';
    segs += `<circle class="donut-segment" cx="${cx}" cy="${cy}" r="${r}" fill="none"
               stroke="${col}" stroke-width="${sw}"
               stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}"
               stroke-dashoffset="${(-offset * circ).toFixed(2)}"
               transform="rotate(-90 ${cx} ${cy})">
               <title>${cat}: ${fmt(kwh, 1)} kWh</title>
             </circle>`;
    offset += pct;
  });

  const { monthly } = computeTotals();
  svg.innerHTML = segs + `
    <text x="70" y="65" text-anchor="middle" fill="#fff" font-size="14" font-family="Space Grotesk" font-weight="700">${fmt(monthly, 0)}</text>
    <text x="70" y="80" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="Inter">kWh/mo</text>`;

  legend.innerHTML = entries.slice(0, 5).map(([cat, kwh]) => `
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <div class="w-2 h-2 rounded-full flex-shrink-0" style="background:${CAT_COLORS[cat] || '#64748b'}"></div>
        <span class="text-xs text-gray-400 capitalize">${cat}</span>
      </div>
      <span class="text-xs text-gray-300 font-medium">${Math.round(kwh / total * 100)}%</span>
    </div>`).join('');
}

/* ── Line chart (grid vs solar bill over 12 months) ──────────── */
function renderLineChart() {
  const { monthly, saving: monthlySaving } = computeTotals();
  const lc    = document.getElementById('lineChart');
  const empty = document.getElementById('lcEmpty');

  if (!monthly) { empty.style.display = 'block'; return; }
  empty.style.display = 'none';

  const gridBills  = SEASONAL.map(s => monthly * s * RATE);
  const solarBills = SEASONAL.map(s => monthly * s * RATE * 0.15); /* 15% residual after solar */
  const maxBill    = Math.max(...gridBills) * 1.15;
  const W = 500, H = 110, PAD = 8;

  const toY = v => PAD + (1 - v / maxBill) * (H - PAD * 2);
  const toX = i => (i / (MONTHS.length - 1)) * (W - 40) + 20;

  const gridPts  = MONTHS.map((_, i) => `${toX(i)},${toY(gridBills[i])}`).join(' ');
  const solarPts = MONTHS.map((_, i) => `${toX(i)},${toY(solarBills[i])}`).join(' ');
  const gridArea  = `${toX(0)},${H} ${gridPts} ${toX(11)},${H}`;
  const solarArea = `${toX(0)},${H} ${solarPts} ${toX(11)},${H}`;

  const dots = MONTHS.map((_, i) => `
    <circle cx="${toX(i)}" cy="${toY(gridBills[i])}"  r="3" fill="#3b82f6"><title>${MONTHS[i]}: ${fmtRs(gridBills[i])}</title></circle>
    <circle cx="${toX(i)}" cy="${toY(solarBills[i])}" r="3" fill="#22c55e"><title>${MONTHS[i]} w/ solar: ${fmtRs(solarBills[i])}</title></circle>`).join('');

  lc.innerHTML = `
    <defs>
      <linearGradient id="gG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#3b82f6" stop-opacity=".25"/><stop offset="100%" stop-color="#3b82f6" stop-opacity="0"/></linearGradient>
      <linearGradient id="sG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#22c55e" stop-opacity=".25"/><stop offset="100%" stop-color="#22c55e" stop-opacity="0"/></linearGradient>
    </defs>
    <polygon points="${gridArea}"  fill="url(#gG)"/>
    <polygon points="${solarArea}" fill="url(#sG)"/>
    <polyline points="${gridPts}"  class="chart-line" stroke="#3b82f6" fill="none" stroke-width="2"/>
    <polyline points="${solarPts}" class="chart-line" stroke="#22c55e" fill="none" stroke-width="2"/>
    ${dots}`;
}

/* ── Top consumers list ───────────────────────────────────────── */
function renderTopList() {
  const el = document.getElementById('topList');
  if (!appliances.length) {
    el.innerHTML = '<p class="text-sm text-gray-500 text-center py-8">No appliances yet</p>';
    return;
  }

  const CAT_COLORS = { cooling:'#3b82f6', heating:'#ef4444', kitchen:'#22c55e', entertainment:'#f97316', lighting:'#fbbf24', washing:'#8b5cf6', pumping:'#06b6d4', other:'#64748b' };
  const sorted = [...appliances]
    .map(a => ({ ...a, monthly: (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30 }))
    .sort((a, b) => b.monthly - a.monthly)
    .slice(0, 6);
  const max = sorted[0]?.monthly || 1;

  el.innerHTML = sorted.map(a => `
    <div class="cons-row">
      <div class="min-w-0 flex-1">
        <div class="flex justify-between mb-1">
          <p class="text-xs font-medium text-white truncate pr-2">${escHtml(a.name)}</p>
          <p class="text-xs text-solar-400 font-semibold flex-shrink-0">${fmt(a.monthly, 1)} kWh</p>
        </div>
        <div class="cons-bar-track">
          <div class="cons-bar-fill" style="width:${(a.monthly / max * 100).toFixed(0)}%;background:${CAT_COLORS[a.cat] || '#64748b'}"></div>
        </div>
      </div>
    </div>`).join('');
}

/* ── Full breakdown table ─────────────────────────────────────── */
function renderBreakdown() {
  const el  = document.getElementById('breakdownTable');
  const cnt = document.getElementById('breakdownCount');
  if (!appliances.length) {
    cnt.textContent = '';
    el.innerHTML = `<div class="empty-dash">
      <p class="text-gray-400 font-medium">No data to display</p>
      <p class="text-gray-500 text-sm mt-1">Add appliances to calculate kWh</p>
      <a href="appliances.html" class="sa-btn-primary sa-btn-sm inline-flex items-center gap-2 mt-4">
        <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
        Add Appliances</a></div>`;
    return;
  }

  const CAT_COLORS = { cooling:'#3b82f6', heating:'#ef4444', kitchen:'#22c55e', entertainment:'#f97316', lighting:'#fbbf24', washing:'#8b5cf6', pumping:'#06b6d4', other:'#64748b' };
  const sorted = [...appliances].sort((a, b) => {
    const ka = (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30;
    const kb = (b.qty * b.watt * b.hours / 1000) * (b.days / 7) * 30;
    return kb - ka;
  });
  const totalM = sorted.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0);
  cnt.textContent = `${appliances.length} appliances · ${fmt(totalM, 1)} kWh/month total`;

  el.innerHTML = `<div class="overflow-x-auto">
    <table class="w-full min-w-[640px]">
      <thead><tr class="text-xs text-gray-500 uppercase tracking-wider border-b border-white/5">
        <th class="text-left pb-3 font-medium">Appliance</th>
        <th class="text-center pb-3 font-medium">Qty</th>
        <th class="text-right pb-3 font-medium">Wattage</th>
        <th class="text-right pb-3 font-medium">Total W</th>
        <th class="text-right pb-3 font-medium">Hrs/Day</th>
        <th class="text-right pb-3 font-medium">Daily kWh</th>
        <th class="text-right pb-3 font-medium">Monthly kWh</th>
        <th class="text-right pb-3 font-medium">% Share</th>
        <th class="text-right pb-3 font-medium">Bill (Rs.)</th>
      </tr></thead>
      <tbody>
        ${sorted.map(a => {
          const totalW  = a.qty * a.watt;
          const daily   = (totalW * a.hours) / 1000;
          const monthly = daily * (a.days / 7) * 30;
          const pct     = totalM > 0 ? monthly / totalM * 100 : 0;
          const bill    = monthly * RATE;
          const col     = CAT_COLORS[a.cat] || '#64748b';
          return `<tr class="border-b border-white/4 hover:bg-white/2 transition-colors">
            <td class="py-3 pr-4">
              <div class="flex items-center gap-2.5">
                <div class="w-1.5 h-8 rounded-full flex-shrink-0" style="background:${col}60"></div>
                <div><p class="text-sm font-medium text-white">${escHtml(a.name)}</p><p class="text-xs text-gray-500 capitalize">${a.cat}</p></div>
              </div>
            </td>
            <td class="py-3 text-center text-sm text-gray-300">${a.qty}</td>
            <td class="py-3 text-right text-sm text-gray-300">${a.watt.toLocaleString()} W</td>
            <td class="py-3 text-right text-sm text-white font-medium">${totalW.toLocaleString()} W</td>
            <td class="py-3 text-right text-sm text-gray-300">${a.hours}h</td>
            <td class="py-3 text-right"><span class="text-sm font-semibold text-solar-400">${fmt(daily, 3)}</span></td>
            <td class="py-3 text-right"><span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold" style="background:rgba(245,158,11,.1);color:#fbbf24;border:1px solid rgba(245,158,11,.2)">${fmt(monthly, 1)}</span></td>
            <td class="py-3 text-right">
              <div class="flex items-center justify-end gap-2">
                <div class="w-12 h-1 rounded-full overflow-hidden" style="background:rgba(255,255,255,.08)"><div style="width:${pct.toFixed(0)}%;height:100%;background:${col}"></div></div>
                <span class="text-xs text-gray-400">${pct.toFixed(0)}%</span>
              </div>
            </td>
            <td class="py-3 text-right text-sm text-green-400 font-medium">${Math.round(bill).toLocaleString()}</td>
          </tr>`;
        }).join('')}
        <tr class="border-t border-white/10 bg-white/2">
          <td class="py-3 text-sm font-bold text-white" colspan="3">Total</td>
          <td class="py-3 text-right text-sm font-bold text-white">${sorted.reduce((s, a) => s + a.qty * a.watt, 0).toLocaleString()} W</td>
          <td></td>
          <td class="py-3 text-right text-sm font-bold text-solar-400">${fmt(sorted.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0), 2)}</td>
          <td class="py-3 text-right text-sm font-bold text-flame-400">${fmt(totalM, 1)}</td>
          <td class="py-3 text-right text-xs text-gray-400">100%</td>
          <td class="py-3 text-right text-sm font-bold text-green-400">${Math.round(totalM * RATE).toLocaleString()}</td>
        </tr>
      </tbody>
    </table></div>`;
}

/* ── 5-year savings projection ───────────────────────────────── */
function renderProjection() {
  const { saving, cost } = computeTotals();
  const el = document.getElementById('projGrid');
  if (!saving) {
    el.innerHTML = '<p class="text-sm text-gray-500 col-span-5 text-center py-6">Add appliances to see projection</p>';
    return;
  }
  let cumSaving = 0;
  el.innerHTML = [1, 2, 3, 4, 5].map(yr => {
    const annualSaving = saving * 12 * (1 + yr * 0.05); /* 5% tariff increase/yr */
    cumSaving += annualSaving;
    const roi        = (cumSaving - cost) / cost * 100;
    const isPositive = roi > 0;
    return `<div class="rounded-xl p-4 text-center" style="background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.07)">
      <p class="text-xs text-gray-400 mb-1">Year ${yr}</p>
      <p class="text-lg font-display font-bold ${isPositive ? 'text-green-400' : 'text-flame-400'}">${fmtRs(cumSaving)}</p>
      <p class="text-xs text-gray-500 mt-1">cum. savings</p>
      <p class="text-xs font-semibold mt-2 ${isPositive ? 'text-green-400' : 'text-red-400'}">${isPositive ? '+' : ''}${roi.toFixed(0)}% ROI</p>
    </div>`;
  }).join('');
}

/* ── Init — render everything on page load ───────────────────── */
function init() {
  renderKPIs();
  renderBarChart();
  renderDonut();
  renderLineChart();
  renderTopList();
  renderBreakdown();
  renderProjection();
}

init();
