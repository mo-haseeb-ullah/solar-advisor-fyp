/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SOLAR CALCULATOR CONTROLLER
   Reads appliance load from SA.ApplianceModel, computes the
   optimal solar system size for the selected city, and
   renders system cards, comparison table, and financials.

   Dependencies (load order):
     js/model.js → js/app.js → js/components/sidebar.js
   ═══════════════════════════════════════════════════════════ */
'use strict';

/* ── Auth guard — redirect unauthenticated users to login ────── */
(function authGuard() {
  if (typeof SA !== 'undefined' && SA.API && !SA.API.isLoggedIn()) {
    window.location.href = 'login.html';
  }
}());

/* ── Mount sidebar component ─────────────────────────────────── */
SA.Sidebar.mount('#sa-sidebar-root');

/* ── Data — pulled from Model & constant store ───────────────── */
const appliances = SA.ApplianceModel.load();
const { RATE, COST_PER_KW } = SA.CONSTANTS;

/* ── System catalogue ────────────────────────────────────────── */
/* Available system sizes (kW) and their marketing copy */
const SYSTEMS    = [3, 5, 8, 10, 15];
const SYS_NAMES  = { 3: '3 kW', 5: '5 kW', 8: '8 kW', 10: '10 kW', 15: '15 kW' };
const SYS_DESC   = {
  3:  'Ideal for small homes with 2–3 ACs. Covers essential lighting, fans, and small appliances.',
  5:  'Most popular for mid-size homes. Handles 3–4 ACs, fridge, washing machine, and general load.',
  8:  'For large homes or small offices. Manages heavy loads including multiple ACs and water heaters.',
  10: 'Suitable for large bungalows or small commercial setups with 4–6 ACs.',
  15: 'Industrial-grade for very large homes, farmhouses, or small commercial premises.',
};
const SYS_ICON_COLOR = { 3: '#22c55e', 5: '#f59e0b', 8: '#3b82f6', 10: '#f97316', 15: '#8b5cf6' };

/* Currently selected system (kW) — reactive via selectSystem() */
let selectedKw = 5;

/* ── Input readers ───────────────────────────────────────────── */
function getPSH() {
  const sel = document.getElementById('citySelect');
  return parseFloat(sel.options[sel.selectedIndex].dataset.psh) || 5.8;
}
function getEff()    { return parseFloat(document.getElementById('effSelect').value); }
function getMargin() { return parseFloat(document.getElementById('marginSelect').value); }
function getPanelW() { return parseInt(document.getElementById('panelType').value); }

/* ── Load derivation ─────────────────────────────────────────── */
/* Falls back to demo values when no appliances are saved */
function getDailyLoad() {
  if (appliances.length === 0) return 22; /* demo: typical 5kW home */
  return appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
}
function getMonthlyLoad() {
  if (appliances.length === 0) return 660;
  return appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0);
}

/* ── System sizing formula ───────────────────────────────────── */
/* Required kW = (daily load × safety margin) / (PSH × efficiency) */
function calcReqKw(daily) {
  const psh = getPSH(), eff = getEff(), margin = getMargin();
  return (daily * margin) / (psh * eff);
}

/* ── Full system data object ─────────────────────────────────── */
/* Returns all derived metrics for a given system size in kW */
function calcSystemData(kw) {
  const psh = getPSH(), eff = getEff(), pw = getPanelW();
  const dailyGen    = kw * psh * eff;
  const monthlyGen  = dailyGen * 30;
  const panels      = Math.ceil((kw * 1000) / pw);
  const cost        = kw * COST_PER_KW;
  const panelCost   = Math.round(kw * 1000 * 45);     /* Rs.45/W panels    */
  const inverterCost = Math.round(kw * 25000);         /* Rs.25k/kW         */
  const installCost = Math.round(kw * 15000);          /* Rs.15k/kW         */
  const miscCost    = cost - panelCost - inverterCost - installCost;
  const daily       = getDailyLoad();
  const monthly     = getMonthlyLoad();
  const coverPct    = Math.min((dailyGen / daily) * 100, 100);
  const saving      = Math.min(dailyGen, daily) * RATE * 30 * 0.95;
  const annualSaving = saving * 12;
  const payback     = annualSaving > 0 ? cost / annualSaving : 0;
  const roofSqFt    = panels * 21; /* ~21 sqft per 500W panel */
  return { kw, dailyGen, monthlyGen, panels, cost, panelCost, inverterCost, installCost, miscCost, coverPct, saving, annualSaving, payback, roofSqFt, daily, monthly };
}

