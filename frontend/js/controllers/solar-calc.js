/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SOLAR CALCULATOR CONTROLLER (FR_10 + FR_03)
   Delegates all authoritative solar sizing to FastAPI
   POST /calculate/solar using NASA POWER optimal-tilt monthly
   POA climatology, configurable PR, whole-panel sizing,
   DC kWp vs AC kW separation, and monthly shortfall reporting.

   Dependencies (load order):
     js/model.js → js/app.js → js/components/sidebar.js → js/api.js
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Sidebar.mount('#sa-sidebar-root');

let latestResult          = null;
let billAmountTrial = null;
let activeAppliances      = [];
let applianceLoadError    = null;
let appliancesLoadedScope = null;
let activeBillHistory     = null;   // [{ month: 'YYYY-MM', units_kwh: number }] from session-scoped handoff
let usageSource;
let allowExample = false;
let activeSizingTarget    = 'annual_average';
let calcSeq               = 0;

async function ensureAppliancesLoaded(force = false) {
  const scope = SA.ApplianceStore.getSessionKey();
  if (!force && appliancesLoadedScope === scope && !applianceLoadError) {
    return { ok: true, stale: false };
  }
  const res = await SA.ApplianceStore.load();
  if (res.stale) return { ok: false, stale: true };
  if (res.error) {
    activeAppliances = [];
    applianceLoadError = res.error;
    appliancesLoadedScope = null;
    return { ok: false, stale: false, error: res.error };
  }
  activeAppliances = res.appliances;
  applianceLoadError = null;
  appliancesLoadedScope = scope;
  return { ok: true, stale: false };
}

function esc(v) { return SAApp.escHtml(v); }
function getCity()   { return document.getElementById('citySelect').value; }
function getPR()     { return parseFloat(document.getElementById('effSelect').value); }
function getMargin() { return parseFloat(document.getElementById('marginSelect').value); }
let selectedMarketPanel = null;
function readPanelSelection() {
  const selection = document.getElementById('panelType').value;
  const quoted = selection === 'quote';
  document.getElementById('quoteFields').hidden = !quoted;
  document.getElementById('marketPanels').hidden = selection !== 'market';
  document.getElementById('panelSources').hidden = selection !== 'market';
  if (selection === 'market') {
    const model = selectedMarketPanel;
    if (!model || !(Number(model.length_mm) > 0 && Number(model.width_mm) > 0))
      return {error: 'Choose a panel with published dimensions or enter your quoted panel.'};
    return { watts: Number(model.rated_power_w), dimensions: {
      panel_length_mm: Number(model.length_mm), panel_width_mm: Number(model.width_mm),
    }, market: {id: model.panel_id, name: model.brand + ' ' + model.exact_model,
      unit_price: SA.panelHasCurrentPrice(model) ? Number(model.price_pkr_per_panel) : null, price_date: model.price_date,
      evidence: model.evidence_status} };
  }
  if (!quoted) return { watts: Number(selection), dimensions: {} };
  const watts = document.getElementById('quoteWatts').valueAsNumber;
  const length = document.getElementById('quoteLength').valueAsNumber;
  const width = document.getElementById('quoteWidth').valueAsNumber;
  const valid = Number.isInteger(watts) && watts >= 100 && watts <= 800 &&
    Number.isFinite(length) && length > 0 && Number.isFinite(width) && width > 0;
  const error = valid ? '' : 'Enter the panel rating (100–800 W) and both dimensions in millimetres from its datasheet.';
  document.getElementById('quoteHint').textContent = error;
  return { watts, dimensions: { panel_length_mm: length, panel_width_mm: width }, error };
}

function showSizingError(msg) {
  document.getElementById('billSizingChoices').hidden = true;
  document.getElementById('recSize').textContent = 'Plan unavailable';
  document.getElementById('subTitle').textContent = 'Check your inputs and try again.';
  document.getElementById('settingsResult').textContent = msg;
  document.getElementById('sourceSummary').textContent = msg;
  document.getElementById('usageBasis').textContent = '';
  const el = document.getElementById('sizingErrorBanner');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
}

function clearSizingError() {
  const el = document.getElementById('sizingErrorBanner');
  if (!el) return;
  el.textContent = '';
  el.classList.add('hidden');
}

function renderLoadSummary() {
  const r = latestResult;
  const sourceLabel = r.load_source === 'bill_history_full_year'
    ? 'Measured 12-month bill history'
    : (r.load_source === 'bill_history_partial'
      ? `${r.bill_history_summary?.observed_months_count} months of bills`
      : (r.load_source === 'manual_monthly_kwh'
        ? (billAmountTrial ? 'Estimated from bill amount' : 'Manual monthly kWh')
        : (r.is_demo_fallback ? 'Demo sample (explicit)' : `${activeAppliances.length} saved appliance${activeAppliances.length !== 1 ? 's' : ''}`)));
  document.getElementById('subTitle').textContent =
    `${sourceLabel} · ${r.city}`;

  document.getElementById('noBanner').classList.toggle('hidden', !r.is_demo_fallback);
  renderBillHistoryBanner();

  const bills = r.bill_history_summary;
  const peak = bills?.active_sizing_target === 'peak_month';
  const units = Math.round(peak ? bills.highest_month_units_kwh : r.monthly_kwh).toLocaleString();
  const basis = peak ? units + ' units in ' + bills.highest_month_name + ', your highest recorded month'
    : 'an average of ' + units + ' units per month';
  const noun = r.panel_count === 1 ? 'panel' : 'panels';
  const fit = r.roof_feasibility?.feasible_panels;
  document.getElementById('sizingExplanation').textContent =
    'For ' + basis + ', typical sunlight in ' + r.city + ' gives a target of about ' +
    r.required_dc_kwp.toLocaleString(undefined, {maximumFractionDigits: 2}) + ' kW. ' +
    'At ' + r.panel_watt + ' W each, it takes ' + r.panel_count + ' whole ' + noun + ' to reach that target.' +
    (fit != null && fit < r.panel_count ? ' Your measured roof has room for about ' + fit + '.' : '');

}

