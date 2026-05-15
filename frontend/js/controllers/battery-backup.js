/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — BATTERY BACKUP CONTROLLER
   Reads night load from saved appliances (via category-based
   NIGHT_RATIO table), recommends battery bank size, and
   renders 21st.dev-style cards for 4 battery technologies.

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
const appliances = SA.ApplianceModel.load();
const { RATE }   = SA.CONSTANTS;

/* ── Night usage ratio by appliance category ─────────────────── */
/* Fraction of each category's daily load that runs at night.
   Based on typical Pakistani household usage patterns. */
const NIGHT_RATIO = {
  cooling:       0.65,  /* AC + fans run through the night     */
  lighting:      0.85,  /* primarily evening / night           */
  entertainment: 0.55,  /* evening TV, devices                 */
  kitchen:       0.20,  /* fridge runs 24/7; cooking is daytime */
  washing:       0.05,  /* almost never used at night          */
  pumping:       0.00,  /* day use only                        */
  heating:       0.45,  /* some night heating in winter        */
  other:         0.40,
};

/* ── Battery technology catalogue ────────────────────────────── */
/* Each entry is a complete technology spec.
   voltage × ah / 1000 = gross kWh per unit.
   usable = gross × dod × eff (round-trip efficiency). */
const BATTERIES = [
  {
    id:           'lead-acid',
    name:         'Lead-Acid',
    model:        '12V / 200Ah',
    desc:         'Most affordable entry point. Proven technology available at every hardware store in Pakistan. Requires periodic water top-ups every 2–3 months.',
    voltage:      12,
    ah:           200,
    dod:          0.50,   /* 50% depth of discharge                 */
    eff:          0.85,   /* round-trip charge/discharge efficiency  */
    pricePerUnit: 15000,  /* Rs per battery unit                     */
    lifeCycles:   500,
    lifeYears:    '3–5 yrs',
    weight:       '55 kg/unit',
    color:        '#22c55e',
    tags:         ['Budget', 'Widely available', 'Maintenance needed'],
  },
  {
    id:           'agm',
    name:         'AGM',
    model:        '12V / 200Ah',
    desc:         'Absorbed Glass Mat — sealed and spill-proof. Better cycle life than flooded lead-acid with zero water maintenance required.',
    voltage:      12,
    ah:           200,
    dod:          0.60,
    eff:          0.87,
    pricePerUnit: 22000,
    lifeCycles:   800,
    lifeYears:    '5–7 yrs',
    weight:       '60 kg/unit',
    color:        '#3b82f6',
    tags:         ['Maintenance-free', 'Sealed', 'Mid-range'],
  },
  {
    id:           'gel',
    name:         'Gel Battery',
    model:        '12V / 200Ah',
    desc:         'Gel electrolyte provides excellent deep-cycle performance and superior thermal tolerance — important for hot Pakistani summers.',
    voltage:      12,
    ah:           200,
    dod:          0.60,
    eff:          0.87,
    pricePerUnit: 20000,
    lifeCycles:   750,
    lifeYears:    '5–7 yrs',
    weight:       '58 kg/unit',
    color:        '#8b5cf6',
    tags:         ['Heat resistant', 'Deep-cycle', 'Sealed'],
  },
  {
    id:           'lithium-lfp',
    name:         'Lithium LFP',
    model:        '48V / 100Ah',
    desc:         'Lithium Iron Phosphate — safest lithium chemistry. Lightweight, 8× longer life than lead-acid, best total cost of ownership over 10+ years.',
    voltage:      48,
    ah:           100,
    dod:          0.85,
    eff:          0.97,
    pricePerUnit: 85000,
    lifeCycles:   4000,
    lifeYears:    '10–15 yrs',
    weight:       '48 kg/unit',
    color:        '#f59e0b',
    tags:         ['Premium', 'Best ROI', 'Lightweight'],
  },
];

/* Currently selected battery technology */
let selectedBatId = 'lithium-lfp';


/* ══════════════════════════════════════════════════════════
   INPUT READERS
   ══════════════════════════════════════════════════════════ */

function getNightHours() {
  return parseFloat(document.getElementById('nightHours').value) || 12;
}