/* ── System cards (21st.dev integrations pattern) ────────────── */
/* Renders the grid of clickable system cards with recommended highlight */
function renderCards() {
  const daily = getDailyLoad();
  const reqKw = calcReqKw(daily);
  /* Pick the system size closest to the required kW */
  const recommended = SYSTEMS.reduce((best, kw) => Math.abs(kw - reqKw) < Math.abs(best - reqKw) ? kw : best);

  document.getElementById('recBadge').classList.remove('hidden');
  document.getElementById('sysCards').innerHTML = SYSTEMS.map(kw => {
    const d     = calcSystemData(kw);
    const isRec = kw === recommended;
    const isSel = kw === selectedKw;
    const col   = SYS_ICON_COLOR[kw];
    return `
    <div class="sys-card${isRec ? ' recommended' : ''}${isSel ? ' selected' : ''}" onclick="selectSystem(${kw})" tabindex="0" role="button">
      ${isRec ? `<div class="absolute top-0 right-0"><span class="text-xs px-2.5 py-1 rounded-bl-xl font-bold" style="background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff">Best Fit</span></div>` : ''}

      <!-- *:size-10 icon -->
      <div class="sys-icon" style="background:${col}18;border:1px solid ${col}30">
        <svg class="w-5 h-5" style="color:${col}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1M3 12h1m16 0h1M5.636 5.636l.707.707M17.657 17.657l.707.707M5.636 18.364l.707-.707M17.657 6.343l.707-.707"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
      </div>

      <!-- space-y-2 py-6 -->
      <div class="sys-body">
        <p class="sys-title" style="color:${isRec ? col : '#fff'}">${SYS_NAMES[kw]} System</p>
        <p class="sys-desc">${SYS_DESC[kw]}</p>
        <div class="flex flex-wrap gap-1.5 mt-2">
          <span class="text-xs px-2 py-0.5 rounded-full font-medium" style="background:${col}15;color:${col};border:1px solid ${col}30">${d.panels} panels</span>
          <span class="text-xs px-2 py-0.5 rounded-full font-medium" style="background:${col}15;color:${col};border:1px solid ${col}30">${d.dailyGen.toFixed(1)} kWh/day</span>
        </div>
      </div>

      <!-- border-t border-dashed pt-6 -->
      <div class="sys-footer">
        <div>
          <p class="text-xs text-gray-400">System cost</p>
          <p class="text-sm font-bold text-white">Rs.${Math.round(d.cost / 1000)}K</p>
        </div>
        <!-- variant="secondary" size="sm" gap-1 pr-2 -->
        <button class="sys-btn${isSel ? ' active-btn' : ''}" onclick="selectSystem(${kw});event.stopPropagation()">
          ${isSel ? 'Selected' : 'Select'}
          <!-- ChevronRight !size-3.5 opacity-50 -->
          <svg class="chevron" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
    </div>`;
  }).join('');

  /* Auto-select recommended when page loads or city changes */
  if (!selectedKw || selectedKw === recommended) selectSystem(recommended, true);
}