function renderBillHistoryBanner() {
  const banner = document.getElementById('billHistoryBanner');
  if (!banner) return;
  const bh = latestResult?.bill_history_summary;
  document.getElementById('billSizingChoices').hidden = !bh;
  if (!bh) {
    banner.classList.add('hidden');
    return;
  }

  banner.classList.remove('hidden');
  const covBadge = document.getElementById('scBhCoverageBadge');
  if (covBadge) covBadge.textContent = bh.coverage_label;

  const basisNote = document.getElementById('scBhBasisNote');
  if (basisNote) {
    basisNote.textContent = bh.is_full_consecutive_year
      ? 'Based on a full year of bills.'
      : 'Missing months use your average monthly units.';
  }

  const meanEl = document.getElementById('scBhMean');
  if (meanEl) meanEl.textContent = `${bh.observed_mean_monthly_kwh.toFixed(1)} kWh/mo`;

  const peakEl = document.getElementById('scBhPeak');
  if (peakEl) peakEl.textContent = `${bh.highest_month_name} (${bh.highest_month_ym}) · ${bh.highest_month_units_kwh.toLocaleString()} kWh`;

  const annLbl = document.getElementById('scBhAnnualLabel');
  const annVal = document.getElementById('scBhAnnual');
  if (annLbl) {
    annLbl.textContent = bh.is_full_consecutive_year
      ? 'Measured Annual Total'
      : 'Estimated yearly units';
  }
  if (annVal) {
    annVal.textContent = bh.is_full_consecutive_year
      ? `${Math.round(bh.measured_annual_total_kwh).toLocaleString()} kWh/yr`
      : `~${Math.round(bh.annualized_estimate_kwh).toLocaleString()} kWh/yr`;
  }

  const annBtn = document.getElementById('targetAnnualBtn');
  const peakBtn = document.getElementById('targetPeakBtn');
  const annMeta = document.getElementById('targetAnnualMeta');
  const peakMeta = document.getElementById('targetPeakMeta');

  const peakSelected = bh.active_sizing_target === 'peak_month';
  for (const [button, selected] of [[annBtn, !peakSelected], [peakBtn, peakSelected]]) {
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  }

  if (annMeta) {
    annMeta.textContent = `${bh.annual_plan_panel_count} panels for your average usage`;
  }
  if (peakMeta) {
    peakMeta.textContent = `${bh.peak_plan_panel_count} panels for ${bh.highest_month_name}`;
  }


}

function setBillSizingTarget(target) {
  activeSizingTarget = target === 'peak_month' ? 'peak_month' : 'annual_average';
  if (activeBillHistory && activeBillHistory.length > 0 && SA.BillHistoryStore) {
    SA.BillHistoryStore.save({
      bill_details: SA.BillHistoryStore.load()?.bill_details,
      entries: activeBillHistory,
      city: getCity(),
      sizing_target: activeSizingTarget,
    });
  }
  recalculate();
}
window.setBillSizingTarget = setBillSizingTarget;

function selectUsageSource(source) {
  if (billAmountTrial) document.getElementById('manualMonthlyKwh').value = '';
  clearBillAmountMode();
  usageSource = source;
  if (source === 'appliances') appliancesLoadedScope = null;
  if (source === 'bills') {
    const saved = SA.BillHistoryStore.load();
    activeBillHistory = saved?.entries ?? null;
    activeSizingTarget = saved?.sizing_target || 'annual_average';
  }
  allowExample = false;
  document.getElementById('useManualUnits').checked = false;
  const url = new URL(location.href);
  url.searchParams.delete('from');
  url.searchParams.set('source', source);
  history.replaceState(null, '', url);
  recalculate();
}

function renderMonthlyYield() {
  const r = latestResult;
  const tbl = document.getElementById('monthlyYieldTable');
  if (!r || !tbl || !Array.isArray(r.monthly_breakdown)) return;

  const roof = r.roof_feasibility;
  const months = roof?.feasible_monthly_breakdown ?? r.monthly_breakdown;
  const annualGeneration = roof?.feasible_annual_yield_kwh ?? r.annual_yield_kwh;
  const lowestMonth = roof?.feasible_lowest_month_name ?? r.lowest_month_name;
  const hasBills = Boolean(r.bill_history_summary);
  const recorded = months.filter(m => m.load_is_observed === true);
  const fullYear = r.bill_history_summary?.is_full_consecutive_year;
  const usage = recorded.reduce((sum, m) => sum + m.load_kwh, 0);
  const gap = recorded.reduce((sum, m) => sum + m.shortfall_kwh, 0);
  document.getElementById('monthlyYieldSubtitle').textContent =
    'Estimated electricity in units (kWh), using typical monthly sunlight in ' + r.city + '.' +
    (hasBills ? ' The gap is how much recorded usage exceeds estimated generation for that month.' : '');

  const thead = `<thead><tr class="text-gray-400 border-b border-white/10">
    <th class="text-left py-2 pr-2">Month</th>
    <th class="text-right py-2 px-2">Estimated solar generation</th>
    ${hasBills ? '<th class="text-right py-2 px-2">Recorded usage</th><th class="text-right py-2 pl-2">Estimated gap</th>' : ''}
  </tr></thead>`;

  const tbody = `<tbody>${months.map(m => {
    const isLowest = m.month === lowestMonth;
    const rowBg = isLowest ? 'background:rgba(245,158,11,.10);' : '';
    let billCells = '';
    if (hasBills) {
      billCells = m.load_is_observed === true
        ? `<td class="py-1.5 px-2 text-right" title="${esc(m.observed_period || '')}">${m.load_kwh.toFixed(1)}</td>
           <td class="py-1.5 pl-2 text-right">${m.shortfall_kwh.toFixed(1)}</td>`
        : '<td class="py-1.5 px-2 text-right text-gray-400">No bill entered</td><td></td>';
    }
    return `<tr class="border-b border-white/5" style="${rowBg}">
      <td class="py-1.5 pr-2 font-medium ${isLowest ? 'text-amber-300' : 'text-white'}">${esc(m.month)}${isLowest ? ' (Lowest)' : ''}</td>
      <td class="py-1.5 px-2 text-right font-semibold text-white">${m.yield_kwh.toFixed(1)}</td>
      ${billCells}
    </tr>`;
  }).join('')}
  <tr class="border-t border-white/15 font-semibold text-white">
    <td class="py-2 pr-2">Full year</td>
    <td class="py-2 px-2 text-right text-solar-400">${annualGeneration.toLocaleString()}</td>
    ${hasBills && !fullYear ? '<td></td><td></td></tr><tr><td class="py-2 pr-2">Across the ' + recorded.length + ' bill month' + (recorded.length === 1 ? '' : 's') + ' entered</td><td></td>' : ''}
    ${hasBills ? '<td class="py-2 px-2 text-right">' + usage.toLocaleString() + '</td><td class="py-2 pl-2 text-right">' + gap.toFixed(1) + '</td>' : ''}
  </tr></tbody>`;

  tbl.innerHTML = thead + tbody;
}

