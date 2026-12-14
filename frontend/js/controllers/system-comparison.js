/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SYSTEM COMPARISON CONTROLLER (FR_07)
   Delegates all solar production, whole-panel sizing, roof
   constraints, official LESCO A-1(a) tariff savings, simple
   payback / no-payback, and 25-year lifecycle ROI to FastAPI
   POST /calculate/compare.

   Renders responsive comparison cards, interactive Chart.js
   bar & 25-year cumulative cashflow line charts (with graceful
   fallback if Chart.js is unavailable), and a full accessible
   tabular equivalent.
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Sidebar.mount('#sa-sidebar-root');

const PACKAGE_TIERS = {
  hybrid_basic: { panel_tier: 'standard', inverter_tier: 'hybrid', mounting_type: 'basic' },
  hybrid:   { panel_tier: 'standard', inverter_tier: 'hybrid', mounting_type: 'anodized' },
  economy:  { panel_tier: 'economy',  inverter_tier: 'local',   mounting_type: 'basic'    },
  standard: { panel_tier: 'standard', inverter_tier: 'growatt', mounting_type: 'anodized' },
  premium:  { panel_tier: 'high-eff', inverter_tier: 'huawei',  mounting_type: 'premium'  },
};

const OPTION_COLORS = [
  { border: '#f59e0b', fill: 'rgba(245, 158, 11, 0.72)', lineFill: 'rgba(245, 158, 11, 0.10)' },
  { border: '#38bdf8', fill: 'rgba(56, 189, 248, 0.72)', lineFill: 'rgba(56, 189, 248, 0.10)' },
  { border: '#4ade80', fill: 'rgba(74, 222, 128, 0.72)', lineFill: 'rgba(74, 222, 128, 0.10)' },
];

let solarPlan = null;
let savedBill = null;
let planSlot = 0;
let activeOptionCount = 2;
let activeBarMetric   = 'monthly_savings';
let latestResult      = null;
let barChartInstance  = null;
let lineChartInstance = null;
let compareSeq        = 0;


function esc(v) {
  return SAApp.escHtml(v == null ? '' : String(v));
}

