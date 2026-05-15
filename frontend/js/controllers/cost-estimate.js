/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — COST ESTIMATE CONTROLLER
   Itemised Pakistani market pricing for solar panels,
   inverters, mounting, wiring, and installation.
   Renders 21st.dev-style component selection cards and a
   live EMI/financing calculator.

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

/* ── Mount sidebar ───────────────────────────────────────────── */
SA.Sidebar.mount('#sa-sidebar-root');

/* ── Data sources ────────────────────────────────────────────── */
const appliances    = SA.ApplianceModel.load();
const { RATE }      = SA.CONSTANTS;
const SYSTEM_SIZES  = SA.CONSTANTS.SYSTEM_SIZES; /* [3,5,8,10,15] */


/* ══════════════════════════════════════════════════════════
   SOLAR PANEL CATALOGUE  (Pakistani market 2024–25)
   pricePerW in Rs.  |  watt = panel wattage
   ══════════════════════════════════════════════════════════ */
const PANEL_TIERS = [
  {
    id:         'economy',
    name:       'Economy',
    brand:      'Generic Chinese',
    desc:       'Tier-3 polycrystalline panels sourced from smaller Chinese factories. Budget-first choice, lower efficiency but widely available at local hardware stores across Pakistan.',
    watt:       400,
    pricePerW:  42,        /* Rs. per Watt */
    efficiency: 0.195,
    warranty:   '5yr product / 10yr power',
    color:      '#22c55e',
    tags:       ['Budget', 'Poly', 'Local stock'],
  },
  {
    id:         'standard',
    name:       'Standard',
    brand:      'LONGi / JA Solar',
    desc:       'Bloomberg Tier-1 certified panels from the world\'s largest manufacturers. Best price-to-performance ratio and the most popular choice for Pakistani residential installs.',
    watt:       500,
    pricePerW:  58,
    efficiency: 0.210,
    warranty:   '12yr product / 25yr power',
    color:      '#f59e0b',
    tags:       ['Tier-1', '25yr power', 'Recommended'],
    recommended: true,
  },
  {
    id:         'high-eff',
    name:       'High Efficiency',
    brand:      'LONGi Hi-MO 6 / JA DeepBlue',
    desc:       'N-type TOPCon bifacial technology. Delivers 5–8% more energy per sq.ft — ideal when roof space is limited or shading reduces usable area.',
    watt:       545,
    pricePerW:  68,
    efficiency: 0.225,
    warranty:   '15yr product / 30yr power',
    color:      '#3b82f6',
    tags:       ['N-type TOPCon', 'Bifacial', '30yr power'],
  },
  {
    id:         'premium',
    name:       'Premium',
    brand:      'Canadian Solar / REC Alpha',
    desc:       'Half-cut cell design with premium EVA encapsulant and 25yr product warranty. Maximum long-term reliability and the highest bankability rating for solar financing.',
    watt:       420,
    pricePerW:  82,
    efficiency: 0.222,
    warranty:   '25yr product / 30yr power',
    color:      '#8b5cf6',
    tags:       ['Half-cut', '25yr product', 'Bankable'],
  },
];


/* ══════════════════════════════════════════════════════════
   INVERTER CATALOGUE  (Pakistani market 2024–25)
   pricePerKw in Rs.
   ══════════════════════════════════════════════════════════ */
const INVERTER_TIERS = [
  {
    id:          'local',
    name:        'Local Brand',
    brand:       'Inverex / Maxpower',
    desc:        'Pakistani-assembled inverters with a wide nationwide service network. Basic app monitoring. Good for budget-first buyers who want local aftersales support.',
    type:        'On-grid / Hybrid',
    pricePerKw:  16000,
    monitoring:  'Basic app',
    warranty:    '2 years',
    color:       '#22c55e',
    tags:        ['Budget', 'Local service', 'Hybrid option'],
  },
  {
    id:          'growatt',
    name:        'Growatt / Solis',
    brand:       'Chinese Tier-1',
    desc:        'Industry-standard Chinese inverters with proven reliability. Growatt holds the largest Pakistan market share. Hybrid models support battery storage upgrades.',
    type:        'On-grid / Hybrid',
    pricePerKw:  25000,
    monitoring:  'ShinePhone / SolisCloud',
    warranty:    '5 years',
    color:       '#f59e0b',
    tags:        ['Tier-1', 'Hybrid ready', 'Recommended'],
    recommended: true,
  },
  {
    id:          'huawei',
    name:        'Huawei / Sungrow',
    brand:       'Smart Inverter',
    desc:        'AI-optimised smart grid inverter with arc-fault protection (AFCI), rapid shutdown, and the best-in-class FusionSolar monitoring app. Perfect for smart homes.',
    type:        'Hybrid / Smart Grid',
    pricePerKw:  38000,
    monitoring:  'FusionSolar AI',
    warranty:    '10 years',
    color:       '#3b82f6',
    tags:        ['Smart AI', '10yr warranty', 'AFCI'],
  },
  {
    id:          'sma',
    name:        'SMA / Fronius',
    brand:       'European Premium',
    desc:        'German and Austrian engineering — the gold standard of inverters globally. Highest build quality, longest warranty. Limited Pakistan service centres but unmatched durability.',
    type:        'On-grid / Hybrid',
    pricePerKw:  52000,
    monitoring:  'SMA Sunny Portal',
    warranty:    '10 years',
    color:       '#8b5cf6',
    tags:        ['European', '10yr warranty', 'Premium build'],
  },
];