/* ── Select a system ─────────────────────────────────────────── */
/* Updates selectedKw and re-renders all dependent panels */
function selectSystem(kw, silent = false) {
  selectedKw = kw;
  renderCards();
  renderDetail();
  renderComparison();
  renderRecommendation();
  renderFinancials();
  renderRoof();
  if (!silent) document.getElementById('detailPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ── Detail panel ────────────────────────────────────────────── */
/* Shows spec table and cost breakdown for the selected system */
function renderDetail() {
  const d  = calcSystemData(selectedKw);
  const pw = getPanelW();
  document.getElementById('detailTitle').textContent = `${d.kw} kW System — Detailed Specs`;
  document.getElementById('detailBadge').textContent = `${d.kw} kW`;

  /* Spec rows — left column */
  const specRows = [
    ['System Size',       `${d.kw} kW (${d.kw * 1000} W)`],
    ['Solar Panels',      `${d.panels} × ${pw}W`],
    ['Inverter',          `${d.kw} kW On-Grid Inverter`],
    ['Daily Generation',  `${d.dailyGen.toFixed(2)} kWh`],
    ['Monthly Generation',`${d.monthlyGen.toFixed(0)} kWh`],
    ['Peak Sun Hours',    `${getPSH()} hrs (${document.getElementById('citySelect').value})`],
    ['System Efficiency', `${(getEff() * 100).toFixed(0)}%`],
    ['Roof Area Needed',  `~${d.roofSqFt} sq.ft`],
    ['Warranty',          `25 yr panel / 10 yr inverter`],
  ];
  document.getElementById('specList').innerHTML = specRows.map(([k, v]) => `
    <div class="metric-row"><span class="text-xs text-gray-400">${k}</span><span class="text-sm font-medium text-white text-right">${v}</span></div>`).join('');

  /* Cost rows — right column */
  const costRows = [
    ['Solar Panels',   `Rs.${Math.round(d.panelCost / 1000)}K`,   true],
    ['Inverter',       `Rs.${Math.round(d.inverterCost / 1000)}K`, true],
    ['Installation',   `Rs.${Math.round(d.installCost / 1000)}K`,  true],
    ['Wiring & Mount', `Rs.${Math.round(d.miscCost / 1000)}K`,     true],
    ['Total Investment',`Rs.${Math.round(d.cost / 1000)}K`,        false],
  ];
  document.getElementById('costList').innerHTML = costRows.map(([k, v, sm]) => `
    <div class="metric-row${!sm ? ' border-t border-solar-500/20 mt-1' : ''}">
      <span class="text-xs ${sm ? 'text-gray-400' : 'font-semibold text-white'}">${k}</span>
      <span class="text-sm ${sm ? 'text-white' : 'font-bold gradient-text'}">${v}</span>
    </div>`).join('');

  /* Daily coverage progress bar */
  const coverPct = Math.min((d.dailyGen / d.daily) * 100, 110);
  document.getElementById('coverBar').style.width   = Math.min(coverPct, 100) + '%';
  document.getElementById('coverPct').textContent   = coverPct.toFixed(0) + '% covered';
  document.getElementById('coverPct').style.color   = coverPct >= 100 ? '#4ade80' : '#fbbf24';
  document.getElementById('coverBar').style.background = coverPct >= 100
    ? 'linear-gradient(90deg,#4ade80,#22c55e)'
    : 'linear-gradient(90deg,#fbbf24,#f97316)';
  document.getElementById('genLabel').textContent  = `Generation: ${d.dailyGen.toFixed(2)} kWh/day`;
  document.getElementById('loadLabel').textContent = `Load: ${d.daily.toFixed(2)} kWh/day`;
}

/* ── Side-by-side comparison table ──────────────────────────── */
/* Renders an HTML table comparing all 5 system sizes */
function renderComparison() {
  const daily = getDailyLoad();
  const reqKw = calcReqKw(daily);
  const rec   = SYSTEMS.reduce((b, k) => Math.abs(k - reqKw) < Math.abs(b - reqKw) ? k : b);

  const rows = [
    ['System Size',    ...SYSTEMS.map(k => `${k} kW`)],
    [`Panels (500W)`,  ...SYSTEMS.map(k => calcSystemData(k).panels + '')],
    ['Daily Gen.',     ...SYSTEMS.map(k => calcSystemData(k).dailyGen.toFixed(1) + ' kWh')],
    ['Monthly Gen.',   ...SYSTEMS.map(k => calcSystemData(k).monthlyGen.toFixed(0) + ' kWh')],
    ['Covers Load',    ...SYSTEMS.map(k => Math.min((calcSystemData(k).dailyGen / daily) * 100, 100).toFixed(0) + '%')],
    ['Total Cost',     ...SYSTEMS.map(k => 'Rs.' + Math.round(calcSystemData(k).cost / 1000) + 'K')],
    ['Monthly Saving', ...SYSTEMS.map(k => 'Rs.' + Math.round(calcSystemData(k).saving).toLocaleString())],
    ['Payback',        ...SYSTEMS.map(k => calcSystemData(k).payback.toFixed(1) + ' yr')],
    ['Roof Area',      ...SYSTEMS.map(k => '~' + calcSystemData(k).roofSqFt + ' ft²')],
  ];

  const thead = `<thead><tr>
    <th class="cmp-head text-left pr-4" style="min-width:110px">Parameter</th>
    ${SYSTEMS.map(k => `<th class="cmp-head" style="min-width:80px;${k === selectedKw ? 'color:#fbbf24' : ''}">${k} kW${k === rec ? '<br><span style="font-size:9px;color:#f59e0b;font-weight:400">★ Best</span>' : ''}</th>`).join('')}
  </tr></thead>`;

  const tbody = `<tbody>${rows.map(([label, ...vals]) => `
    <tr>${['<td class="cmp-label cmp-cell text-left pr-4">' + label + '</td>',
      ...vals.map((v, i) => {
        const kw         = SYSTEMS[i];
        const isSelected = kw === selectedKw;
        return `<td class="cmp-cell" style="${isSelected ? 'color:#fbbf24;font-weight:600;background:rgba(245,158,11,.05)' : ''}">${v}</td>`;
      })].join('')}
    </tr>`).join('')}</tbody>`;

  document.getElementById('cmpTable').innerHTML = thead + tbody;
}

/* ── Recommendation box ──────────────────────────────────────── */
/* Shows the auto-calculated best-fit system in the right sidebar */
function renderRecommendation() {
  const daily = getDailyLoad();
  const reqKw = calcReqKw(daily);
  const rec   = SYSTEMS.reduce((b, k) => Math.abs(k - reqKw) < Math.abs(b - reqKw) ? k : b);
  const d     = calcSystemData(rec);

  document.getElementById('recSize').textContent   = `${rec} kW`;
  document.getElementById('recReason').textContent = `Based on ${daily.toFixed(1)} kWh/day load in ${document.getElementById('citySelect').value} with ${(getEff() * 100).toFixed(0)}% efficiency`;
  document.getElementById('recStats').innerHTML    = [
    ['Daily generation', `${d.dailyGen.toFixed(1)} kWh`,                  'text-solar-400'],
    ['Monthly saving',   `Rs.${Math.round(d.saving).toLocaleString()}`,   'text-green-400'],
    ['Investment',       `Rs.${Math.round(d.cost / 1000)}K`,              'text-blue-400'],
    ['Payback',          `${d.payback.toFixed(1)} years`,                 'text-flame-400'],
  ].map(([k, v, c]) => `<div class="flex justify-between text-sm"><span class="text-gray-400">${k}</span><span class="font-semibold ${c}">${v}</span></div>`).join('');
}

/* ── Financial summary panel ─────────────────────────────────── */
/* Right sidebar panel showing key financial metrics */
function renderFinancials() {
  const d = calcSystemData(selectedKw);
  document.getElementById('finList').innerHTML = [
    ['System cost',    `Rs.${Math.round(d.cost / 1000)}K`,              ''],
    ['Monthly saving', `Rs.${Math.round(d.saving).toLocaleString()}`,   'text-green-400'],
    ['Annual saving',  `Rs.${Math.round(d.annualSaving / 1000)}K`,      'text-green-400'],
    ['Payback period', `${d.payback.toFixed(1)} years`,                 'text-blue-400'],
    ['10-yr saving',   `Rs.${Math.round(d.annualSaving * 10 / 1000)}K`, 'text-solar-400'],
  ].map(([k, v, c]) => `<div class="metric-row"><span class="text-xs text-gray-400">${k}</span><span class="text-sm font-semibold ${c || 'text-white'}">${v}</span></div>`).join('');

  document.getElementById('fin25yr').textContent = `Rs.${Math.round(d.annualSaving * 25 / 1000)}K`;
}

/* ── Roof feasibility visualiser ─────────────────────────────── */
/* Draws a grid of coloured cells representing the roof layout.
   Blue = available area; brighter blue = panels needed by selected system. */
function renderRoof() {
  const area      = parseInt(document.getElementById('roofArea').value) || 800;
  const d         = calcSystemData(selectedKw);
  const pw        = getPanelW();
  const panelArea = pw >= 500 ? 21 : pw >= 400 ? 18 : 23; /* sqft per panel */
  const totalNeeded = d.panels * panelArea;
  const fits      = Math.floor(area / panelArea);
  const ok        = fits >= d.panels;

  /* Generate roof grid cells */
  const cols  = Math.min(Math.floor(Math.sqrt(fits * 2)), 12);
  const rows  = Math.ceil(fits / cols);
  let cells   = '';
  for (let r = 0; r < Math.min(rows, 8); r++) {
    for (let c = 0; c < cols; c++) {
      const idx      = r * cols + c;
      const hasPanel = idx < fits;
      const isNeeded = idx < d.panels;
      cells += `<div class="roof-cell${hasPanel ? ' has-panel' : ''}${isNeeded ? ' recommended-panel' : ''}"></div>`;
    }
  }
  document.getElementById('roofGrid').innerHTML = cells;

  /* Feasibility message */
  const msg   = ok
    ? `<span style="color:#4ade80">✓ Fits comfortably.</span> ${area} ft² roof fits ${fits} panels; you need ${d.panels}. ${fits - d.panels} panels of spare capacity.`
    : `<span style="color:#f87171">✗ Tight fit.</span> You need ~${totalNeeded} ft² for ${d.panels} panels, but have ${area} ft². Consider a ${SYSTEMS.find(k => calcSystemData(k).roofSqFt <= area) || 3} kW system instead.`;
  const msgEl = document.getElementById('roofMsg');
  msgEl.innerHTML          = msg;
  msgEl.style.background   = ok ? 'rgba(34,197,94,.08)'  : 'rgba(239,68,68,.08)';
  msgEl.style.borderColor  = ok ? 'rgba(34,197,94,.2)'   : 'rgba(239,68,68,.2)';
}

/* ── Load summary bar (top of left column) ───────────────────── */
/* Shows daily / monthly load, PSH, and required kW at a glance */
function renderLoadSummary() {
  const daily   = getDailyLoad();
  const monthly = getMonthlyLoad();
  const psh     = getPSH();
  const req     = calcReqKw(daily);

  document.getElementById('s_daily').textContent   = daily.toFixed(2) + ' kWh';
  document.getElementById('s_monthly').textContent = monthly.toFixed(1) + ' kWh';
  document.getElementById('s_psh').textContent     = psh + ' hrs';
  document.getElementById('s_req').textContent     = req.toFixed(2) + ' kW';
  document.getElementById('subTitle').textContent  = `${appliances.length || 'Demo'} appliances · ${document.getElementById('citySelect').value} · ${psh} PSH`;

  /* Show warning banner when using demo data */
  if (appliances.length === 0) document.getElementById('noBanner').classList.remove('hidden');
  else                          document.getElementById('noBanner').classList.add('hidden');
}

/* ── Master recalculate — called on any input change ─────────── */
function recalculate() {
  renderLoadSummary();
  renderCards();
  renderComparison();
  renderRecommendation();
  renderFinancials();
  renderRoof();
}

/* ── Init ────────────────────────────────────────────────────── */
recalculate();