function getNightPct() {
  return parseFloat(document.getElementById('nightPct').value) / 100;
}

function getDailyKwh() {
  if (appliances.length === 0) return 22; /* demo: typical 5 kW home */
  return appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
}

/* Night kWh = daily × night percentage (set by slider) */
function getNightKwh() {
  return getDailyKwh() * getNightPct();
}

/* Average kW draw during night hours */
function getNightLoadKw() {
  const h = getNightHours();
  return h > 0 ? getNightKwh() / h : 0;
}

/* Auto-calculate night percentage from appliance categories.
   Used once on init to seed the slider to a sensible default. */
function calcAutoNightPct() {
  if (appliances.length === 0) return 60; /* demo default */
  const daily = getDailyKwh();
  if (!daily) return 60;
  const nightKwh = appliances.reduce((s, a) => {
    const ratio = NIGHT_RATIO[a.cat] ?? 0.40;
    return s + (a.qty * a.watt * a.hours / 1000) * ratio;
  }, 0);
  return Math.round(Math.min((nightKwh / daily) * 100, 90));
}


/* ══════════════════════════════════════════════════════════
   BATTERY SIZING ENGINE
   ══════════════════════════════════════════════════════════ */

/* Returns all derived metrics for one battery technology */
function calcBatData(bat) {
  const nightKwh    = getNightKwh();
  const nightHours  = getNightHours();
  const nightLoadKw = getNightLoadKw();

  /* Gross kWh stored per battery unit */
  const batKwh      = (bat.voltage * bat.ah) / 1000;
  /* Usable kWh after depth-of-discharge and round-trip efficiency losses */
  const usableKwh   = batKwh * bat.dod * bat.eff;
  /* Units needed to cover full night energy requirement */
  const count       = Math.max(1, Math.ceil(nightKwh / usableKwh));

  const totalKwh    = count * batKwh;
  const totalUsable = count * usableKwh;
  const cost        = count * bat.pricePerUnit;
  const installCost = count * 3000; /* Rs.3,000 wiring/install per unit */

  /* Actual backup duration given selected count */
  const backupHours = nightLoadKw > 0 ? totalUsable / nightLoadKw : 0;

  /* Cost effectiveness metric */
  const costPerCycle = cost / bat.lifeCycles;

  /* Annual electricity saving = night kWh fully offset from grid */
  const annualSaving = nightKwh * 365 * RATE;
  const payback      = annualSaving > 0 ? (cost + installCost) / annualSaving : 0;

  return {
    ...bat,
    batKwh, usableKwh, count,
    totalKwh, totalUsable, cost, installCost,
    backupHours, costPerCycle, annualSaving, payback,
  };
}

/* Choose recommended battery: LFP for loads ≥ 4 kWh, lead-acid otherwise */
function getRecommendedId() {
  return getNightKwh() >= 4 ? 'lithium-lfp' : 'lead-acid';
}


/* ══════════════════════════════════════════════════════════
   RENDER — NIGHT LOAD SUMMARY BAR
   ══════════════════════════════════════════════════════════ */
function renderNightSummary() {
  const nightKwh = getNightKwh();
  const nightKw  = getNightLoadKw();
  const daily    = getDailyKwh();
  const pct      = Math.round(getNightPct() * 100);

  document.getElementById('s_nightKwh').textContent = nightKwh.toFixed(1) + ' kWh';
  document.getElementById('s_nightKw').textContent  = nightKw.toFixed(2) + ' kW';
  document.getElementById('s_nightHrs').textContent = getNightHours() + ' hrs';
  document.getElementById('s_dayKwh').textContent   = (daily - nightKwh).toFixed(1) + ' kWh';
  document.getElementById('pctDisplay').textContent = pct + '%';

  /* Day/night split bar */
  document.getElementById('splitNight').style.width = pct + '%';

  /* Page subtitle */
  document.getElementById('subTitle').textContent =
    `${appliances.length || 'Demo'} appliances · ${nightKwh.toFixed(1)} kWh night load · ${getNightHours()}hr backup target`;

  /* No-data banner */
  if (appliances.length === 0) document.getElementById('noBanner').classList.remove('hidden');
  else                          document.getElementById('noBanner').classList.add('hidden');
}