/* ══════════════════════════════════════════════════════════
   OTHER COMPONENT COSTS  (Rs. per kW unless noted)
   ══════════════════════════════════════════════════════════ */
const COSTS = {
  mounting: {
    basic:    { label: 'Basic Galvanized Steel',        pricePerKw: 10000 },
    anodized: { label: 'Anodized Aluminum (Standard)',   pricePerKw: 15000 },
    premium:  { label: 'Premium with Tilt Adjustment',  pricePerKw: 22000 },
  },
  dcWiringPerKw:    12000,   /* DC cables, MC4 connectors, combiner box */
  acWiringPerKw:     5000,   /* AC cables, DB board modification        */
  earthingFlat:      8000,   /* earthing rods + lightning arrester      */
  netMeteringFlat:  35000,   /* DISCO net-metering application fee      */
  laborPerKw:       22000,   /* site preparation + installation labor   */
};

/* Quick preset packages — set panel + inverter tier at once */
const PACKAGES = {
  economy:  { panelId: 'economy',   inverterId: 'local',    label: 'Economy',  icon: '💰' },
  standard: { panelId: 'standard',  inverterId: 'growatt',  label: 'Standard', icon: '⭐' },
  premium:  { panelId: 'high-eff',  inverterId: 'huawei',   label: 'Premium',  icon: '🏆' },
};


/* ── Controller state ────────────────────────────────────────── */
let selectedPanelId    = 'standard';
let selectedInverterId = 'growatt';
let activePackage      = 'standard';


/* ══════════════════════════════════════════════════════════
   INPUT READERS
   ══════════════════════════════════════════════════════════ */
function getSystemKw() {
  return parseFloat(document.getElementById('systemKw').value) || 5;
}
function getMountingKey() {
  return document.getElementById('mountingType').value || 'anodized';
}
function includeNetMetering() {
  return document.getElementById('toggleNetMetering').checked;
}
function getCityPsh() {
  const sel = document.getElementById('citySelect');
  return parseFloat(sel?.options[sel.selectedIndex]?.dataset.psh) || 5.0;
}
function getDownPaymentPct() {
  return parseFloat(document.getElementById('downPct').value) || 20;
}
function getLoanRatePct() {
  return parseFloat(document.getElementById('loanRate').value) || 22;
}
function getLoanMonths() {
  return parseInt(document.getElementById('loanTenure').value) || 36;
}


/* ══════════════════════════════════════════════════════════
   CALCULATION ENGINE
   ══════════════════════════════════════════════════════════ */

/* Full itemised cost object for current selections */
function calcCosts() {
  const kw        = getSystemKw();
  const panel     = PANEL_TIERS.find(p => p.id === selectedPanelId);
  const inverter  = INVERTER_TIERS.find(i => i.id === selectedInverterId);
  const mounting  = COSTS.mounting[getMountingKey()];

  const panelCount    = Math.ceil((kw * 1000) / panel.watt);
  const panelCost     = kw * 1000 * panel.pricePerW;
  const inverterCost  = kw * inverter.pricePerKw;
  const mountingCost  = kw * mounting.pricePerKw;
  const dcWiring      = kw * COSTS.dcWiringPerKw;
  const acWiring      = kw * COSTS.acWiringPerKw;
  const earthing      = COSTS.earthingFlat;
  const netMetering   = includeNetMetering() ? COSTS.netMeteringFlat : 0;
  const labor         = kw * COSTS.laborPerKw;

  const total      = panelCost + inverterCost + mountingCost + dcWiring + acWiring + earthing + netMetering + labor;
  const costPerKw  = total / kw;
  const costPerW   = total / (kw * 1000);

  return {
    kw, panelCount, panel, inverter, mounting,
    panelCost, inverterCost, mountingCost,
    dcWiring, acWiring, earthing, netMetering, labor,
    total, costPerKw, costPerW,
  };
}