function renderRecommendation() {
  const r = latestResult;
  const roof = r.roof_feasibility;
  const bh = r.bill_history_summary;
  const plan = bh?.active_sizing_target === 'peak_month' ? 'Highest-month plan' : 'Solar plan';
  const panels = roof ? roof.feasible_panels : r.panel_count;
  const generation = roof ? roof.feasible_annual_yield_kwh : r.annual_yield_kwh;
  document.getElementById('planLabel').textContent = r.is_demo_fallback ? 'Example plan' : plan + ' for ' + r.city;
  document.getElementById('recSize').textContent = panels === 0 ? 'No panels fit this roof estimate'
    : panels + (panels === 1 ? ' panel' : ' panels') + ' × ' + r.panel_watt + ' W';
  document.getElementById('recReason').textContent = (panels * r.panel_watt / 1000).toLocaleString() +
    ' kW of panels · About ' + Math.round(generation).toLocaleString() + ' units of electricity per year.';
  const goal = SA.ApplianceStore.getPlanningGoal();
  const inverter = document.getElementById('recInverter');
  const inverterKw = roof ? r.feasible_inverter_ac_kw : r.nominal_inverter_ac_kw;
  inverter.hidden = !inverterKw || goal === 'off-grid';
  inverter.textContent = inverter.hidden ? '' : 'Indicative inverter size · ' + inverterKw + ' kW AC' +
    (goal === 'hybrid' ? ' · Hybrid' : goal === 'on-grid' ? ' · On-grid' : '');
  document.getElementById('smallArrayInverterNote').hidden = inverter.hidden || panels > 4;
  document.getElementById('inverterCheckDetails').hidden = inverter.hidden;
  const arrayKw = panels * r.panel_watt / 1000;
  document.getElementById('inverterSizingBasis').textContent = inverter.hidden ? '' :
    arrayKw.toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' kW DC of panels ÷ ' +
    inverterKw + ' kW AC gives a DC/AC ratio of ' + (arrayKw / inverterKw).toFixed(2) +
    '. This size is for planning. The final model needs an electrical fit check.';
  const notes = [];
  if (roof?.is_roof_constrained) notes.push('Your usage calls for ' + r.panel_count + ' panels. The roof measurement allows ' + panels + '.');
  if (bh && !bh.is_full_consecutive_year) {
    notes.push('Early estimate based on a partial year.');
    if (bh.missing_summer_months.length) notes.push('Add a bill from ' + bh.missing_summer_months.join(', ') + ' if summer use is higher.');
  }
  document.getElementById('planCaution').textContent = notes.join(' ');
  const source = bh ? bh.observed_months_count + (bh.observed_months_count === 1 ? ' month of bills' : ' months of bills')
    : r.is_demo_fallback ? 'the demo example' : r.load_source === 'manual_monthly_kwh' ? 'your trial entry' : 'your saved appliances';
  const monthly = bh?.observed_mean_monthly_kwh ?? r.monthly_kwh;
  document.getElementById('usageBasis').textContent = 'Using ' + Number(monthly).toLocaleString(undefined, {maximumFractionDigits: 1})
    + ' units/month from ' + source + (bh?.active_sizing_target === 'peak_month' ? '. Sizing for the highest recorded month (' + bh.highest_month_units_kwh + ' units).' : '.');
  document.getElementById('useRecordedBills').hidden = !billAmountTrial || !activeBillHistory?.length;
  document.getElementById('sourceSummary').textContent = billAmountTrial && document.getElementById('useManualUnits').checked
    ? 'Estimated from bill amount · ' + billAmountTrial.low_kwh + '–' + billAmountTrial.high_kwh +
      ' units/month. Sized using ' + monthly + ' units.'
    : document.getElementById('usageBasis').textContent;
  document.getElementById('settingsResult').textContent = (r.is_demo_fallback ? 'Example · ' : '') + panels + ' × ' + r.panel_watt + ' W · about ' +
    Math.round(generation).toLocaleString() + ' units/year';
  const choices = r.panel_size_choices;
  const rows = choices.map(c => '<tr><td>' + c.watt + ' W' + (document.getElementById('panelType').value === 'quote' && c.watt === r.panel_watt ? ' (your quote)' : '') + '</td><td>' + c.count + '</td><td>' +
    c.array_kwp.toLocaleString() + ' kW</td><td>' + Math.ceil(c.gross_area_sqft) + ' ft²' +
    (c.fits === false ? ' · over space allowance' : '') + '</td></tr>').join('');
  const selected = choices.find(c => c.watt === r.panel_watt);
  const selection = document.getElementById('panelType').value;
  const price = r.reference_panel_price;
  const priceText = price?.unit_price ? ' · Rs ' + Number(price.unit_price).toLocaleString('en-PK') + ' per panel (' + esc(price.price_date) + ')'
    : ' · Planning price per watt until you enter a quote.';
  const sizeLabel = price?.evidence === 'seller_price_reference_dimensions' ? 'estimated footprint: ' : '';
  const footprint = Number(selection) > 0 && selected?.reference_model
    ? '<p class="sc-panel-spec">' + esc(selected.reference_model) + ' · ' + sizeLabel + selected.length_mm + ' × ' + selected.width_mm + ' mm' + priceText + '</p>'
    : '';
  document.getElementById('panelGuide').innerHTML = footprint + '<table><caption>Compare other wattages</caption><thead><tr><th>Panel</th><th>Count</th><th>System</th><th>Est. roof space</th></tr></thead><tbody>' + rows + '</tbody></table>';
  document.getElementById('planActions').classList.remove('hidden');
  for (const link of document.querySelectorAll('#planActions a[href*="from=solar"]')) link.hidden = panels === 0;
}