/* ══════════════════════════════════════════════════════════
   RENDER — APPLIANCE NIGHT BREAKDOWN TABLE
   ══════════════════════════════════════════════════════════ */
function renderApplianceTable() {
  /* Use real appliances, or demo list when none are saved */
  const list = appliances.length > 0 ? appliances : getDemoAppliances();
  document.getElementById('appNightBody').innerHTML = list.map(a => {
    const ratio    = NIGHT_RATIO[a.cat] ?? 0.40;
    const dailyKwh = (a.qty * a.watt * a.hours) / 1000;
    const nightKwh = dailyKwh * ratio;
    const pct      = Math.round(ratio * 100);
    const col      = SA.CONSTANTS.CAT_COLORS[a.cat] || '#64748b';
    return `
    <tr class="night-table-row">
      <td class="py-2.5 pr-3">
        <span class="text-sm font-medium text-white">${a.name || a.cat}</span>
        <span class="ml-2 text-xs px-2 py-0.5 rounded-full"
              style="background:${col}18;color:${col};border:1px solid ${col}30">${a.cat}</span>
      </td>
      <td class="py-2.5 pr-4 text-right text-xs text-gray-400 whitespace-nowrap">${a.qty}×${a.watt}W</td>
      <td class="py-2.5 pr-3">
        <div class="flex items-center justify-end gap-2">
          <div class="night-bar-track">
            <div class="night-bar-fill" style="width:${pct}%;background:${col}"></div>
          </div>
          <span class="text-xs font-semibold" style="color:${col};min-width:30px;text-align:right">${pct}%</span>
        </div>
      </td>
      <td class="py-2.5 text-right text-sm font-semibold text-white whitespace-nowrap">${nightKwh.toFixed(2)} kWh</td>
    </tr>`;
  }).join('');
}

/* Fallback demo appliance list */
function getDemoAppliances() {
  return [
    { name: 'Split AC (1.5 Ton)', cat: 'cooling',       qty: 1, watt: 1500, hours: 8  },
    { name: 'Ceiling Fans',        cat: 'cooling',       qty: 4, watt: 75,   hours: 10 },
    { name: 'LED Lights',          cat: 'lighting',      qty: 10,watt: 10,   hours: 6  },
    { name: 'LED Television',      cat: 'entertainment', qty: 1, watt: 120,  hours: 4  },
    { name: 'Refrigerator',        cat: 'kitchen',       qty: 1, watt: 150,  hours: 24 },
    { name: 'Mobile Chargers',     cat: 'other',         qty: 4, watt: 10,   hours: 4  },
  ];
}


/* ══════════════════════════════════════════════════════════
   RENDER — BATTERY CARDS  (21st.dev Integrations pattern)
   ══════════════════════════════════════════════════════════ */
function renderBatteryCards() {
  const recId = getRecommendedId();
  document.getElementById('recBadge').classList.remove('hidden');
  document.getElementById('batCards').innerHTML = BATTERIES.map(bat => {
    const d     = calcBatData(bat);
    const isRec = bat.id === recId;
    const isSel = bat.id === selectedBatId;
    return `
    <div class="bat-card${isRec ? ' recommended' : ''}${isSel ? ' selected' : ''}"
         onclick="selectBattery('${bat.id}')" tabindex="0" role="button" aria-pressed="${isSel}">

      ${isRec ? `<div class="absolute top-0 right-0">
        <span class="text-xs px-2.5 py-1 rounded-bl-xl font-bold"
              style="background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff">Best Fit</span>
      </div>` : ''}

      <!-- *:size-10 icon -->
      <div class="bat-icon" style="background:${bat.color}18;border:1px solid ${bat.color}30">
        ${getBatIcon(bat.id, bat.color)}
      </div>

      <!-- space-y-2 py-6 -->
      <div class="bat-body">
        <p class="bat-title" style="color:${isRec ? bat.color : '#fff'}">${bat.name}</p>
        <p class="text-xs font-medium" style="color:${bat.color}bb">${bat.model}</p>
        <p class="bat-desc">${bat.desc}</p>
        <div class="flex flex-wrap gap-1.5 mt-2">
          ${bat.tags.map(t => `
          <span class="text-xs px-2 py-0.5 rounded-full font-medium"
                style="background:${bat.color}15;color:${bat.color};border:1px solid ${bat.color}30">${t}</span>`).join('')}
        </div>
      </div>

      <!-- border-t border-dashed pt-6 -->
      <div class="bat-footer">
        <div>
          <p class="text-xs text-gray-400">${d.count} unit${d.count !== 1 ? 's' : ''} · ${d.backupHours.toFixed(1)} hrs backup</p>
          <p class="text-sm font-bold text-white">Rs.${Math.round(d.cost / 1000)}K total</p>
        </div>
        <!-- variant="secondary" size="sm" gap-1 pr-2 -->
        <button class="bat-btn${isSel ? ' active-btn' : ''}"
                onclick="selectBattery('${bat.id}');event.stopPropagation()">
          ${isSel ? 'Selected' : 'Select'}
          <!-- ChevronRight !size-3.5 opacity-50 -->
          <svg class="chevron" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
          </svg>
        </button>
      </div>
    </div>`;
  }).join('');
}