/* Monthly solar generation estimate */
function calcMonthlyGen(kw) {
  return kw * getCityPsh() * 0.85 * 30; /* kWh */
}

/* Monthly bill saving based on actual or estimated load */
function calcMonthlySaving(kw) {
  const gen = calcMonthlyGen(kw);
  if (appliances.length > 0) {
    const monthly = appliances.reduce(
      (s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0
    );
    return Math.min(gen, monthly) * RATE * 0.95;
  }
  return gen * RATE * 0.85; /* 85% self-consumption for demo */
}

/* Standard EMI formula: P × r(1+r)^n / ((1+r)^n − 1) */
function calcEMI(principal, annualRatePct, months) {
  const r = annualRatePct / 100 / 12;
  if (r === 0) return principal / months;
  return principal * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1);
}

/* Infer recommended system size from appliance data */
function getRecommendedKw() {
  if (appliances.length === 0) return 5;
  const daily = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
  const req   = (daily * 1.25) / (getCityPsh() * 0.85);
  return SYSTEM_SIZES.reduce((b, k) => Math.abs(k - req) < Math.abs(b - req) ? k : b);
}


/* ══════════════════════════════════════════════════════════
   RENDER — PACKAGE PRESET BUTTONS
   ══════════════════════════════════════════════════════════ */
function renderPackageButtons() {
  Object.entries(PACKAGES).forEach(([key, pkg]) => {
    const btn = document.getElementById(`pkg-${key}`);
    if (!btn) return;
    btn.classList.toggle('active', key === activePackage);
  });
}

/* Apply a preset package */
function applyPackage(key) {
  const pkg          = PACKAGES[key];
  selectedPanelId    = pkg.panelId;
  selectedInverterId = pkg.inverterId;
  activePackage      = key;
  renderPackageButtons();
  renderPanelCards();
  renderInverterCards();
  renderCostTable();
  renderSummary();
  renderROI();
  renderEMI();
}
window.applyPackage = applyPackage;


/* ══════════════════════════════════════════════════════════
   RENDER — PANEL CARDS  (21st.dev Integrations pattern)
   ══════════════════════════════════════════════════════════ */
function renderPanelCards() {
  const kw = getSystemKw();
  document.getElementById('panelCards').innerHTML = PANEL_TIERS.map(tier => {
    const panelCount = Math.ceil((kw * 1000) / tier.watt);
    const cost       = kw * 1000 * tier.pricePerW;
    const isRec      = !!tier.recommended;
    const isSel      = tier.id === selectedPanelId;
    return `
    <div class="comp-card${isRec ? ' recommended' : ''}${isSel ? ' selected' : ''}"
         onclick="selectPanel('${tier.id}')" tabindex="0" role="button" aria-pressed="${isSel}">

      ${isRec ? `<div class="absolute top-0 right-0">
        <span class="text-xs px-2.5 py-1 rounded-bl-xl font-bold"
              style="background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff">Best Value</span>
      </div>` : ''}

      <!-- *:size-10 icon -->
      <div class="comp-icon" style="background:${tier.color}18;border:1px solid ${tier.color}30">
        <svg class="w-5 h-5" style="color:${tier.color}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                d="M12 3v1m0 16v1M3 12h1m16 0h1M5.636 5.636l.707.707M17.657 17.657l.707.707
                   M5.636 18.364l.707-.707M17.657 6.343l.707-.707"/>
          <circle cx="12" cy="12" r="3" stroke-width="1.8"/>
        </svg>
      </div>

      <!-- space-y-2 py-6 -->
      <div class="comp-body">
        <p class="comp-title" style="color:${isSel ? tier.color : '#fff'}">${tier.name}</p>
        <p class="comp-sub" style="color:${tier.color}bb">${tier.brand}</p>
        <p class="comp-desc">${tier.desc}</p>
        <div class="flex flex-wrap gap-1.5 mt-2">
          ${tier.tags.map(t => `
          <span class="text-xs px-2 py-0.5 rounded-full font-medium"
                style="background:${tier.color}15;color:${tier.color};border:1px solid ${tier.color}30">${t}</span>`).join('')}
        </div>
      </div>

      <!-- border-t border-dashed pt-6 -->
      <div class="comp-footer">
        <div>
          <p class="text-xs text-gray-400">${panelCount} panels · ${tier.watt}W · ${(tier.efficiency * 100).toFixed(1)}% eff.</p>
          <p class="text-sm font-bold text-white">Rs.${tier.pricePerW}/W · Rs.${Math.round(cost / 1000)}K total</p>
        </div>
        <button class="comp-btn${isSel ? ' active-btn' : ''}"
                onclick="selectPanel('${tier.id}');event.stopPropagation()">
          ${isSel ? 'Selected' : 'Select'}
          <svg class="chevron" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
          </svg>
        </button>
      </div>
    </div>`;
  }).join('');
}