function toggleRoofInputMode() {
  const mode = document.getElementById('roofInputMode')?.value || 'area';
  const areaWrap = document.getElementById('roofAreaWrap');
  const dimWrap  = document.getElementById('roofDimWrap');
  if (areaWrap) areaWrap.classList.toggle('hidden', mode !== 'area');
  if (dimWrap)  dimWrap.classList.toggle('hidden', mode !== 'dimensions');
  updateRoofSetupHint();
  recalculate();
}

const sqftPerMarla = 225;
function updateMarlaHint() {
  const count = document.getElementById('roofMarla').valueAsNumber;
  const gross = count * sqftPerMarla;
  document.getElementById('marlaHint').textContent = count > 0 && Number.isFinite(gross)
    ? gross.toLocaleString('en-PK') + ' sq ft of plot area'
    : '1 marla = 225 sq ft.';
}

function getRoofPayloadOrError() {
  const mode        = document.getElementById('roofInputMode')?.value || 'area';
  const roof_type   = document.querySelector('input[name="roofSetup"]:checked').value;
  const orientation = document.getElementById('roofOrientation')?.value || 'south';
  const shading     = document.getElementById('roofShading')?.value || 'none';

  if (mode === 'dimensions') {
    const rawL = (document.getElementById('roofLength')?.value || '').trim();
    const rawW = (document.getElementById('roofWidth')?.value || '').trim();
    if (!rawL && !rawW) return { options: {} };
    const len  = Number(rawL);
    const wid  = Number(rawW);
    if (!rawL || !rawW || !Number.isFinite(len) || !Number.isFinite(wid) || len <= 0 || wid <= 0) {
      return { error: 'Enter positive roof length and width (> 0 ft).' };
    }
    return {
      options: {
        roof_length_ft:   len,
        roof_width_ft:    wid,
        roof_type:        roof_type,
        roof_orientation: orientation,
        roof_shading:     shading,
      },
    };
  }

  const marla = mode === 'marla';
  const input = document.getElementById(marla ? 'roofMarla' : 'roofArea');
  if (!input.value && !input.validity.badInput) return { options: {} };
  const area = input.valueAsNumber * (marla ? sqftPerMarla : 1);
  if (!Number.isFinite(area) || area <= 0) {
    return { error: marla ? 'Enter a house size greater than zero marla.' : 'Enter a roof area greater than zero.' };
  }
  return {
    inputMode: mode,
    options: {
      roof_area_sqft:   area,
      roof_type:        roof_type,
      roof_orientation: orientation,
      roof_shading:     shading,
    },
  };
}

function showRoofError(msg) {
  const el = document.getElementById('roofErrorMsg');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
}

function clearRoofError() {
  const el = document.getElementById('roofErrorMsg');
  if (!el) return;
  el.textContent = '';
  el.classList.add('hidden');
}

function renderRoof() {
  const roof = latestResult?.roof_feasibility;
  const heading = document.getElementById('roofScoreBadge');
  document.getElementById('roofResult').classList.toggle('hidden', !roof);
  if (!roof) {
    heading.textContent = 'Enter your roof measurements to check the fit.';
    return;
  }

  const needed = roof.required_panels;
  const fit = roof.feasible_panels;
  const panels = n => n === 1 ? '1 panel' : n + ' panels';
  if (fit === 0) {
    heading.textContent = 'The measured area is too small for one panel with the spacing allowed.';
  } else if (fit < needed) {
    heading.textContent = 'Estimated fit: ' + fit + ' of ' + needed + ' panels after allowing for gaps and access.';
    const nextPanelArea = (fit + 1) * roof.module_length_mm * roof.module_width_mm / (304.8 ** 2);
    if (roof.roof_type === 'raised_canopy' && nextPanelArea < roof.gross_area_sqft) {
      heading.textContent += ' An installer can check whether a tighter layout leaves enough clearance for another panel.';
    }
  } else {
    heading.textContent = 'Your plan needs ' + panels(needed) + '. The roof has estimated room for ' +
      panels(roof.max_panels_fit) + '.';
  }

  if (roof.fit_range_min != null && roof.fit_range_max > roof.fit_range_min) {
    heading.textContent += ' Depending on the layout, roughly ' + roof.fit_range_min + '–' + roof.fit_range_max + ' panels could fit.';
  }
  const units = n => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const loss = Math.round(100 * (1 - roof.roof_derating_factor));
  document.getElementById('roofGeneration').textContent = Math.round(roof.feasible_annual_yield_kwh).toLocaleString();
  document.getElementById('roofMsg').textContent = fit === 0 ? 'The roof estimate has room for zero panels.'
    : panels(fit) + ' on this roof. ' + (loss > 0 ? 'The direction and shade you chose reduce estimated output by ' +
      loss + '% relative to the south-facing, unshaded example.' : 'Based on the selected direction and shade.');

  const spacing = roof.gross_area_sqft - roof.usable_area_sqft;
  const score = roof.score_breakdown;
  const rows = [
    ['Space for panels', units(roof.usable_area_sqft) + ' of ' + units(roof.gross_area_sqft) +
      ' ft². The estimate sets aside ' + units(spacing) + ' ft² for gaps, access and clearance.'],
    ['Space per panel', units(roof.module_area_sqft) + ' ft² for the panel itself, or about ' +
      units(roof.gross_sqft_per_panel) + ' ft² including its share of the spacing.'],
    ['Energy gap over the full year', units(roof.feasible_annual_shortfall_kwh) +
      ' units after comparing total yearly use with total yearly generation.'],
    ['Months when solar falls short', roof.feasible_shortfall_months_count +
      ' of 12. In ' + roof.feasible_lowest_month_name + ', the lowest-generation month, the estimated gap is ' +
      units(roof.feasible_lowest_month_shortfall_kwh) + ' units.'],
    ['Planning score', roof.planning_score + '/100: space ' + score.area_fit_points + '/' + score.area_fit_max +
      ', direction ' + score.orientation_points + '/' + score.orientation_max +
      ', shade ' + score.shading_points + '/' + score.shading_max + '.'],
  ];
  document.getElementById('roofStatsList').innerHTML = rows.map(([label, value]) =>
    '<div><dt class="font-semibold">' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>'
  ).join('');
  document.getElementById('roofDisclaimer').textContent =
    'This planning estimate uses typical sunlight for your city and spacing for your roof type. An installer can confirm the layout, obstructions and structural suitability on site.';
}