/* Per-technology icon SVG (inline, no external deps) */
function getBatIcon(id, color) {
  const stroke = `fill="none" viewBox="0 0 24 24" stroke="${color}" stroke-width="1.8"`;
  switch (id) {
    case 'lead-acid':
      /* Classic battery shape */
      return `<svg class="w-5 h-5" ${stroke}>
        <rect x="2" y="7" width="16" height="11" rx="2"/>
        <path stroke-linecap="round" d="M20 10v5"/>
        <path stroke-linecap="round" d="M7 11v3M10 11v3"/>
      </svg>`;
    case 'agm':
      /* Battery + check mark (sealed / maintenance-free) */
      return `<svg class="w-5 h-5" ${stroke}>
        <rect x="2" y="7" width="16" height="11" rx="2"/>
        <path stroke-linecap="round" d="M20 10v5"/>
        <path stroke-linecap="round" stroke-linejoin="round" d="M7 12.5l2 2 4-4"/>
      </svg>`;
    case 'gel':
      /* Battery + droplet (gel electrolyte) */
      return `<svg class="w-5 h-5" ${stroke}>
        <rect x="2" y="7" width="16" height="11" rx="2"/>
        <path stroke-linecap="round" d="M20 10v5"/>
        <path stroke-linecap="round" stroke-linejoin="round" d="M10 10.5c0 0-2 1.5-2 2.8a2 2 0 004 0C12 12 10 10.5 10 10.5z"/>
      </svg>`;
    case 'lithium-lfp':
      /* Lightning bolt (premium / high-energy) */
      return `<svg class="w-5 h-5" ${stroke}>
        <path stroke-linecap="round" stroke-linejoin="round"
              d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
      </svg>`;
    default:
      return `<svg class="w-5 h-5" ${stroke}><rect x="2" y="7" width="16" height="11" rx="2"/></svg>`;
  }
}


/* ══════════════════════════════════════════════════════════
   SELECT BATTERY — updates state + re-renders dependents
   ══════════════════════════════════════════════════════════ */