function fmtPkr(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return 'Unavailable';
  const n = Number(val);
  const sign = n < 0 ? '-' : '';
  return `${sign}PKR ${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
}

function fmtPkrCompact(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return 'Unavailable';
  const n = Number(val);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${sign}PKR ${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000)    return `${sign}PKR ${Math.round(abs / 1000).toLocaleString('en-US')}K`;
  return `${sign}PKR ${Math.round(abs).toLocaleString('en-US')}`;
}

function fmtKwh(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return `${Math.round(Number(val)).toLocaleString('en-US')} kWh`;
}

function showError(msg) {
  const el = document.getElementById('cmpErrorBanner');
  if (!el) return;
  latestResult = null;
  document.getElementById('comparisonCards').replaceChildren();
  document.getElementById('difference').textContent = '';
  document.getElementById('comparisonDetails').hidden = true;
  document.getElementById('householdSummaryLine').textContent = '';
  document.getElementById('cmpTariffBanner').hidden = true;
  document.getElementById('comparisonRoofSummary').hidden = true;
  el.textContent = msg;
  el.classList.remove('hidden');
}

function clearError() {
  const el = document.getElementById('cmpErrorBanner');
  if (!el) return;
  el.textContent = '';
  el.classList.add('hidden');
}

/* ── Control Handlers ──────────────────────────────────────── */

function setOptionCount(count) {
  activeOptionCount = count === 2 ? 2 : 3;
  const b2 = document.getElementById('mode2Btn');
  const b3 = document.getElementById('mode3Btn');
  if (b2) b2.className = activeOptionCount === 2 ? 'sa-btn-primary sa-btn-sm' : 'sa-btn-ghost sa-btn-sm';
  if (b3) b3.className = activeOptionCount === 3 ? 'sa-btn-primary sa-btn-sm' : 'sa-btn-ghost sa-btn-sm';

  const slot2 = document.getElementById('optSlot2');
  const ctrl2 = document.getElementById('opt2Controls');
  const note2 = document.getElementById('opt2DisabledNote');
  if (slot2) slot2.hidden = activeOptionCount === 2;
  if (ctrl2) ctrl2.classList.toggle('hidden', activeOptionCount === 2);
  if (note2) note2.classList.toggle('hidden', activeOptionCount === 3);

  return runComparison();
}
window.setOptionCount = setOptionCount;

function updatePresetLabels() {
  const watts = solarPlan?.panel_watt || 585;
  for (const select of document.querySelectorAll('#optionSlotsGrid select[id$="Size"]')) {
    for (const option of select.options) {
      if (option.value === 'custom') continue;
      const count = SA.SolarModel.panelCount(Number(option.value), watts);
      option.textContent = option.value + ' kW target · ' + count + ' panels';
    }
  }
}

function onSlotSizeChange(idx) {
  const sel = document.getElementById(`opt${idx}Size`)?.value || '5';
  const wrap = document.getElementById(`opt${idx}CustomWrap`);
  if (wrap) wrap.classList.toggle('hidden', sel !== 'custom');
  runComparison();
}
window.onSlotSizeChange = onSlotSizeChange;

function setBarMetric(metric) {
  activeBarMetric = metric;
  document.querySelectorAll('.chart-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.metric === metric);
  });
  if (latestResult) {
    renderBarChart(latestResult);
  }
}
window.setBarMetric = setBarMetric;

/* ── Build Request Payload ─────────────────────────────────── */

function buildSlotOption(idx, panelWatt) {
  const sizeVal = document.getElementById(`opt${idx}Size`)?.value || '5';
  const pkgKey  = document.getElementById(`opt${idx}Package`)?.value || 'standard';
  const tiers   = PACKAGE_TIERS[pkgKey] || PACKAGE_TIERS.standard;
  const opt = {
    panel_tier: tiers.panel_tier,
    inverter_tier: tiers.inverter_tier,
    mounting_type: SA.ApplianceStore.mountingForRoof(solarPlan?.roof_options?.roof_type) || tiers.mounting_type,
  };
  if (sizeVal === 'custom') {
    const panels = Math.max(1, parseInt(document.getElementById(`opt${idx}Panels`)?.value || '6', 10));
    opt.panel_count = panels;
    opt.label = `${panels} × ${panelWatt} W`;
  } else {
    const kw = parseFloat(sizeVal);
    opt.target_ac_kw = kw;
    opt.label = `${kw} kW target`;
  }
  return opt;
}

function buildPayload() {
  const city = solarPlan?.city || 'Lahore';
  const monthlyKwh = solarPlan?.monthly_kwh || 450;
  const panelWatt = solarPlan?.panel_watt || 585;
  const bill = !solarPlan || solarPlan.use_demo_fallback
    ? {provider: 'LESCO', billing_month: '2026-11', sanctioned_load_kw: 2}
    : savedBill;
  const approvedLoad = Number(bill?.sanctioned_load_kw);
  const hasLoad = Number.isFinite(approvedLoad) && approvedLoad > 0;
  const hasMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(bill?.billing_month || '');
  const provider = bill?.provider || 'unknown';
  const options = [];
  for (let i = 0; i < activeOptionCount; i++) options.push(buildSlotOption(i, panelWatt));

  const payload = {
    city,
    monthly_kwh: monthlyKwh,
    panel_watt: panelWatt,
    provider: provider === 'LESCO' && !(hasLoad && hasMonth) ? 'unknown' : provider,
    tariff_category: 'A-1a',
    billing_month: hasMonth ? bill.billing_month : undefined,
    sanctioned_load_kw: hasLoad ? approvedLoad : undefined,
    protection_status: bill?.protection_status || 'unknown',
    self_use_fraction: 0.30,
    annual_om_pkr: 6000,
    self_use_denominator: 'generation',
    export_regime: 'no_export_credit',
    options,
  };

  if (solarPlan) {
    if (payload.panel_watt === solarPlan.panel_watt) {
      Object.assign(payload, solarPlan.panel_dimensions);
      payload.market_panel_id = solarPlan.market_panel?.id;
    }
    payload.performance_ratio = solarPlan.performance_ratio;
    payload.safety_margin = solarPlan.safety_margin;
    if (solarPlan.bill_history?.length) {
      payload.bill_history = solarPlan.bill_history;
      payload.sizing_target = solarPlan.sizing_target;
    }
  }
  Object.assign(payload, solarPlan?.roof_options);
  return payload;
}

/* ── Main API Call ─────────────────────────────────────────── */

async function runComparison() {
  const seq = ++compareSeq;
  document.getElementById('restoreStatus').textContent = '';
  clearError();

  const payload = buildPayload();
  if (!Number.isFinite(payload.monthly_kwh) || payload.monthly_kwh <= 0) {
    showError('Enter a positive shared monthly electricity consumption (kWh/month).');
    return;
  }

  try {
    const res = await SA.API.calculateComparison(payload);
    if (seq !== compareSeq) return;
    latestResult = res;
    renderAll(res);
    return true;
  } catch (err) {
    if (seq !== compareSeq) return;
    showError(err?.message || 'Unable to evaluate comparison. Check that your selected configurations are distinct.');
  }
}
window.runComparison = runComparison;

/* ── Rendering ─────────────────────────────────────────────── */

function renderAll(res) {
  const note = document.getElementById('cmpTariffBanner');
  note.hidden = res.tariff_available;
  const needsBill = res.provider === 'unknown';
  document.getElementById('completeBillDetails').hidden = !needsBill;
  document.getElementById('tariffCoverageNote').hidden = needsBill;
  const roof = res.roof_feasibility;
  const roofSummary = document.getElementById('comparisonRoofSummary');
  roofSummary.hidden = !roof;
  if (roof) {
    const roofType = ({
      flat: 'Level terrace', shed: 'Sloping roof or shed', unspecified: 'Clear roof space',
      terrace_rows: 'Tilted rows on a flat chhat', raised_canopy: 'Raised terrace or carport',
      flush_slope: 'Panels following a sloping roof'
    })[roof.roof_type] || 'Roof';
    const area = roof.gross_area_sqft.toLocaleString(undefined, { maximumFractionDigits: 1 });
    const areaSummary = solarPlan?.roof_input_mode === 'marla' || roof.roof_type === 'marla_plot'
      ? roof.usable_area_sqft.toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' of ' + area + ' ft² estimated for panels'
      : roofType + ' · ' + area + ' ft²';
    const count = roof.max_panels_fit.toLocaleString();
    roofSummary.textContent = areaSummary + ' · Estimated room for ' + count + (roof.max_panels_fit === 1 ? ' panel' : ' panels');
  }
  document.getElementById('comparisonDetails').hidden = false;
  // Update panel badges in slot configurators
  res.options.forEach((opt, i) => {
    const b = document.getElementById(`slot${i}PanelsBadge`);
    if (b) b.textContent = `${opt.feasible_panels} × ${opt.panel_watt}W (${opt.installed_dc_kwp.toFixed(2)} kWp)`;
  });

  const example = !solarPlan || solarPlan.use_demo_fallback;
  const bills = solarPlan?.usage_source === 'bills' || Boolean(solarPlan?.bill_history?.length);
  const entered = solarPlan?.trial_usage || (solarPlan?.manual_monthly_kwh && !bills);
  const source = example ? 'Example household' : solarPlan.bill_amount_estimate ? 'Estimated from bill amount' :
    entered ? 'Entered usage' : bills ? 'Saved bills' : 'Saved appliances';
  document.getElementById('householdSummaryLine').textContent = source + ' · ' + res.city + ' · ' +
    res.monthly_kwh.toLocaleString() + ' units/month';
  const edit = document.getElementById('editUsageSource');
  edit.hidden = example;
  edit.textContent = entered ? 'Edit solar plan' : bills ? 'Edit bills' : 'Edit appliances';
  edit.href = entered ? 'solar-calculator.html' : bills ? 'bill-analyzer.html' : 'appliances.html';
  if (solarPlan?.bill_amount_estimate && SA.ApplianceStore.loadBillAmountTrial()) {
    edit.href = 'solar-calculator.html?source=bills&billAmount=1';
  }

  const horizonBadge = document.getElementById('roiHorizonBadge');
  if (horizonBadge) horizonBadge.textContent = `${res.roi_horizon_years}-Year Nominal Horizon`;

  renderCards(res);
  renderTable(res);
  renderAssumptions(res);

  for (const tab of document.querySelectorAll('.chart-tab')) {
    tab.hidden = !res.tariff_available && tab.dataset.metric !== 'generation';
  }
  document.getElementById('comparisonLineChart').closest('.card').hidden = !res.tariff_available;
  // If tariff is unavailable and user is on a tariff-dependent metric tab, switch to Annual Yield cleanly
  if (!res.tariff_available && activeBarMetric !== 'generation') {
    activeBarMetric = 'generation';
    document.querySelectorAll('.chart-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.metric === 'generation');
    });
  }
  if (document.getElementById('comparisonDetails').open) {
    renderBarChart(res);
    renderLineChart(res);
  }
}

function renderCards(res) {
  const planName = solarPlan ? 'Your plan size' : 'Example plan size';
  const referenceCount = Math.min(res.recommended_panels, res.roof_feasibility?.max_panels_fit ?? Infinity);
  const groups = [];
  for (const [index, option] of res.options.entries()) {
    let name = 'Option ' + (index + 1);
    const delta = option.feasible_panels - referenceCount;
    if (index === planSlot && delta === 0) name = planName;
    if (delta !== 0) name = delta < 0 ? 'Smaller system' : 'Larger system';
    if (groups.some(group => group.names.includes(name))) name = 'Option ' + (index + 1);
    document.getElementById('slot' + index + 'Name').textContent = name;
    const key = [option.feasible_panels, option.panel_watt, option.nominal_inverter_ac_kw,
      option.panel_tier, option.inverter_tier, option.mounting_type, option.total_capex_pkr].join('|');
    const group = groups.find(item => item.key === key);
    if (group) {
      group.names.push(name);
      group.roofLimited ||= option.exceeds_roof_limit;
    } else {
      groups.push({ key, option, names: [name], roofLimited: option.exceeds_roof_limit });
    }
  }
  const baseline = groups.find(group => group.names.includes(planName)) || groups[0];
  const reference = baseline.option;
  const change = value => value === 0 ? 'the same amount' :
    fmtPkr(Math.abs(value)) + (value > 0 ? ' more' : ' less');
  let difference;
  if (groups.length === 1) {
    difference = reference.feasible_panels === 0 ? 'The roof estimate leaves no room for a panel.' :
      'These options give the same installed system and price' +
      (res.options.some(o => o.exceeds_roof_limit) ? ' because of your roof space.' : '.');
  } else {
    difference = groups.filter(group => group !== baseline).map(group => {
      const option = group.option;
      let sentence = group.names.join(' / ') + ' costs ' +
        change(option.total_capex_pkr - reference.total_capex_pkr) +
        ' upfront compared with ' + baseline.names.join(' / ').replace('Your plan size', 'your plan');
      if (res.tariff_available) sentence += ' and saves ' +
        change(Math.round(option.monthly_avg_net_savings_year1_pkr) -
          Math.round(reference.monthly_avg_net_savings_year1_pkr)) + ' per month';
      return sentence + '.';
    }).join(' ');

  }
  document.getElementById('difference').textContent = difference;
  const rows = [
    ['Panel count', o => o.feasible_panels + ' × ' + o.panel_watt + ' W'],
    ['Installed size', o => Number(o.installed_dc_kwp.toFixed(3)) + ' kW'],
    ['Indicative inverter size', o => o.nominal_inverter_ac_kw > 0 ? o.nominal_inverter_ac_kw + ' kW AC' : '—'],
    ['Estimated installed price', o => fmtPkr(o.total_capex_pkr)],
  ];
  if (res.tariff_available) rows.push(
    ['Monthly savings¹', o => fmtPkr(o.monthly_avg_net_savings_year1_pkr)],
    ['Time to recover cost', o => o.payback_label]);
  rows.push(['Estimated yearly generation', o => fmtKwh(o.annual_generation_kwh)]);
  if (res.roof_feasibility) rows.push(['Roof fit', (o, group) => {
    if (o.feasible_panels === 0) return 'No panels fit';
    return group.roofLimited ? 'Limited by roof space' : 'Fits estimated space';
  }]);
  if (solarPlan?.market_panel?.name) rows.push(['Selected panel', () => solarPlan.market_panel.name]);
  if (SA.ApplianceStore.mountingForRoof(solarPlan?.roof_options?.roof_type) ||
      new Set(res.options.map(o => o.mounting_label)).size > 1) {
    rows.push(['Panel supports', o => o.mounting_label]);
  }
  if (new Set(res.options.map(o => o.inverter_tier)).size > 1) rows.push(['Inverter category', o => o.inverter_tier_label]);
  if (!solarPlan?.market_panel?.unit_price && new Set(res.options.map(o => o.panel_tier)).size > 1) {
    rows.splice(2, 0, ['Equipment package', o => ({standard: 'Standard', economy: 'Economy', 'high-eff': 'Premium'})[o.panel_tier] || o.panel_tier]);
  }
  rows.push(
    ['Solar used at home per year', o => fmtKwh(o.annual_self_use_kwh)],
    ['Electricity bought per year', o => fmtKwh(o.annual_import_kwh)],
    ['Surplus exported per year', o => fmtKwh(o.annual_export_kwh)]
  );
  const headings = groups.map(g => '<th scope="col">' + g.names.join(' / ') + '</th>').join('');
  document.getElementById('comparisonCards').innerHTML =
    '<table class="cmp-table"><thead><tr><th scope="col">System</th>' + headings +
    '</tr></thead><tbody>' + rows.map(([label, format]) => '<tr><th scope="row">' + esc(label) +
      '</th>' + groups.map(g => '<td>' + esc(format(g.option, g)) + '</td>').join('') +
      '</tr>').join('') + '</tbody></table>' + (res.tariff_available ?
      '<p class="cmp-foot">¹ First-year average after upkeep, assuming ' +
      esc(Math.round(res.self_use_fraction * 100)) + '% of solar generation is used at home, up to household use. Export credit is excluded.</p>' : '');
  const cards = document.getElementById('comparisonCards');
  if (groups.some(({ option }) => option.feasible_panels > 0 && option.feasible_panels <= 4)) {
    const note = document.createElement('p');
    note.className = 'cmp-foot';
    note.textContent = 'For smaller arrays, ask your installer to check that the panels can reach the proposed inverter’s minimum solar input voltage.';
    cards.append(note);
  }
  for (const group of groups) {
    const option = group.option;
    if (!option.capex_items?.length) continue;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Cost breakdown · ' + group.names.join(' / ');
    details.append(summary);
    const list = document.createElement('dl');
    for (const item of option.capex_items) {
      const label = document.createElement('dt');
      label.textContent = item.label;
      const amount = document.createElement('dd');
      amount.textContent = item.quantity_label + ' · ' + item.unit_price_label + ' · ' + fmtPkr(item.amount_pkr);
      list.append(label, amount);
    }
    const total = document.createElement('p');
    total.textContent = 'Installed total ' + fmtPkr(option.total_capex_pkr) +
      (option.capex_mode === 'user_supplied' ? ' · Dealer quote' : ' · ' + res.price_benchmark_date + ' benchmark, battery priced separately');
    details.append(list, total);
    cards.append(details);
  }
}

function renderTable(res) {
  const thead = document.getElementById('cmpTableHead');
  const tbody = document.getElementById('cmpTableBody');
  if (!thead || !tbody) return;

  thead.innerHTML = `
    <tr>
      <th scope="col">Metric (Unit)</th>
      ${res.options.map((o, idx) => `
        <th scope="col">
          <span class="inline-flex items-center gap-1.5">
            <span class="cmp-card__dot" style="background:${OPTION_COLORS[idx % OPTION_COLORS.length].border}"></span>
            ${esc(o.label)}
          </span>
        </th>
      `).join('')}
    </tr>
  `;

  const rows = [
    ['Whole Panel Count (panels)', o => `${o.feasible_panels} × ${o.panel_watt}W${o.exceeds_roof_limit ? ` (req ${o.requested_panels})` : ''}`],
    ['Installed PV Array Capacity (kWp DC)', o => `${o.installed_dc_kwp.toFixed(3)} kWp DC`],
    ['Indicative Inverter Size (kW AC)', o => `${o.nominal_inverter_ac_kw} kW AC (DC/AC ${o.dc_ac_ratio.toFixed(2)})`],
    ['Roof Fit Planning Status', o => o.roof_fit_status.replaceAll('_', ' ')],
    ['Annual Generation (kWh/yr)', o => `${Math.round(o.annual_generation_kwh).toLocaleString('en-US')} kWh/yr`],
    ['Monthly Avg Generation (kWh/mo)', o => `${Math.round(o.monthly_avg_generation_kwh).toLocaleString('en-US')} kWh/mo`],
    ['Annual Load Coverage (%)', o => `${o.annual_coverage_pct.toFixed(1)}%`],
    ['Annual Self-Use / Export (kWh/yr)', o => `${Math.round(o.annual_self_use_kwh).toLocaleString('en-US')} / ${Math.round(o.annual_export_kwh).toLocaleString('en-US')} kWh`],
    ['Indicative Turnkey CapEx (PKR)', o => `${fmtPkr(o.total_capex_pkr)} (PKR ${Math.round(o.cost_per_watt_pkr)}/W)`],
    ['Year-1 Monthly Avg Net Savings (PKR/mo)', o => o.cost_metrics_available ? fmtPkr(o.monthly_avg_net_savings_year1_pkr) : 'Unavailable'],
    ['Year-1 Annual Net Savings (PKR/yr)', o => o.cost_metrics_available ? fmtPkr(o.annual_net_savings_year1_pkr) : 'Unavailable'],
    ['Bill Reduction (%)', o => o.cost_metrics_available && o.bill_reduction_pct !== null ? `${o.bill_reduction_pct.toFixed(1)}%` : 'Unavailable'],
    ['Simple Payback (Years)', o => o.payback_label],
    ['Cumulative Breakeven Year', o => o.cost_metrics_available ? (o.cumulative_payback_year ? `Year ${o.cumulative_payback_year}` : 'No breakeven in horizon') : 'Unavailable'],
    ['10-Year Net Savings (PKR)', o => o.cost_metrics_available ? fmtPkr(o.net_savings_10yr_pkr) : 'Unavailable'],
    [`${res.roi_horizon_years}-Year Net Lifecycle Savings (PKR)`, o => o.cost_metrics_available ? fmtPkr(o.net_savings_lifecycle_pkr) : 'Unavailable'],
    [`${res.roi_horizon_years}-Year Lifecycle ROI (%)`, o => o.cost_metrics_available && o.lifecycle_roi_pct !== null ? `${o.lifecycle_roi_pct.toFixed(1)}%` : 'Unavailable'],
    ['Annual CO₂ Avoided (kg CO₂e/yr)', o => `${Math.round(o.co2_impact.kg_co2_per_year).toLocaleString('en-US')} kg/yr`],
  ];

  const visibleRows = res.tariff_available ? rows : rows.filter(([, format]) =>
    res.options.some(o => !String(format(o)).startsWith('Unavailable')));
  tbody.innerHTML = visibleRows.map(([label, fn]) => `
    <tr>
      <th scope="row">${esc(label)}</th>
      ${res.options.map(o => `<td>${esc(fn(o))}</td>`).join('')}
    </tr>
  `).join('');
}

function renderAssumptions(res) {
  const aEl = document.getElementById('cmpAssumptionsList');
  const dEl = document.getElementById('cmpDisclaimersList');
  if (aEl) aEl.innerHTML = (res.assumptions || []).map(x => `<li>${esc(x)}</li>`).join('');
  if (dEl) dEl.innerHTML = (res.disclaimers || []).map(x => `<li>${esc(x)}</li>`).join('');
}

/* ── Chart.js Rendering with Graceful Fallback ─────────────── */

function chartThemeColors() {
  const isLight = !document.documentElement.classList.contains('dark');
  return {
    text: isLight ? '#334155' : '#cbd5e1',
    grid: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.08)',
  };
}

function destroyChart(inst) {
  try { if (inst && typeof inst.destroy === 'function') inst.destroy(); } catch (_) { /* ignore */ }
}

function renderBarChart(res) {
  const wrap = document.getElementById('barChartWrap');
  const fallback = document.getElementById('barChartFallback');
  const canvas = document.getElementById('comparisonBarChart');
  const titleEl = document.getElementById('barChartTitle');

  destroyChart(barChartInstance);
  barChartInstance = null;

  if (typeof window.Chart !== 'function' || !canvas) {
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = 'Chart.js did not load. All exact comparison figures remain available in the cards above and the table below.';
      fallback.classList.remove('hidden');
    }
    return;
  }

  const metricMeta = {
    monthly_savings: {
      title: 'Year-1 Monthly Avg Net Savings (PKR/mo)',
      unit: 'PKR/mo',
      needsTariff: true,
      extract: o => o.monthly_avg_net_savings_year1_pkr,
    },
    lifecycle_net: {
      title: `${res.roi_horizon_years}-Year Net Lifecycle Savings (PKR)`,
      unit: 'PKR',
      needsTariff: true,
      extract: o => o.net_savings_lifecycle_pkr,
    },
    lifecycle_roi: {
      title: `${res.roi_horizon_years}-Year Lifecycle ROI (%)`,
      unit: '%',
      needsTariff: true,
      extract: o => o.lifecycle_roi_pct,
    },
    payback: {
      title: 'Simple Payback Period (Years — Lower is Faster)',
      unit: 'years',
      needsTariff: true,
      extract: o => (o.payback_status === 'finite' || o.payback_status === 'exceeds_analysis_horizon') ? o.simple_payback_years : null,
    },
    generation: {
      title: 'Annual Solar Generation (kWh/yr)',
      unit: 'kWh/yr',
      needsTariff: false,
      extract: o => o.annual_generation_kwh,
    },
  };

  const cfg = metricMeta[activeBarMetric] || metricMeta.monthly_savings;
  if (titleEl) titleEl.textContent = cfg.title;

  if (cfg.needsTariff && !res.tariff_available) {
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = `Tariff-dependent metric "${cfg.title}" is unavailable for ${res.provider}. Switch to "Annual Yield (kWh)" to chart production, or review the table below.`;
      fallback.classList.remove('hidden');
    }
    return;
  }

  const values = res.options.map(cfg.extract);
  if (activeBarMetric === 'payback' && values.every(v => v === null)) {
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = 'None of the selected configurations achieve finite simple payback under current assumptions (No payback).';
      fallback.classList.remove('hidden');
    }
    return;
  }

  if (wrap) wrap.classList.remove('hidden');
  if (fallback) fallback.classList.add('hidden');

  const theme = chartThemeColors();
  try {
    barChartInstance = new window.Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: res.options.map(o => `${o.label} (${o.installed_dc_kwp.toFixed(2)} kWp)`),
        datasets: [{
          label: cfg.title,
          data: values.map(v => (v === null || v === undefined ? 0 : v)),
          backgroundColor: res.options.map((_, i) => OPTION_COLORS[i % OPTION_COLORS.length].fill),
          borderColor: res.options.map((_, i) => OPTION_COLORS[i % OPTION_COLORS.length].border),
          borderWidth: 2,
          borderRadius: 8,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const raw = values[ctx.dataIndex];
                if (raw === null || raw === undefined) return 'No payback / Unavailable';
                if (cfg.unit === 'PKR' || cfg.unit === 'PKR/mo') return `${fmtPkr(raw)} (${cfg.unit})`;
                if (cfg.unit === '%') return `${Number(raw).toFixed(1)}%`;
                if (cfg.unit === 'years') return `${Number(raw).toFixed(2)} years`;
                return `${Math.round(Number(raw)).toLocaleString('en-US')} ${cfg.unit}`;
              },
            },
          },
        },
        scales: {
          x: { ticks: { color: theme.text, font: { size: 11 } }, grid: { display: false } },
          y: {
            ticks: {
              color: theme.text,
              font: { size: 11 },
              callback: (v) => {
                if (cfg.unit === 'PKR' || cfg.unit === 'PKR/mo') return fmtPkrCompact(v);
                if (cfg.unit === '%') return `${v}%`;
                if (cfg.unit === 'years') return `${v} yr`;
                return `${Number(v).toLocaleString('en-US')}`;
              },
            },
            grid: { color: theme.grid },
          },
        },
      },
    });
  } catch (err) {
    console.warn('[SystemComparison] Bar chart render failed:', err);
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = 'Chart rendering failed gracefully. Refer to the full tabular comparison below.';
      fallback.classList.remove('hidden');
    }
  }
}

function renderLineChart(res) {
  const wrap = document.getElementById('lineChartWrap');
  const fallback = document.getElementById('lineChartFallback');
  const canvas = document.getElementById('comparisonLineChart');
  const replacements = res.options.flatMap(opt => (opt.lifecycle_cashflow || [])
    .filter(point => point.replacement_cost_pkr > 0)
    .map(point => opt.label + ' · year ' + point.year + ' · ' + fmtPkr(point.replacement_cost_pkr)));
  document.getElementById('replacementNote').textContent = replacements.length
    ? 'The model deducts an estimated inverter replacement from savings. ' + replacements.join(' / ') + '. Actual timing and cost can vary.'
    : '';

  destroyChart(lineChartInstance);
  lineChartInstance = null;

  if (typeof window.Chart !== 'function' || !canvas) {
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = 'Chart.js did not load. Refer to the detailed comparison table below for 10-year and 25-year net return.';
      fallback.classList.remove('hidden');
    }
    return;
  }

  if (!res.tariff_available || !res.options.some(o => (o.lifecycle_cashflow || []).length > 0)) {
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = `25-year cumulative net cashflow (PKR) is unavailable for ${res.provider} because verified electricity tariff rates are not enabled for this utility/case.`;
      fallback.classList.remove('hidden');
    }
    return;
  }

  if (wrap) wrap.classList.remove('hidden');
  if (fallback) fallback.classList.add('hidden');

  const years = ['Yr 0', ...res.options[0].lifecycle_cashflow.map(pt => `Yr ${pt.year}`)];
  const theme = chartThemeColors();

  try {
    lineChartInstance = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: years,
        datasets: res.options.map((opt, idx) => {
          const c = OPTION_COLORS[idx % OPTION_COLORS.length];
          return {
            label: `${opt.label} (${opt.installed_dc_kwp.toFixed(2)} kWp DC)`,
            data: [-opt.total_capex_pkr, ...opt.lifecycle_cashflow.map(pt => pt.cumulative_net_pkr)],
            borderColor: c.border,
            backgroundColor: c.lineFill,
            borderWidth: 2.5,
            pointRadius: [2, ...opt.lifecycle_cashflow.map(pt => pt.replacement_cost_pkr > 0 ? 5 : 2)],
            pointHoverRadius: 5,
            tension: 0.2,
          };
        }),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'bottom',
            labels: { color: theme.text, boxWidth: 12, font: { size: 11 } },
          },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const pt = res.options[ctx.datasetIndex].lifecycle_cashflow[ctx.dataIndex - 1];
                const line = ctx.dataset.label + ': ' + fmtPkr(ctx.parsed.y);
                return pt?.replacement_cost_pkr > 0 ? [line, 'Inverter replacement: ' + fmtPkr(pt.replacement_cost_pkr)] : line;
              },
            },
          },
        },
        scales: {
          x: { ticks: { color: theme.text, maxTicksLimit: 9, font: { size: 11 } }, grid: { color: theme.grid } },
          y: {
            ticks: {
              color: theme.text,
              font: { size: 11 },
              callback: v => fmtPkrCompact(v),
            },
            grid: { color: theme.grid },
          },
        },
      },
    });
  } catch (err) {
    console.warn('[SystemComparison] Line chart render failed:', err);
    if (wrap) wrap.classList.add('hidden');
    if (fallback) {
      fallback.textContent = 'Cumulative cashflow chart failed to render gracefully. Refer to the table below.';
      fallback.classList.remove('hidden');
    }
  }
}

/* ── Re-theme charts when user toggles Dark / Light mode ───── */
const _themeObserver = new MutationObserver(() => {
  if (latestResult) {
    renderBarChart(latestResult);
    renderLineChart(latestResult);
  }
});
_themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

/* ── Initial Bootstrap ─────────────────────────────────────── */
function applyRecommendedSystems(count, maxPanelsFit) {
  const step = 1;
  // Older handoffs may include a measured roof without its calculated limit.
  const roof = solarPlan?.roof_options;
  const fallback = roof?.roof_area_sqft || roof?.roof_length_ft ? count : 200;
  const limit = Math.min(200, maxPanelsFit ?? fallback);
  const counts = [];
  if (count > 1) counts.push(Math.max(1, count - step));
  planSlot = counts.length;
  counts.push(count);
  if (limit > count && (solarPlan || counts.length < 2)) counts.push(Math.min(limit, count + step));
  const goal = SA.ApplianceStore.getPlanningGoal();
  if (counts.length === 1) {
    // For a one-panel hybrid roof, show that a larger request is roof-limited
    // while keeping the chosen supports on both options.
    const fixedMounting = SA.ApplianceStore.mountingForRoof(roof?.roof_type);
    counts.push(goal === 'hybrid' && fixedMounting && count < 200 ? count + 1 : count);
  }

  for (let i = 0; i < 3; i++) {
    let pkg = 'standard';
    if (i >= counts.length) pkg = 'premium';
    if (i === 1 && counts[1] === counts[0]) pkg = 'economy';
    const selector = document.getElementById('opt' + i + 'Package');
    const sameSizeHybrid = goal === 'hybrid' && counts[0] === counts[1];
    selector.querySelector('option[value="hybrid_basic"]').hidden = !sameSizeHybrid;
    selector.value = goal === 'hybrid' ? (sameSizeHybrid && i === 1 ? 'hybrid_basic' : 'hybrid') : pkg;
    selector.disabled = goal === 'hybrid';
    selector.querySelector('option[value="hybrid"]').disabled = goal === 'on-grid';
    document.getElementById('opt' + i + 'Size').value = 'custom';
    document.getElementById('opt' + i + 'Panels').value = counts[i] ?? count;
    document.getElementById('opt' + i + 'CustomWrap').classList.remove('hidden');
  }
  return counts.length;
}

async function restoreRecommendations() {
  const seq = ++compareSeq;
  updatePresetLabels();
  const status = document.getElementById('restoreStatus');
  status.textContent = 'Updating suggested systems…';
  const inputs = buildPayload();
  try {
    if (!(inputs.monthly_kwh > 0)) throw new Error('Enter monthly electricity usage to restore suggested systems.');
    const solar = await SA.API.calculateSolar(inputs.city, [], inputs.monthly_kwh, inputs);
    if (seq !== compareSeq) return;
    const roof = solar.roof_feasibility;
    const count = roof?.feasible_panels ?? solar.panel_count;
    if (count === 0) throw new Error('No panels of this wattage fit the entered roof area. Review your roof area and panel choice in Solar Calculator.');
    if (count > 200) throw new Error('This plan exceeds the comparison limit of 200 panels.');
    const number = applyRecommendedSystems(count, roof?.max_panels_fit);
    if (await setOptionCount(number)) status.textContent = 'Suggested systems restored.';
  } catch (err) {
    if (seq !== compareSeq) return;
    status.textContent = err.message || 'Unable to update suggested systems.';
    showError(status.textContent);
  }
}

async function initComparisonPage() {
  const store = SA.ApplianceStore;
  const scope = store.getSessionKey();
  const query = new URLSearchParams(location.search);
  const last = store.loadSolarHandoff();
  const bills = SA.BillHistoryStore.load();
  const loaded = await store.load();
  if (loaded.stale || store.getSessionKey() !== scope) { location.reload(); return; }

  const appliances = loaded.appliances.filter(item => item.watt > 0 && (item.daily_kwh ?? item.hours_day) > 0);
  const available = [];
  if (bills?.entries.some(entry => entry.units_kwh > 0)) available.push('bills');
  if (appliances.length) available.push('appliances');
  const lastSource = last && (last.usage_source || (last.bill_history_saved_at ? 'bills' : 'appliances'));
  const preferenceKey = 'comparison_usage_source:' + store.getOwnerScope();
  const requested = query.get('source');
  const arriving = query.get('from') === 'solar' && last && (!requested || requested === lastSource);
  const source = arriving ? lastSource :
    [requested, sessionStorage.getItem(preferenceKey), lastSource, ...available].find(value => available.includes(value));
  const choices = document.getElementById('comparisonSources');
  choices.hidden = available.length < 2 && !(arriving && available.some(value => value !== source));
  for (const link of choices.querySelectorAll('a')) {
    link.hidden = link.dataset.source !== source && !available.includes(link.dataset.source);
    if (link.dataset.source === source) link.setAttribute('aria-current', 'page');
  }
  if (arriving || !source) solarPlan = last;
  else solarPlan = await store.sizeUsagePlan(source, store.loadSolarSettings(), bills, appliances);
  if (store.getSessionKey() !== scope) { location.reload(); return; }
  if (source) sessionStorage.setItem(preferenceKey, source);
  if (loaded.error) {
    const warning = document.getElementById('comparisonSourceNotice');
    warning.hidden = false;
    warning.textContent = 'Saved appliances could not be loaded. Refresh to try again.';
  }
  const start = document.getElementById('comparisonStart');
  const workspace = document.getElementById('comparisonWorkspace');
  const showComparison = (optionCount = 2) => {
    updatePresetLabels();
    start.hidden = true;
    workspace.hidden = false;
    setOptionCount(optionCount);
  };
  document.getElementById('tryExample').onclick = () => {
    start.hidden = true;
    workspace.hidden = false;
    restoreRecommendations();
  };
  if (!solarPlan || !(solarPlan.monthly_kwh > 0)) {
    solarPlan = null;
    start.hidden = false;
    return;
  }
  if (solarPlan.feasible_panels === 0) {
    start.hidden = false;
    start.querySelector('h2').textContent = 'No panels fit your saved roof estimate';
    start.querySelector('p').textContent = 'Review the measurements in your solar plan before comparing systems.';
    document.getElementById('tryExample').hidden = true;
    return;
  }
  if (!solarPlan.bill_amount_estimate && bills && (solarPlan.bill_history_saved_at === bills.saved_at ||
      (solarPlan.city === bills.city && solarPlan.source_history_saved_at === bills.saved_at))) {
    savedBill = bills.bill_details;
  }
  const count = solarPlan.feasible_panels;
  if (count > 200) {
    start.hidden = false;
    start.querySelector('h2').textContent = 'This plan exceeds the comparison limit of 200 panels';
    document.getElementById('tryExample').hidden = true;
    return;
  }
  showComparison(applyRecommendedSystems(count, solarPlan.max_panels_fit));
}
window.addEventListener('storage', event => {
  if (event.key === 'sa_token' || event.key === 'sa_user') location.reload();
});
document.getElementById('comparisonDetails').addEventListener('toggle', event => {
  if (event.target.open && latestResult) {
    renderBarChart(latestResult);
    renderLineChart(latestResult);
  }
});
if (SA.ApplianceStore.getPlanningGoal() === 'off-grid') {
  document.getElementById('standaloneComparison').hidden = false;
} else initComparisonPage().catch(() => {
  showError('Could not load your comparison. Refresh the page to try again.');
});