function selectPanel(id) {
  selectedPanelId = id;
  activePackage   = '';   /* deactivate preset when manually overridden */
  renderPackageButtons();
  renderPanelCards();
  renderCostTable();
  renderSummary();
  renderROI();
  renderEMI();
}
window.selectPanel = selectPanel;


/* ══════════════════════════════════════════════════════════
   RENDER — INVERTER CARDS  (21st.dev Integrations pattern)
   ══════════════════════════════════════════════════════════ */
function renderInverterCards() {
  const kw = getSystemKw();
  document.getElementById('inverterCards').innerHTML = INVERTER_TIERS.map(tier => {
    const cost  = kw * tier.pricePerKw;
    const isRec = !!tier.recommended;
    const isSel = tier.id === selectedInverterId;
    return `
    <div class="comp-card${isRec ? ' recommended' : ''}${isSel ? ' selected' : ''}"
         onclick="selectInverter('${tier.id}')" tabindex="0" role="button" aria-pressed="${isSel}">

      ${isRec ? `<div class="absolute top-0 right-0">
        <span class="text-xs px-2.5 py-1 rounded-bl-xl font-bold"
              style="background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff">Most Popular</span>
      </div>` : ''}

      <!-- *:size-10 icon -->
      <div class="comp-icon" style="background:${tier.color}18;border:1px solid ${tier.color}30">
        ${getInverterIcon(tier.id, tier.color)}
      </div>

      <!-- space-y-2 py-6 -->
      <div class="comp-body">
        <p class="comp-title" style="color:${isSel ? tier.color : '#fff'}">${tier.name}</p>
        <p class="comp-sub" style="color:${tier.color}bb">${tier.brand} · ${tier.type}</p>
        <p class="comp-desc">${tier.desc}</p>
        <div class="flex flex-wrap gap-1.5 mt-2">
          ${tier.tags.map(t => `
          <span class="text-xs px-2 py-0.5 rounded-full font-medium"
                style="background:${tier.color}15;color:${tier.color};border:1px solid ${tier.color}30">${t}</span>`).join('')}
        </div>
      </div>

      <!-- border-t border-dashed pt-6 -->
      <div class="comp-footer">
        <div>
          <p class="text-xs text-gray-400">${tier.monitoring} · ${tier.warranty} warranty</p>
          <p class="text-sm font-bold text-white">Rs.${(tier.pricePerKw / 1000).toFixed(0)}K/kW · Rs.${Math.round(cost / 1000)}K total</p>
        </div>
        <button class="comp-btn${isSel ? ' active-btn' : ''}"
                onclick="selectInverter('${tier.id}');event.stopPropagation()">
          ${isSel ? 'Selected' : 'Select'}
          <svg class="chevron" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
          </svg>
        </button>
      </div>
    </div>`;
  }).join('');
}

function selectInverter(id) {
  selectedInverterId = id;
  activePackage      = '';
  renderPackageButtons();
  renderInverterCards();
  renderCostTable();
  renderSummary();
  renderROI();
  renderEMI();
}
window.selectInverter = selectInverter;

/* Per-brand inverter icon */
function getInverterIcon(id, color) {
  const s = `fill="none" viewBox="0 0 24 24" stroke="${color}" stroke-width="1.8"`;
  switch (id) {
    case 'local':
      return `<svg class="w-5 h-5" ${s}>
        <rect x="3" y="6" width="18" height="12" rx="2"/>
        <path stroke-linecap="round" d="M7 12h2M12 9v6M15 11v4"/>
      </svg>`;
    case 'growatt':
      return `<svg class="w-5 h-5" ${s}>
        <path stroke-linecap="round" stroke-linejoin="round"
              d="M13 10V3L4 14h7v7l9-11h-7z"/>
      </svg>`;
    case 'huawei':
      return `<svg class="w-5 h-5" ${s}>
        <path stroke-linecap="round" stroke-linejoin="round"
              d="M9 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2h-4"/>
        <path stroke-linecap="round" d="M9 3a2 2 0 012 2h2a2 2 0 002-2"/>
        <path stroke-linecap="round" d="M9 12h6M12 9v6"/>
      </svg>`;
    case 'sma':
      return `<svg class="w-5 h-5" ${s}>
        <circle cx="12" cy="12" r="9"/>
        <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4"/>
      </svg>`;
    default:
      return `<svg class="w-5 h-5" ${s}><rect x="3" y="6" width="18" height="12" rx="2"/></svg>`;
  }
}