function setSolarImpactShareFeedback(message, tone = '') {
  const statusEl = document.getElementById('solarImpactShareStatus');
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.className = 'sa-impact-status' + (tone ? ` sa-impact-status--${tone}` : '');
}

function setSolarImpactShareButtonEnabled(enabled) {
  const btn = document.getElementById('solarDownloadImpactBtn');
  if (!btn) return;
  btn.disabled = !enabled;
  btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
}

function renderCO2(unavailableReason = '') {
  const c = latestResult?.co2_impact;
  const check = typeof SA !== 'undefined' && SA.ImpactImage
    ? SA.ImpactImage.validatePayload(c)
    : { valid: Boolean(c), reason: 'Impact image generator unavailable.' };

  const badgeEl  = document.getElementById('co2BasisBadge');
  const kgEl     = document.getElementById('co2KgVal');
  const tonnesEl = document.getElementById('co2TonnesVal');
  const statsEl  = document.getElementById('co2StatsList');
  const assumpEl = document.getElementById('co2AssumptionNote');
  const srcEl    = document.getElementById('co2SourceNote');

  if (!c || !check.valid) {
    if (badgeEl) {
      badgeEl.textContent       = 'Unavailable';
      badgeEl.style.background  = 'rgba(239,68,68,.12)';
      badgeEl.style.color       = '#f87171';
      badgeEl.style.borderColor = 'rgba(239,68,68,.30)';
    }
    if (kgEl) kgEl.textContent = '—';
    if (tonnesEl) tonnesEl.textContent = '—';
    if (statsEl) statsEl.innerHTML = '';
    const detail = unavailableReason || (c ? check.reason : 'Verified CO₂ impact is currently unavailable.');
    if (assumpEl) assumpEl.textContent = detail;
    if (srcEl) srcEl.textContent = '';
    setSolarImpactShareButtonEnabled(false);
    setSolarImpactShareFeedback(`Unavailable: ${detail}`, 'error');
    return;
  }

  if (badgeEl) {
    badgeEl.textContent = c.is_roof_constrained ? 'Roof-Constrained Basis' : 'Recommended Array Basis';
    badgeEl.style.background  = c.is_roof_constrained ? 'rgba(245,158,11,.15)' : 'rgba(34,197,94,.14)';
    badgeEl.style.color       = c.is_roof_constrained ? '#fbbf24' : '#4ade80';
    badgeEl.style.borderColor = c.is_roof_constrained ? 'rgba(245,158,11,.35)' : 'rgba(34,197,94,.30)';
  }

  if (kgEl) kgEl.textContent = c.kg_formatted;
  if (tonnesEl) {
    tonnesEl.textContent =
      `${c.tonnes_co2_per_year.toFixed(3)} tonnes CO₂e/yr · Factor ${c.emission_factor_kg_per_kwh} kg/kWh (${c.emission_scope.replace('_', ' ')})`;
  }

  if (statsEl) {
    const rows = [
      ['Displaced Grid Energy', `${c.displaced_grid_kwh.toLocaleString()} kWh/yr`],
      ['Feasible Generation',   `${c.gross_generation_kwh.toLocaleString()} kWh/yr`],
      ['Uncredited Surplus',    `${c.exported_surplus_kwh.toLocaleString()} kWh/yr`],
    ];
    statsEl.innerHTML = rows.map(([k, v]) =>
      `<div class="flex justify-between gap-2 py-1 border-b border-white/5"><span class="text-gray-400">${esc(k)}</span><span class="text-white font-medium text-right">${esc(v)}</span></div>`
    ).join('');
  }

  if (assumpEl) assumpEl.textContent = c.displaced_energy_assumption || '';
  if (srcEl) srcEl.textContent = `Source: ${c.source_citation}. ${c.scope_limitation_note}`;

  setSolarImpactShareButtonEnabled(true);
  setSolarImpactShareFeedback('Generates a local PNG card in your browser (no account or personal data included).');
}