function selectBattery(id, silent = false) {
  selectedBatId = id;
  renderBatteryCards();
  renderDetail();
  renderRecommendation();
  renderAutonomy();
  renderFinancials();
  if (!silent)
    document.getElementById('detailPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}


/* ══════════════════════════════════════════════════════════
   RENDER — DETAIL PANEL (selected battery)
   ══════════════════════════════════════════════════════════ */
function renderDetail() {
  const bat = BATTERIES.find(b => b.id === selectedBatId);
  const d   = calcBatData(bat);

  document.getElementById('detailTitle').textContent =
    `${bat.name} · ${bat.model} · ${d.count} Unit${d.count !== 1 ? 's' : ''}`;
  document.getElementById('detailBadge').textContent = `${d.backupHours.toFixed(1)} hrs backup`;

  /* Left column — technical specs */
  const specRows = [
    ['Technology',          bat.name],
    ['Unit Model',          bat.model],
    ['Units Required',      `${d.count} batteries`],
    ['Gross Capacity',      `${d.totalKwh.toFixed(1)} kWh`],
    ['Usable Capacity',     `${d.totalUsable.toFixed(2)} kWh`],
    ['Depth of Discharge',  `${Math.round(bat.dod * 100)}%`],
    ['Round-trip Eff.',     `${Math.round(bat.eff * 100)}%`],
    ['Backup Duration',     `${d.backupHours.toFixed(1)} hours`],
    ['Cycle Life',          `${bat.lifeCycles.toLocaleString()} cycles`],
    ['Estimated Lifespan',  bat.lifeYears],
    ['Weight',              bat.weight],
  ];
  document.getElementById('specList').innerHTML = specRows.map(([k, v]) => `
    <div class="metric-row">
      <span class="text-xs text-gray-400">${k}</span>
      <span class="text-sm font-medium text-white text-right">${v}</span>
    </div>`).join('');

  /* Right column — cost breakdown */
  const costRows = [
    [`${d.count} × ${bat.name}`,  `Rs.${Math.round(d.cost / 1000)}K`,         true],
    ['Wiring & Installation',      `Rs.${Math.round(d.installCost / 1000)}K`,  true],
    ['BMS / Controller',           bat.id === 'lithium-lfp' ? 'Included' : 'N/A', true],
    ['Total Investment',           `Rs.${Math.round((d.cost + d.installCost) / 1000)}K`, false],
  ];
  document.getElementById('costList').innerHTML = costRows.map(([k, v, sm]) => `
    <div class="metric-row${!sm ? ' border-t border-solar-500/20 mt-1' : ''}">
      <span class="text-xs ${sm ? 'text-gray-400' : 'font-semibold text-white'}">${k}</span>
      <span class="text-sm ${sm ? 'text-white' : 'font-bold gradient-text'}">${v}</span>
    </div>`).join('');

  /* Backup coverage bar */
  const targetHrs = getNightHours();
  const coverPct  = Math.min((d.backupHours / targetHrs) * 100, 100);
  document.getElementById('coverBar').style.width      = coverPct + '%';
  document.getElementById('coverBar').style.background = coverPct >= 100
    ? 'linear-gradient(90deg,#4ade80,#22c55e)'
    : 'linear-gradient(90deg,#fbbf24,#f97316)';
  document.getElementById('coverPct').textContent  = d.backupHours.toFixed(1) + ' hrs';
  document.getElementById('coverPct').style.color  = coverPct >= 100 ? '#4ade80' : '#fbbf24';
  document.getElementById('genLabel').textContent  = `Backup: ${d.backupHours.toFixed(1)} hrs`;
  document.getElementById('loadLabel').textContent = `Target: ${targetHrs} hrs`;
}


/* ══════════════════════════════════════════════════════════
   RENDER — RECOMMENDATION BOX (right sidebar)
   ══════════════════════════════════════════════════════════ */
function renderRecommendation() {
  const recId = getRecommendedId();
  const bat   = BATTERIES.find(b => b.id === recId);
  const d     = calcBatData(bat);

  document.getElementById('recName').textContent  = bat.name;
  document.getElementById('recModel').textContent = `${d.count} × ${bat.model}`;
  document.getElementById('recReason').textContent =
    `Based on ${getNightKwh().toFixed(1)} kWh night load over ${getNightHours()} hours`;

  document.getElementById('recStats').innerHTML = [
    ['Backup duration',  `${d.backupHours.toFixed(1)} hours`,              bat.color],
    ['Total investment', `Rs.${Math.round((d.cost + d.installCost) / 1000)}K`, '#60a5fa'],
    ['Cost / cycle',     `Rs.${d.costPerCycle.toFixed(0)}`,                '#a78bfa'],
    ['Lifespan',          bat.lifeYears,                                   '#4ade80'],
  ].map(([k, v, c]) => `
    <div class="flex justify-between text-sm">
      <span class="text-gray-400">${k}</span>
      <span class="font-semibold" style="color:${c}">${v}</span>
    </div>`).join('');

  /* Budget alternative note */
  const budgetBat = BATTERIES.find(b => b.id === 'lead-acid');
  const budgetD   = calcBatData(budgetBat);
  if (recId !== 'lead-acid') {
    document.getElementById('budgetNote').innerHTML =
      `<span class="text-gray-400">Budget alternative:</span>
       <span class="font-medium text-green-400">${budgetD.count} × Lead-Acid
       — Rs.${Math.round(budgetD.cost / 1000)}K</span>`;
    document.getElementById('budgetRow').classList.remove('hidden');
  } else {
    document.getElementById('budgetRow').classList.add('hidden');
  }
}


/* ══════════════════════════════════════════════════════════
   RENDER — AUTONOMY COMPARISON BARS (right sidebar)
   Shows backup hours for each battery technology side-by-side.
   ══════════════════════════════════════════════════════════ */
function renderAutonomy() {
  const targetHours = getNightHours();
  const allData     = BATTERIES.map(b => calcBatData(b));
  const maxHours    = Math.max(...allData.map(d => d.backupHours), targetHours);

  document.getElementById('autonomyList').innerHTML = allData.map(d => {
    const pct = Math.min((d.backupHours / maxHours) * 100, 100);
    const ok  = d.backupHours >= targetHours;
    return `
    <div class="mb-3 last:mb-0">
      <div class="flex justify-between text-xs mb-1">
        <span class="font-medium text-white">${d.name}
          <span class="text-gray-500 font-normal ml-1">${d.count}×${d.model}</span>
        </span>
        <span style="color:${ok ? '#4ade80' : '#fbbf24'};font-weight:600">${d.backupHours.toFixed(1)} hrs</span>
      </div>
      <div class="prog-track">
        <div class="prog-fill" style="width:${pct}%;background:${d.color}"></div>
      </div>
      <div class="flex justify-between text-xs mt-0.5 text-gray-500">
        <span>Rs.${Math.round(d.cost / 1000)}K</span>
        <span>${ok ? '✓ Meets target' : `${(targetHours - d.backupHours).toFixed(1)} hrs short`}</span>
      </div>
    </div>`;
  }).join('');
}


/* ══════════════════════════════════════════════════════════
   RENDER — FINANCIAL PANEL (right sidebar)
   ══════════════════════════════════════════════════════════ */
function renderFinancials() {
  const bat = BATTERIES.find(b => b.id === selectedBatId);
  const d   = calcBatData(bat);

  document.getElementById('finList').innerHTML = [
    ['Battery units',    `${d.count} × ${bat.name}`,                                 ''],
    ['Battery cost',     `Rs.${Math.round(d.cost / 1000)}K`,                         ''],
    ['Installation',     `Rs.${Math.round(d.installCost / 1000)}K`,                  ''],
    ['Cost per cycle',   `Rs.${d.costPerCycle.toFixed(0)}`,                          'text-blue-400'],
    ['Annual saving',    `Rs.${Math.round(d.annualSaving / 1000)}K`,                 'text-green-400'],
    ['Payback period',   `${d.payback.toFixed(1)} years`,                            'text-solar-400'],
  ].map(([k, v, c]) => `
    <div class="metric-row">
      <span class="text-xs text-gray-400">${k}</span>
      <span class="text-sm font-semibold ${c || 'text-white'}">${v}</span>
    </div>`).join('');

  /* Lifetime saving over 25 years */
  document.getElementById('fin25yr').textContent =
    `Rs.${Math.round(d.annualSaving * 25 / 1000)}K`;
}


/* ══════════════════════════════════════════════════════════
   MASTER RECALCULATE — called on any input change
   ══════════════════════════════════════════════════════════ */
function recalculate() {
  renderNightSummary();
  renderApplianceTable();
  renderBatteryCards();
  renderDetail();
  renderRecommendation();
  renderAutonomy();
  renderFinancials();
}


/* ══════════════════════════════════════════════════════════
   INIT — seed slider from auto-calculated night percentage
   ══════════════════════════════════════════════════════════ */
(function init() {
  const autoPct = calcAutoNightPct();
  document.getElementById('nightPct').value = autoPct;
  /* Auto-select recommended battery on load */
  selectedBatId = getRecommendedId();
  recalculate();
}());