/* ══════════════════════════════════════════════════════════
   RENDER — COST BREAKDOWN TABLE
   ══════════════════════════════════════════════════════════ */
function renderCostTable() {
  const c      = calcCosts();
  const rows   = [
    [
      `Solar Panels — ${c.panel.brand} ${c.panel.watt}W`,
      `${c.panelCount} panels`,
      `Rs.${c.panel.pricePerW}/W`,
      c.panelCost,
    ],
    [
      `Inverter — ${c.inverter.brand} ${c.kw}kW`,
      `1 unit`,
      `Rs.${(c.inverter.pricePerKw / 1000).toFixed(0)}K/kW`,
      c.inverterCost,
    ],
    [
      `Mounting — ${c.mounting.label}`,
      `${c.kw} kW`,
      `Rs.${(c.mounting.pricePerKw / 1000).toFixed(0)}K/kW`,
      c.mountingCost,
    ],
    [
      'DC Cables, MC4 Connectors & Combiner Box',
      `${c.kw} kW`,
      `Rs.${COSTS.dcWiringPerKw / 1000}K/kW`,
      c.dcWiring,
    ],
    [
      'AC Cables & DB Board Modification',
      `${c.kw} kW`,
      `Rs.${COSTS.acWiringPerKw / 1000}K/kW`,
      c.acWiring,
    ],
    [
      'Earthing Rods & Lightning Arrestor',
      '1 set',
      `Rs.${COSTS.earthingFlat / 1000}K flat`,
      c.earthing,
    ],
    ...(includeNetMetering() ? [[
      `Net Metering Registration
       <i class="nm-info-icon"
          data-tip="Net metering lets your solar system sell surplus power back to the grid. Your DISCO installs a bi-directional meter and NEPRA mandates they buy back excess units at Rs.19.32/kWh — slashing or eliminating your electricity bill.">i</i>`,
      '1 set',
      `Rs.${COSTS.netMeteringFlat / 1000}K flat`,
      c.netMetering,
    ]] : []),
    [
      'Site Preparation & Installation Labor',
      `${c.kw} kW`,
      `Rs.${COSTS.laborPerKw / 1000}K/kW`,
      c.labor,
    ],
  ];

  const col4 = rows.length > 0 ? `grid-template-columns: 1fr auto auto auto` : '';
  document.getElementById('costTableBody').innerHTML = rows.map(([label, qty, unit, total]) => `
    <div class="cost-row">
      <span class="cost-row__label">${label}</span>
      <span class="cost-row__qty">${qty}</span>
      <span class="cost-row__unit">${unit}</span>
      <span class="cost-row__total">Rs.${Math.round(total / 1000)}K</span>
    </div>`).join('');

  /* Total row */
  document.getElementById('costTableTotal').innerHTML = `
    <div class="cost-row total-row">
      <span class="cost-row__label">Grand Total</span>
      <span class="cost-row__qty"></span>
      <span class="cost-row__unit"></span>
      <span class="cost-row__total">Rs.${Math.round(c.total / 1000)}K</span>
    </div>`;

  /* Cost-per-watt pills */
  document.getElementById('costPills').innerHTML = `
    <span class="cost-pill" style="background:rgba(245,158,11,.08);border-color:rgba(245,158,11,.2);color:#fbbf24">
      Rs.${c.costPerW.toFixed(0)}/W installed
    </span>
    <span class="cost-pill" style="background:rgba(59,130,246,.08);border-color:rgba(59,130,246,.2);color:#60a5fa">
      Rs.${Math.round(c.costPerKw / 1000)}K per kW
    </span>
    <span class="cost-pill" style="background:rgba(34,197,94,.08);border-color:rgba(34,197,94,.2);color:#4ade80">
      ${c.panelCount} panels × ${c.panel.watt}W
    </span>`;
}


/* ══════════════════════════════════════════════════════════
   RENDER — TOTAL COST SUMMARY BOX  (right sidebar)
   ══════════════════════════════════════════════════════════ */