async function downloadSolarImpactImage() {
  const c = latestResult?.co2_impact;
  if (typeof SA === 'undefined' || !SA.ImpactImage) {
    const errMsg = 'Impact image generator is unavailable in this browser.';
    setSolarImpactShareFeedback(errMsg, 'error');
    if (window.SAApp) SAApp.showToast(errMsg, 'error');
    return;
  }

  const check = SA.ImpactImage.validatePayload(c);
  if (!check.valid) {
    setSolarImpactShareButtonEnabled(false);
    setSolarImpactShareFeedback(check.reason, 'error');
    if (window.SAApp) SAApp.showToast(check.reason, 'error');
    return;
  }

  setSolarImpactShareButtonEnabled(false);
  setSolarImpactShareFeedback('Generating local PNG impact image…');

  const rf = latestResult.roof_feasibility;
  const res = await SA.ImpactImage.download(c, {
    city: latestResult.city,
    installedDcKwp: rf ? rf.feasible_dc_kwp : latestResult.installed_dc_kwp,
    panelCount: rf ? rf.feasible_panels : latestResult.panel_count,
    panelWatt: latestResult.panel_watt,
    isDemoFallback: Boolean(latestResult.is_demo_fallback),
  });

  const stillValid = SA.ImpactImage.validatePayload(latestResult?.co2_impact).valid;
  setSolarImpactShareButtonEnabled(stillValid);

  if (res.ok) {
    const okMsg = `Downloaded ${res.filename} (${res.width}×${res.height} PNG).`;
    setSolarImpactShareFeedback(okMsg, 'ok');
    if (window.SAApp) SAApp.showToast('Impact image downloaded.', 'success');
  } else {
    setSolarImpactShareFeedback(res.error, 'error');
    if (window.SAApp) SAApp.showToast(res.error, 'error');
  }
}
window.downloadSolarImpactImage = downloadSolarImpactImage;

function clearBillAmountMode() {
  if (!billAmountTrial) return;
  billAmountTrial = null;
  const url = new URL(location.href);
  url.searchParams.delete('billAmount');
  history.replaceState(null, '', url);
}

function toggleUsageTrial() {
  if (billAmountTrial && !document.getElementById('useManualUnits').checked) {
    field.value = '';
    clearBillAmountMode();
  }
  const field = document.getElementById('manualMonthlyKwh');
  if (document.getElementById('useManualUnits').checked && !field.value && latestResult && !latestResult.is_demo_fallback) {
    field.value = latestResult.bill_history_summary?.observed_mean_monthly_kwh ?? latestResult.monthly_kwh;
  }
  recalculate();
}

async function recalculate() {
  const seq = ++calcSeq;
  latestResult = null;
  SA.ApplianceStore.clearSolarHandoff();
  document.getElementById('planActions').classList.add('hidden');
  document.getElementById('recSize').textContent = 'Updating plan…';
  document.getElementById('useRecordedBills').hidden = true;
  for (const id of ['recInverter', 'smallArrayInverterNote', 'inverterCheckDetails']) {
    document.getElementById(id).hidden = true;
  }
  for (const id of ['recReason','planCaution','panelGuide','monthlyYieldTable','sizingExplanation']) document.getElementById(id).textContent = '';
  renderRoof();
  clearSizingError();
  clearRoofError();
  const billsSelected = usageSource === 'bills';
  const sourceSummary = document.getElementById('sourceSummary');
  const editSource = document.getElementById('editSource');
  editSource.hidden = false;
  editSource.href = billsSelected ? 'bill-analyzer.html' : 'appliances.html';
  editSource.textContent = billsSelected ? 'Edit bills' : 'Edit appliances';
  sourceSummary.textContent = 'Updating usage…';
  document.getElementById('billHistoryBanner').classList.add('hidden');
  const city   = getCity();
  const pr     = getPR();
  const margin = getMargin();
  document.getElementById('settingsResult').textContent = 'Updating estimate…';
  const trial = document.getElementById('useManualUnits').checked;
  if (!billsSelected || trial || !activeBillHistory?.length) document.getElementById('billSizingChoices').hidden = true;
  document.getElementById('manualWrap').hidden = !trial;
  const panel = readPanelSelection();
  if (panel.error) {
    showSizingError(panel.error);
    renderCO2(panel.error);
    return;
  }
  const panelW = panel.watts;

  SA.UserModel.setCity(city);

  const rawManual = (document.getElementById('manualMonthlyKwh')?.value || '').trim();
  let manualKwh = null;
  if (trial) {
    manualKwh = Number(rawManual);
    if (!Number.isFinite(manualKwh) || manualKwh <= 0) {
      latestResult = null;
      const errMsg = 'Enter the monthly units (kWh) to try, or untick the box to use your saved usage.';
      showSizingError(errMsg);
      renderCO2('Enter a valid positive monthly load to calculate CO₂ impact.');
      return;
    }

  }

  const roofCheck = getRoofPayloadOrError();
  if (roofCheck.error) {
    latestResult = null;
    showRoofError(roofCheck.error);
    showSizingError(roofCheck.error);
    renderCO2(roofCheck.error);
    return;
  }

  const usingBillHistory = manualKwh === null && billsSelected;
  if (usingBillHistory && !activeBillHistory?.length) {
    const message = 'Add a month in Bill Analyzer, then choose Continue to Solar Sizing.';
    showSizingError(message);
    renderCO2(message);
    return;
  }

  let appliances = [];
  if (manualKwh === null && !usingBillHistory) {
    const loaded = await ensureAppliancesLoaded();
    if (loaded.stale || seq !== calcSeq) return;
    if (!loaded.ok) {
      latestResult = null;
      showSizingError(
        `Unable to load your saved appliances from the server: ${loaded.error}. `
        + 'Enter a manual monthly kWh value above or retry once the backend is available.'
      );
      renderCO2('Saved appliances could not be loaded from the server.');
      return;
    }
    appliances = activeAppliances;
    if (appliances.length && !appliances.some(a => SA.SolarModel.applianceMonthly(a) > 0)) {
      const message = 'Your saved appliances do not have a monthly usage estimate yet. Add a routine in Appliances or use My bills.';
      showSizingError(message);
      renderCO2(message);
      return;
    }
  }

  const noAppliances = manualKwh === null && !usingBillHistory && appliances.length === 0;
  if (noAppliances && !allowExample) {
    const message = 'Add an appliance and its hours of use, or switch to My bills.';
    showSizingError(message);
    renderCO2(message);
    return;
  }
  const useDemoFallback = noAppliances && allowExample;

  try {
    const res = await SA.API.calculateSolar(city, appliances, manualKwh, {
      bill_history:      usingBillHistory ? activeBillHistory : null,
      sizing_target:     usingBillHistory ? activeSizingTarget : 'annual_average',
      performance_ratio: pr,
      safety_margin:     margin,
      panel_watt:        panelW,
      use_demo_fallback: useDemoFallback,
      ...panel.dimensions,
      ...roofCheck.options,
    });
    if (seq !== calcSeq) return;
    latestResult = res;

    renderLoadSummary();
    renderMonthlyYield();
    renderRecommendation();
    renderRoof();
    renderCO2();

    const handoff = SA.ApplianceStore.buildSolarPlan(latestResult, {
      city, usage_source: usageSource, panel_watt: panelW, panel_dimensions: panel.dimensions,
      market_panel: panel.market || null,
      performance_ratio: pr, safety_margin: margin, roof_options: roofCheck.options,
      roof_input_mode: roofCheck.inputMode,
      sizing_target: usingBillHistory ? activeSizingTarget : 'annual_average',
      appliances, manual_monthly_kwh: manualKwh, trial_usage: trial, use_demo_fallback: useDemoFallback,
      bill_amount_estimate: trial ? billAmountTrial : null,
    }, SA.BillHistoryStore.load(), usingBillHistory);
    document.querySelector('#planActions a[href*="cost-estimate"]').href =
      'cost-estimate.html?from=solar&source=' + usageSource;
    SA.ApplianceStore.saveSolarHandoff(handoff);
  } catch (err) {
    if (seq !== calcSeq) return;
    latestResult = null;
    const errMsg = err?.message || 'Unable to reach FastAPI POST /calculate/solar on 127.0.0.1:8001.';
    showSizingError('Backend solar sizing failed: ' + errMsg);
    renderCO2('Backend CO₂ calculation could not be loaded.');
  }
}