function renderSummary() {
  const c    = calcCosts();
  const kw   = c.kw;
  const tier = c.panel;

  document.getElementById('sumTotal').textContent  = `Rs.${Math.round(c.total / 1000)}K`;
  document.getElementById('sumSubline').textContent =
    `${kw} kW · ${c.panelCount} × ${tier.watt}W ${tier.brand} · ${c.inverter.brand}`;

  document.getElementById('sumStats').innerHTML = [
    ['Panel cost',       `Rs.${Math.round(c.panelCost / 1000)}K`,    '#fbbf24'],
    ['Inverter cost',    `Rs.${Math.round(c.inverterCost / 1000)}K`, '#60a5fa'],
    ['Mounting + wiring',`Rs.${Math.round((c.mountingCost + c.dcWiring + c.acWiring) / 1000)}K`, '#a78bfa'],
    ['Labor + misc',     `Rs.${Math.round((c.labor + c.earthing + c.netMetering) / 1000)}K`, '#4ade80'],
    ['Cost per kW',      `Rs.${Math.round(c.costPerKw / 1000)}K`,    '#fb923c'],
    ['Cost per Watt',    `Rs.${c.costPerW.toFixed(1)}`,              '#94a3b8'],
  ].map(([k, v, c]) => `
    <div class="flex justify-between text-sm">
      <span class="text-gray-400">${k}</span>
      <span class="font-semibold" style="color:${c}">${v}</span>
    </div>`).join('');

  /* Cost breakdown donut bars */
  const pcts = [
    { label: 'Panels',   val: c.panelCost,    color: '#f59e0b' },
    { label: 'Inverter', val: c.inverterCost,  color: '#3b82f6' },
    { label: 'Install',  val: c.labor + c.earthing + c.netMetering, color: '#22c55e' },
    { label: 'Other',    val: c.mountingCost + c.dcWiring + c.acWiring, color: '#8b5cf6' },
  ];
  document.getElementById('costBars').innerHTML = pcts.map(p => {
    const pct = ((p.val / c.total) * 100).toFixed(0);
    return `
    <div class="mb-2">
      <div class="flex justify-between text-xs mb-1">
        <span class="text-gray-400">${p.label}</span>
        <span style="color:${p.color};font-weight:600">${pct}% · Rs.${Math.round(p.val / 1000)}K</span>
      </div>
      <div class="prog-track">
        <div class="prog-fill" style="width:${pct}%;background:${p.color}"></div>
      </div>
    </div>`;
  }).join('');
}


/* ══════════════════════════════════════════════════════════
   RENDER — ROI PANEL  (right sidebar)
   ══════════════════════════════════════════════════════════ */
function renderROI() {
  const c            = calcCosts();
  const monthlySav   = calcMonthlySaving(c.kw);
  const annualSav    = monthlySav * 12;
  const payback      = annualSav > 0 ? c.total / annualSav : 0;
  const monthlyGen   = calcMonthlyGen(c.kw);
  const roiPct       = Math.min((annualSav / c.total) * 100, 100);

  document.getElementById('roiList').innerHTML = [
    ['Monthly generation', `${monthlyGen.toFixed(0)} kWh`,              '#fbbf24'],
    ['Monthly saving',     `Rs.${Math.round(monthlySav).toLocaleString()}`, '#4ade80'],
    ['Annual saving',      `Rs.${Math.round(annualSav / 1000)}K`,       '#4ade80'],
    ['Payback period',     `${payback.toFixed(1)} years`,               '#60a5fa'],
    ['10-yr saving',       `Rs.${Math.round(annualSav * 10 / 1000)}K`,  '#f59e0b'],
  ].map(([k, v, col]) => `
    <div class="metric-row">
      <span class="text-xs text-gray-400">${k}</span>
      <span class="text-sm font-semibold" style="color:${col}">${v}</span>
    </div>`).join('');

  document.getElementById('roi25yr').textContent = `Rs.${Math.round(annualSav * 25 / 1000)}K`;

  /* ROI progress bar — annual ROI as % of total investment */
  document.getElementById('roiBar').style.width     = Math.min(roiPct, 100) + '%';
  document.getElementById('roiPct').textContent     = roiPct.toFixed(1) + '% annual ROI';
}


/* ══════════════════════════════════════════════════════════
   RENDER — EMI FINANCING CALCULATOR  (right sidebar)
   Calculates monthly payment for bank solar financing.
   ══════════════════════════════════════════════════════════ */
function renderEMI() {
  const c           = calcCosts();
  const dpPct       = getDownPaymentPct();
  const downPay     = c.total * (dpPct / 100);
  const loanAmt     = c.total - downPay;
  const ratePct     = getLoanRatePct();
  const months      = getLoanMonths();
  const emi         = calcEMI(loanAmt, ratePct, months);
  const totalPayable = emi * months + downPay;
  const totalInterest = totalPayable - c.total;

  document.getElementById('dpDisplay').textContent  = `${dpPct}%  (Rs.${Math.round(downPay / 1000)}K)`;
  document.getElementById('emiAmount').textContent  = `Rs.${Math.round(emi).toLocaleString()}/mo`;
  document.getElementById('emiDetails').innerHTML   = [
    ['Loan amount',      `Rs.${Math.round(loanAmt / 1000)}K`],
    ['Markup rate',      `${ratePct}% p.a.`],
    ['Tenure',           `${months} months`],
    ['Total interest',   `Rs.${Math.round(totalInterest / 1000)}K`],
    ['Total payable',    `Rs.${Math.round(totalPayable / 1000)}K`],
  ].map(([k, v]) => `
    <div class="flex justify-between text-xs py-1">
      <span class="text-gray-400">${k}</span>
      <span class="text-white font-medium">${v}</span>
    </div>`).join('');
}


/* ══════════════════════════════════════════════════════════
   MASTER RECALCULATE — fires on any input change
   ══════════════════════════════════════════════════════════ */
function recalculate() {
  renderPanelCards();
  renderInverterCards();
  renderCostTable();
  renderSummary();
  renderROI();
  renderEMI();
  renderNetMetering();   /* ← net metering section (after ROI so payback can be updated) */

  /* Subtitle */
  const c = calcCosts();
  document.getElementById('subTitle').textContent =
    `${c.kw} kW system · ${c.panel.brand} · ${c.inverter.brand} · Rs.${Math.round(c.total / 1000)}K est.`;

  /* Show no-data banner */
  if (appliances.length === 0) document.getElementById('noBanner').classList.remove('hidden');
  else                          document.getElementById('noBanner').classList.add('hidden');
}
window.recalculate = recalculate;


/* ══════════════════════════════════════════════════════════
   RENDER — NET METERING EARNINGS SECTION
   Shows/hides the section based on the net metering toggle,
   calls SA.NetMeter.renderSummary() + SA.NetMeter.render(),
   and updates the payback period in the ROI panel to use
   the net-metering-adjusted figure instead of the old
   simple-savings estimate.
   ══════════════════════════════════════════════════════════ */