window.addEventListener('storage', e => {
  if (e.key === 'sa_token' || e.key === 'sa_user') {
    location.reload();
  }
});

/* ── Init: sync saved city & session-scoped bill history before first sizing call ──── */
function updateRoofSetupHint() {
  const setup = document.querySelector('[name="roofSetup"]:checked').value;
  const legacy = ['flat', 'shed'].includes(setup);
  const marla = document.getElementById('roofInputMode').value === 'marla';
  const space = marla ? 'the estimated area' : 'the clear space';
  const hints = {
    unspecified: 'First estimate uses 75% of ' + space + '. The shape and layout affect how many panels fit.',
    terrace_rows: 'We use about 70% of ' + space + ' for panels. Tilted rows need gaps and usually cost less to support than a raised canopy.',
    raised_canopy: 'We use about 80% of ' + space + ' for panels. The higher frame usually needs more steel and bracing.',
    flush_slope: 'We use about 85% of ' + space + '. The panels sit close together. Support costs depend on the roof covering and fixings.'
  };
  document.getElementById('setupAssumption').textContent = legacy
    ? 'This saved estimate uses ' + (setup === 'flat' ? '60%' : '75%') + ' of total roof area. To try a new setup, enter the clear space available.'
    : hints[setup];
  const label = legacy ? 'Total roof area (ft²)' : 'Clear space (ft²)';
  document.querySelector('label[for="roofArea"]').textContent = label;
  document.querySelector('#roofInputMode option[value="area"]').textContent = label;
  document.getElementById('clearSpaceHelp').hidden = legacy;
  document.getElementById('roofMarlaWrap').classList.toggle('hidden', !marla);
  updateMarlaHint();
}

function initRoofPhotos() {
  let active;
  let pinned = false;
  function close() {
    if (!active) return;
    document.getElementById(active.getAttribute('aria-controls')).hidden = true;
    active.setAttribute('aria-expanded', 'false');
    active = null;
    pinned = false;
  }
  function show(button) {
    if (active === button) return;
    close();
    active = button;
    document.getElementById(button.getAttribute('aria-controls')).hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }
  document.querySelectorAll('.sc-photo-help').forEach(button => {
    const row = button.parentElement;
    button.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') show(button);
    });
    row.addEventListener('pointerleave', () => {
      if (active === button && !pinned && !row.contains(document.activeElement)) close();
    });
    button.addEventListener('focus', () => show(button));
    row.addEventListener('focusout', event => {
      if (active === button && !row.contains(event.relatedTarget)) close();
    });
    button.addEventListener('click', () => {
      if (active === button && pinned) close();
      else { show(button); pinned = true; }
    });
  });
  document.addEventListener('pointerdown', event => {
    if (active && !active.parentElement.contains(event.target)) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && active) {
      if (active.parentElement.contains(document.activeElement)) active.focus();
      close();
    }
  });
}