function renderNetMetering() {
  const section = document.getElementById('sa-nm-section');
  if (!section) return;

  /* Hide section when net metering toggle is off */
  if (!includeNetMetering()) {
    section.style.display = 'none';
    return;
  }

  const kw   = getSystemKw();
  const sel  = document.getElementById('citySelect');
  const city = sel ? sel.value : 'Karachi';

  /* Monthly consumption: use real appliance data when available,
     otherwise estimate from system generation (sized to match load). */
  const monthly = appliances.length > 0
    ? appliances.reduce(
        (s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30,
        0
      )
    : calcMonthlyGen(kw);

  /* Run the net metering model */
  const data = SA.SolarModel.netMetering(kw, city, monthly);

  /* Show section and render both sub-components */
  section.style.display = '';
  SA.NetMeter.renderSummary('#sa-nm-summary', data);
  SA.NetMeter.render('#sa-nm-table', kw, city, monthly);

  /* ── Update payback period in the ROI panel ──────────────
     renderROI() already ran above (simple savings estimate).
     We find the "Payback period" metric-row (4th row, index 3)
     and overwrite its value with the net-metering payback.      */
  const roiRows = document.querySelectorAll('#roiList .metric-row');
  const paybackRow = roiRows[3];
  if (paybackRow && data.simplePayback !== null) {
    const valEl = paybackRow.querySelector('span:last-child');
    if (valEl) valEl.textContent = `${data.simplePayback} years`;
  }
}
window.renderNetMetering = renderNetMetering;


/* ══════════════════════════════════════════════════════════
   TOGGLE — MONTHLY BREAKDOWN TABLE
   Expand / collapse the 12-month table below the summary bar.
   ══════════════════════════════════════════════════════════ */
function toggleNMBreakdown() {
  const breakdown = document.getElementById('sa-nm-breakdown');
  const btn       = document.getElementById('sa-nm-toggle-btn');
  const label     = document.getElementById('sa-nm-toggle-label');
  const chevron   = document.getElementById('sa-nm-chevron');
  if (!breakdown) return;

  const isOpen = breakdown.style.display !== 'none';

  breakdown.style.display = isOpen ? 'none' : '';
  btn.classList.toggle('open', !isOpen);
  btn.setAttribute('aria-expanded', String(!isOpen));
  if (label)   label.textContent = isOpen ? 'Show monthly breakdown' : 'Hide monthly breakdown';
  if (chevron) chevron.style.transform = isOpen ? '' : 'rotate(180deg)';
}
window.toggleNMBreakdown = toggleNMBreakdown;


/* ══════════════════════════════════════════════════════════
   INIT — seed system size from appliance data then render
   ══════════════════════════════════════════════════════════ */
(function init() {
  /* Pre-select system size based on appliance load */
  const recommended  = getRecommendedKw();
  const kwSelect     = document.getElementById('systemKw');
  if (kwSelect) kwSelect.value = recommended;

  /* Render initial state */
  renderPackageButtons();
  recalculate();
  /* Auto-select recommended system into the standard package */
  selectedBatId = undefined; /* unused here; avoid stale ref */

  /* Show "Save Report" button only for signed-in users */
  if (typeof SA !== 'undefined' && SA.API && SA.API.isLoggedIn()) {
    const saveArea = document.getElementById('saveReportArea');
    if (saveArea) saveArea.style.display = '';
  }
}());


/* ══════════════════════════════════════════════════════════
   SAVE REPORT — persists current estimate to PostgreSQL
   Called by the "Save Report" button in the summary card.
   ══════════════════════════════════════════════════════════ */
async function saveCostReport() {
  if (typeof SA === 'undefined' || !SA.API || !SA.API.isLoggedIn()) {
    SAApp.showToast('Please sign in to save reports', 'error');
    return;
  }

  const btn = document.getElementById('saveReportBtn');
  if (btn) { btn.textContent = 'Saving…'; btn.disabled = true; }

  try {
    const c            = calcCosts();
    const city         = document.getElementById('citySelect')?.value || 'Karachi';
    const monthlySav   = calcMonthlySaving(c.kw);
    const monthlyGen   = calcMonthlyGen(c.kw);
    const paybackYrs   = monthlySav > 0 ? c.total / (monthlySav * 12) : 0;
    /* Pakistan grid emission factor ≈ 0.4 kg CO₂ per kWh */
    const annualCO2    = monthlyGen * 12 * 0.4;

    /* Monthly consumption: from appliances if available, else match generation */
    const monthlyKwh   = appliances.length > 0
      ? appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0)
      : monthlyGen;

    await SA.API.saveReport({
      title:          `${c.kw} kW System — ${c.panel.brand}`,
      city,
      system_kw:      c.kw,
      monthly_kwh:    parseFloat(monthlyKwh.toFixed(2)),
      system_cost:    Math.round(c.total),
      monthly_saving: Math.round(monthlySav),
      payback_years:  parseFloat(paybackYrs.toFixed(2)),
      annual_co2_kg:  parseFloat(annualCO2.toFixed(1)),
      panel_brand:    c.panel.brand,
      inverter_brand: c.inverter.brand,
      report_json: {
        system_kw:     c.kw,
        panel_count:   c.panelCount,
        panel_brand:   c.panel.brand,
        panel_watt:    c.panel.watt,
        panel_tier:    selectedPanelId,
        inverter_brand: c.inverter.brand,
        inverter_tier:  selectedInverterId,
        mounting:       getMountingKey(),
        net_metering:   includeNetMetering(),
        cost_breakdown: {
          panels:    Math.round(c.panelCost),
          inverter:  Math.round(c.inverterCost),
          mounting:  Math.round(c.mountingCost),
          dc_wiring: Math.round(c.dcWiring),
          ac_wiring: Math.round(c.acWiring),
          earthing:  Math.round(c.earthing),
          net_meter: Math.round(c.netMetering),
          labor:     Math.round(c.labor),
          total:     Math.round(c.total),
        },
        roi: {
          monthly_gen_kwh: parseFloat(monthlyGen.toFixed(1)),
          monthly_saving:  Math.round(monthlySav),
          annual_saving:   Math.round(monthlySav * 12),
          payback_years:   parseFloat(paybackYrs.toFixed(2)),
        },
        appliance_count: appliances.length,
        city,
        saved_at: new Date().toISOString(),
      },
    });

    SAApp.showToast('✅ Report saved to your account!', 'success');
  } catch (err) {
    SAApp.showToast('❌ ' + (err.message || 'Failed to save report'), 'error');
  } finally {
    if (btn) {
      btn.innerHTML = `<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4"/>
      </svg> Save Report`;
      btn.disabled = false;
    }
  }
}
window.saveCostReport = saveCostReport;