async function initCityAndCalculate() {
  if (location.hash === '#billAmountEstimate') {
    location.replace('bill-analyzer.html#billAmountEstimate');
    return;
  }
  document.getElementById('useRecordedBills').onclick = () => selectUsageSource('bills');
  initRoofPhotos();
  for (const option of document.querySelectorAll('[name="roofSetup"]')) {
    option.addEventListener('change', () => {
      updateRoofSetupHint();
      recalculate();
    });
  }
  const linkedSection = ['#roofFeasibilityCard', '#co2ImpactCard', '#panelChoice', '#planSettings'].includes(location.hash)
    ? document.querySelector(location.hash) : null;
  if (linkedSection) linkedSection.open = true;
  document.getElementById('openRoof').addEventListener('click', () => {
    document.getElementById('roofFeasibilityCard').open = true;
  });
  const dlBtn = document.getElementById('solarDownloadImpactBtn');
  if (dlBtn) {
    dlBtn.addEventListener('click', downloadSolarImpactImage);
  }
  const { bills: bh, previous, city: preferredCity } = SA.ApplianceStore.sizingContext();
  const marketRoot = document.getElementById('marketPanels');
  marketRoot.dataset.restore = previous?.panel_dimensions?.panel_length_mm ? previous.market_panel?.id || '' : '';
  let restoringPanel = Boolean(marketRoot.dataset.restore);
  const panelPickerReady = SA.MarketPicker(marketRoot, 'panels', row => {
    selectedMarketPanel = row;
    if (!restoringPanel && document.getElementById('panelType').value === 'market') recalculate();
  }, document.getElementById('panelSources'));
  const url = new URL(location.href);
  const from = url.searchParams.get('from');
  const entry = ['appliances', 'bills'].includes(from) ? from : null;
  const selected = entry || url.searchParams.get('source') || previous?.usage_source;
  usageSource = ['appliances', 'bills'].includes(selected) ? selected : (bh?.entries.length ? 'bills' : 'appliances');
  allowExample = !entry && !url.searchParams.has('source') && (!selected || previous?.use_demo_fallback);
  if (entry) {
    url.searchParams.delete('from');
    url.searchParams.set('source', entry);
    history.replaceState(null, '', url);
  }
  for (const input of document.querySelectorAll('input[name="usageSource"]')) {
    input.checked = input.value === usageSource;
    input.addEventListener('change', () => selectUsageSource(input.value));
  }
  if (bh && Array.isArray(bh.entries) && bh.entries.length > 0) {
    activeBillHistory = bh.entries;
    activeSizingTarget = bh.sizing_target || 'annual_average';
  }

  if (previous) {
    if (previous.market_panel?.id && previous.panel_dimensions?.panel_length_mm) {
      document.getElementById('panelType').value = 'market';
    } else if (previous.panel_dimensions?.panel_length_mm) {
      document.getElementById('panelType').value = 'quote';
      document.getElementById('quoteWatts').value = previous.panel_watt;
      document.getElementById('quoteLength').value = previous.panel_dimensions.panel_length_mm;
      document.getElementById('quoteWidth').value = previous.panel_dimensions.panel_width_mm;
    } else {
      document.getElementById('panelType').value = previous.panel_watt || 585;
    }
    document.getElementById('effSelect').value = Number(previous.performance_ratio || 0.76).toFixed(2);
    document.getElementById('marginSelect').value = Number(previous.safety_margin || 1).toFixed(2);
    if (!entry && !previous.bill_amount_estimate && (!previous.usage_source || previous.usage_source === usageSource) && (previous.trial_usage || !bh) && previous.manual_monthly_kwh > 0 && !previous.bill_history_saved_at) {
      document.getElementById('useManualUnits').checked = true;
      document.getElementById('manualMonthlyKwh').value = previous.manual_monthly_kwh;
    }
    const roof = previous.roof_options || {};
    if (roof.roof_area_sqft && (previous.roof_input_mode === 'marla' || roof.roof_type === 'marla_plot')) {
      document.getElementById('roofInputMode').value = 'marla';
      document.getElementById('roofMarla').value = roof.roof_area_sqft / sqftPerMarla;
      document.getElementById('roofAreaWrap').classList.add('hidden');
    } else if (roof.roof_area_sqft) document.getElementById('roofArea').value = roof.roof_area_sqft;
    if (roof.roof_length_ft && roof.roof_width_ft) {
      document.getElementById('roofInputMode').value = 'dimensions';
      document.getElementById('roofDimWrap').classList.remove('hidden');
      document.getElementById('roofAreaWrap').classList.add('hidden');
      document.getElementById('roofLength').value = roof.roof_length_ft;
      document.getElementById('roofWidth').value = roof.roof_width_ft;
    }
    if (roof.roof_type) {
      const legacy = document.getElementById('legacyRoofOption');
      if (['flat', 'shed'].includes(roof.roof_type)) {
        legacy.hidden = false;
        legacy.querySelector('input').value = roof.roof_type;
        legacy.querySelector('span').textContent = roof.roof_type === 'flat' ? 'Saved flat terrace (total area)' : 'Saved sloping roof (total area)';
      }
      const saved = Array.from(document.querySelectorAll('[name="roofSetup"]')).find(input => input.value === roof.roof_type);
      if (saved) saved.checked = true;
    }
    for (const [id, value] of [['roofOrientation', roof.roof_orientation], ['roofShading', roof.roof_shading]]) {
      if (value) document.getElementById(id).value = value;
    }
  }
  if (!entry && usageSource === 'bills' && url.searchParams.get('billAmount') === '1') {
    billAmountTrial = SA.ApplianceStore.loadBillAmountTrial();
    if (billAmountTrial) {
      document.getElementById('useManualUnits').checked = true;
      document.getElementById('manualMonthlyKwh').value = Math.round((billAmountTrial.low_kwh + billAmountTrial.high_kwh) / 2);
    }
  }
  updateRoofSetupHint();
  const sel = document.getElementById('citySelect');
  if (sel && Array.from(sel.options).some(o => o.value === preferredCity)) {
    sel.value = preferredCity;
  }
  if (restoringPanel) {
    await panelPickerReady;
    restoringPanel = false;
  }
  if (url.searchParams.get('pickPanel') === '1') {
    await panelPickerReady;
    url.searchParams.delete('pickPanel');
    history.replaceState(null, '', url);
    document.getElementById('panelType').value = 'market';
    marketRoot.hidden = false;
    document.getElementById('quoteFields').hidden = true;
    document.getElementById('panelChoice').open = true;
    const picker = marketRoot.querySelector('details.panel-picker');
    if (picker) picker.open = true;
    if (!selectedMarketPanel) return;
  }
  await recalculate();
}

initCityAndCalculate().catch(error => {
  console.error('Solar Calculator startup failed', error);
  showSizingError('Your plan could not load. Reload this page to try again.');
});
