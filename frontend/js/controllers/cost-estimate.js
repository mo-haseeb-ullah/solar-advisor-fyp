'use strict';

SA.Sidebar.mount('#sa-sidebar-root');

const el = id => document.getElementById(id);
let plan;
let historyEntries = [];
let fromBills = false;
const money = value => 'Rs. ' + Math.round(value).toLocaleString('en-US');
const number = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 });
const packages = { standard: ['standard', 'growatt'], economy: ['economy', 'local'], premium: ['high-eff', 'huawei'] };
let revision = 0;
let timer;
let result = null;
let savingReport = false;
let latestPrice = null;
let calculating = false;
const componentPrices = {};
let marketBank = null;
let selectedFinance = null;
let marketFinanceSnapshot = null;
let financeRevision = 0;
let customLoanEdited = false;

function marketPanelTotal() {
  const p = plan?.market_panel;
  if (!p?.unit_price || p.evidence === 'verified_datasheet_price_stale_or_unverified') return null;
  return p.unit_price * plan.feasible_panels;
}
let editingLine = null;
let focusLine = null;

function provider() {
  return document.querySelector('input[name="provider"]:checked')?.value || '';
}

function sourceLabel() {
  if (plan.use_demo_fallback) return 'Example household';
  if (plan.bill_amount_estimate) return 'Approximate usage from bill amount';
  if (plan.trial_usage) return 'Trial monthly usage';
  if (historyEntries.length) return historyEntries.length + (historyEntries.length === 1 ? ' month of bills' : ' months of bills');
  if (plan.manual_monthly_kwh != null) return 'Entered monthly usage';
  return 'Appliance estimate';
}

function completeYear(entries) {
  const months = entries.map(entry => Date.parse(entry.month + '-01T00:00:00Z')).sort((a, b) => a - b);
  if (months.length !== 12) return false;
  const start = new Date(months[0]);
  return months.every((month, index) => month === Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1));
}

function rows(id, pairs) {
  el(id).replaceChildren(...pairs.map(([name, value]) => {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = name;
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
}

function paybackText(r) {
  if (r.payback_status === 'no_payback') return 'No payback projected';
  if (r.payback_status === 'exceeds_analysis_horizon') return 'Over ' + r.analysis_years + ' years';
  if (r.payback_status === 'no_system_cost') return 'No upfront cost';
  const months = Math.max(1, Math.round(r.simple_payback_years * 12));
  const y = Math.floor(months / 12);
  const m = months % 12;
  return [y && (y + (y === 1 ? ' year' : ' years')), m && (m + (m === 1 ? ' month' : ' months'))].filter(Boolean).join(' ');
}

function numeric(id) {
  const input = el(id);
  if (input.value.trim() === '' || !input.validity.valid) {
    throw new Error('Check the value for ' + input.labels[0].textContent.trim() + '.');
  }
  return input.valueAsNumber;
}

function usingQuote() {
  return el('useQuote').checked && el('quote').validity.valid && el('quote').valueAsNumber > 0;
}

function priceSettings() {
  const quoted = usingQuote();
  const fee = !quoted && el('meterFee').value !== '' ? numeric('meterFee') : 0;
  return {
    capex_mode: quoted ? 'user_supplied' : 'itemized',
    panel_tier: el('panelTier').value, inverter_tier: el('inverterTier').value,
    mounting_type: el('mounting').value, include_net_metering_fee: fee > 0, meter_connection_cost_pkr: fee || null,
    component_prices_pkr: quoted ? {} : componentPrices,
    market_panel_id: !quoted ? plan.market_panel?.id : null,
    market_battery: !quoted && marketBank && SA.ApplianceStore.getPlanningGoal() !== 'on-grid' && el('attachMarketBank').checked
      ? {battery_id: marketBank.battery_id, units: marketBank.units, ...marketBank.quote} : null,
    custom_capex_pkr: quoted ? numeric('quote') : null,
    down_payment_pct: el('customFinance').hidden ? 20 : numeric('deposit'),
    loan_rate_pct: el('customFinance').hidden ? 22 : numeric('loanRate'),
    loan_tenure_months: el('customFinance').hidden ? 36 : numeric('term'),
  };
}

function tariffMessage() {
  if (!plan.feasible_panels) return 'No panels fit the roof measurements in this plan. Edit the solar plan to try another layout.';
  if (plan.bill_amount_estimate) return 'Use recorded bill units to calculate savings and payback.';
  if (!provider()) return 'Use your electricity bill to see savings for an eligible LESCO connection.';
  if (provider() !== 'LESCO') return 'Your installation price is ready. We currently calculate bill savings for eligible LESCO homes.';
  // The server resolves active tariff versions, including administrator revisions.
  if (!el('period').value) return 'Choose the month for electricity rates.';
  if (!(Number(el('load').value) > 0)) return 'Enter the approved load (SAN LOAD) printed on your bill to estimate savings.';
  if (Number(el('load').value) >= 5) return 'Time-of-use savings are outside our verified coverage. Your installation price is available.';
  if (el('protection').value === 'lifeline') return 'Lifeline savings are outside our verified coverage. Your installation price is available.';
  return '';
}

function costPayload(pricing) {
  // New handoffs freeze the appliance list used in sizing. Older plans carry the calculated monthly average.
  const appliances = plan.appliances || [];
  return {
    ...pricing, ...plan.roof_options, ...plan.panel_dimensions, city: plan.city,
    panel_watt: plan.panel_watt, override_panel_count: plan.feasible_panels,
    performance_ratio: plan.performance_ratio, safety_margin: plan.safety_margin,
    appliances, bill_history: historyEntries.length ? historyEntries : null,
    manual_monthly_kwh: historyEntries.length || appliances.length || plan.use_demo_fallback ? null : (plan.manual_monthly_kwh ?? plan.monthly_kwh),
    sizing_target: plan.sizing_target || 'annual_average', use_demo_fallback: Boolean(plan.use_demo_fallback),
    provider: provider(), billing_month: el('period').value,
    sanctioned_load_kw: numeric('load'), protection_status: el('protection').value,
    self_use_denominator: 'generation',
    export_regime: el('includeExport').checked ? el('exportMode').value : 'no_export_credit',
    export_rate_pkr_per_kwh: el('includeExport').checked && el('exportMode').value === 'user_entered_export_rate'
      ? numeric('exportRate') : null,
    degradation_rate_pct_per_year: numeric('aging'), annual_om_pkr: numeric('upkeep'),
    inverter_replacement_year: numeric('replacement'), tariff_escalation_pct_per_year: numeric('rateGrowth'),
  };
}

function renderPrice(r) {
  latestPrice = r;
  setFinanceBatteryOption();
  el('sumTotal').textContent = r.total_capex_pkr >= 100000
    ? 'Rs. ' + numberLakh(r.total_capex_pkr) + ' lakh' : money(r.total_capex_pkr);
  const quoted = usingQuote();
  el('priceBasis').textContent = quoted ? 'Your quote · ' + money(r.total_capex_pkr) : el('package').selectedOptions[0].text + ' · ' + r.price_benchmark_date;
  const labels = { panels: 'Panels', inverter: 'Inverter', mounting: 'Panel supports', bos: 'Wiring and circuit protection',
    earthing: 'Earthing and surge protection', labor: 'Electrical installation and testing', net_metering_fee: 'Meter and connection charges' };
  if (!quoted && Object.keys(componentPrices).length) el('priceBasis').textContent += ' · Includes your prices';
  const panel = r.capex_items.find(item => item.key === 'panels');
  if (panel && !quoted) {
    if (plan.market_panel) {
      el('priceBasis').textContent += ' · ' + panel.label + ' · ' + panel.unit_price_label;
    } else if (plan.panel_dimensions?.panel_length_mm) {
      const basis = Object.hasOwn(componentPrices, 'panels')
        ? panel.unit_price_label : panel.unit_price_label + ' (planning estimate)';
      el('priceBasis').textContent += ' · Custom ' + plan.panel_watt + ' W panels · ' + basis;
    }
  }
  const priceRows = r.capex_items.map(item => {
    let label = labels[item.key] || item.label;
    if (item.key === 'inverter' && r.nominal_inverter_ac_kw > 0) {
      label = r.nominal_inverter_ac_kw + ' kW AC inverter' +
        (Object.hasOwn(componentPrices, item.key) ? '' : ' allowance');
    }
    if (item.key !== 'panels' && Object.hasOwn(componentPrices, item.key)) label += ' · ' + item.unit_price_label;
    else if (item.key === 'mounting' || item.key === 'labor') label += ' · ' + item.unit_price_label.replace('/kWp', ' per kW of panels');
    return [label, money(item.amount_pkr)];
  });
  rows('priceRows', [...priceRows, ['Installed price', money(r.total_capex_pkr)]]);
  r.capex_items.forEach((item, index) => {
    if (quoted || !labels[item.key] || item.key === 'net_metering_fee') return;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'ce-link ce-price-edit';
    edit.textContent = Object.hasOwn(componentPrices, item.key) ? 'Edit price' : 'Use my price';
    edit.setAttribute('aria-label', edit.textContent + ' for ' + labels[item.key]);
    edit.addEventListener('click', () => {
      editingLine = item.key;
      el('lineEditor').hidden = false;
      el('lineLabel').textContent = labels[item.key] + ' · your total price (Rs.)';
      el('lineAmount').value = componentPrices[item.key] || '';
      el('restoreLine').hidden = !Object.hasOwn(componentPrices, item.key);
      el('lineAmount').focus();
    });
    el('priceRows').children[index].lastElementChild.append(edit);
    if (focusLine === item.key) { edit.focus(); focusLine = null; }
  });
  renderLoan(r.emi_summary);
  el('dealerBtn').disabled = el('printBtn').disabled = false;
}

function renderLoan(loan) {
  const amounts = [['Down payment', money(loan.down_payment_pkr)], ['Monthly instalment', money(loan.monthly_emi_pkr)],
    ['Total paid including down payment', money(loan.total_payable_pkr)]];
  if (loan.monthly_emi_pkr > 0 && result?.daytime_examples) {
    for (const example of result.daytime_examples) {
      const difference = loan.monthly_emi_pkr - example.monthly_savings_pkr;
      amounts.push([Math.round(example.self_use_fraction * 100) + '% daytime use',
        money(Math.abs(difference)) + (difference >= 0 ? ' extra per month during repayment' : ' left per month after instalment')]);
    }
  }
  rows('loanRows', amounts);
}

function numberLakh(amount) {
  return (amount / 100000).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function renderSavings(lower, higher) {
  const r = lower;
  result = { ...lower, daytime_examples: [lower, higher].map(example => ({
    self_use_fraction: example.self_use_fraction,
    monthly_savings_pkr: example.monthly_avg_net_savings_year1_pkr,
    payback: paybackText(example),
  })) };
  for (const [key, example] of [['Low', lower], ['High', higher]]) {
    const saving = example.monthly_avg_net_savings_year1_pkr;
    el('savings' + key).textContent = money(Math.abs(saving));
    el('savings' + key).nextElementSibling.textContent = saving < 0 ? 'extra cost per month' : 'saved per month';
    el('payback' + key).textContent = example.payback_status === 'no_payback' ? 'No payback projected' : 'Time to recover cost · ' + paybackText(example);
  }
  renderLoan(latestPrice.emi_summary);
  el('examples').hidden = el('billSettings').hidden = false;
  el('regulatedRate').textContent = r.export_regime === 'net_billing_2026'
    ? 'We count Rs. ' + r.export_rate_pkr_per_kwh + ' for each unit sent to the grid. The projection uses this 2026 rate for later years too.'
    : '';
  document.querySelector('.caseNote').hidden = false;
  el('status').textContent = '';
  el('printNotes').textContent = 'Annual upkeep ' + money(r.annual_om_pkr) + ' · Panel output falls ' + r.degradation_rate_pct_per_year + '% per year · Electricity price change ' + r.tariff_escalation_pct_per_year + '% per year.';

  el('saveReportBtn').disabled = savingReport;
  el('basisText').textContent = r.tariff_context.provider + ' · ' + r.tariff_context.billing_month +
    ' rates · Rs. ' +
    r.export_rate_pkr_per_kwh.toLocaleString('en-US', {maximumFractionDigits: 4}) + '/unit for exports.';
  rows('savingRows', [['Estimated yearly bill before solar', money(r.annual_bill_before_pkr)],
    ['Estimated yearly bill after solar', money(r.annual_bill_after_pkr)], ['Electricity sent to the grid', number(r.annual_export_kwh) + ' units/year'],
    ['Solar used at home', number(r.annual_self_use_kwh) + ' units/year'],
    ['Electricity bought from the grid', number(r.annual_import_kwh) + ' units/year'],
    ['Avoided bill charges', money(r.annual_avoided_bill_pkr)],
    ['Yearly payment for exports', money(r.annual_export_credit_pkr)], ['Yearly upkeep', money(r.annual_om_pkr)],
    ['First-year savings after upkeep', money(r.annual_net_savings_year1_pkr)]]);
  const sources = el('sources');
  sources.replaceChildren();
  for (const url of r.tariff_context.source_urls || []) {
    if (!/^https?:\/\//i.test(url)) continue;
    const link = document.createElement('a');
    link.className = 'ce-link';
    link.href = url;
    link.textContent = 'Tariff source · ' + new URL(url).hostname;
    sources.append(link, document.createTextNode(' '));
  }
  el('returns').hidden = false;
  const benefit = n => money(n) + (r.total_capex_pkr > 0 ? ' (' + number(n / r.total_capex_pkr * 100) + '% return)' : '');
  rows('returnRows', [['After 10 years', benefit(r.net_savings_10yr_pkr)], ['After ' + r.analysis_years + ' years', benefit(r.net_savings_lifecycle_pkr)],
    ['Expected inverter replacement', r.inverter_replacement_year ? money(r.inverter_replacement_cost_pkr) + ' in year ' + r.inverter_replacement_year : 'None included']]);
  el('months').hidden = !completeYear(historyEntries);
  if (!el('months').hidden) {
    el('monthRows').replaceChildren(...[...historyEntries].sort((a,b) => a.month.localeCompare(b.month)).map(entry => {
      const m = r.monthly[Number(entry.month.slice(-2)) - 1];
      const tr = document.createElement('tr');
      for (const val of [entry.month, number(entry.units_kwh), number(Math.round(m.bill_before_pkr)), number(Math.round(m.bill_after_pkr))]) {
        const td = document.createElement('td'); td.textContent = val; tr.append(td);
      }
      return tr;
    }));
  }
}

function clearResult() {
  result = null;
  latestPrice = null;
  el('sumTotal').textContent = 'Updating…';
  el('examples').hidden = document.querySelector('.caseNote').hidden = true;
  for (const id of ['basisText','printNotes','priceBasis','loanRows','priceRows','savingRows','sources','returnRows','monthRows']) el(id).replaceChildren();
  el('months').hidden = true;
  // Keep an open assumptions editor reachable while its numbers are being corrected.
  if (!el('returns').open) el('returns').hidden = true;
  el('dealerBtn').disabled = el('saveReportBtn').disabled = el('printBtn').disabled = true;
  el('status').textContent = 'Updating your estimate…';
}

async function calculate(seq) {
  try {
    const pricing = priceSettings();
    const price = await SA.API.installationPrice({ ...pricing, panel_count: plan.feasible_panels, panel_watt: plan.panel_watt });
    if (seq !== revision) return;
    renderPrice(price);
    const message = tariffMessage();
    if (message) {
      el('returns').open = false;
      el('returns').hidden = true;
      el('status').textContent = message;
      el('billSettings').hidden = true;
      el('tariffFields').hidden = !plan.feasible_panels || Boolean(plan.bill_amount_estimate);
      if (provider() === 'LESCO') el('tariffFields').open = true;
      return;
    }
    const payload = costPayload(pricing);
    const examples = await Promise.all([0.30, 0.70].map(fraction =>
      SA.API.calculateCost({ ...payload, self_use_fraction: fraction })));
    if (seq === revision) renderSavings(...examples);
  } catch (err) {
    if (seq !== revision) return;
    const reason = err.message || 'The estimate could not be calculated.';
    const needsProtection = el('protection').value === 'unknown' && /protect/i.test(reason);
    el('status').textContent = needsProtection ? 'Choose the protection status printed on your bill. Some months have 200 units or fewer.' : reason;
    if (needsProtection) el('tariffFields').open = true;
    const missingAgreementRate = latestPrice && !tariffMessage() && el('includeExport').checked &&
      el('exportMode').value === 'user_entered_export_rate' &&
      (!el('exportRate').validity.valid || el('exportRate').value === '');
    el('billSettings').hidden = !missingAgreementRate;
    if (missingAgreementRate) el('billSettings').open = true;
    if (!latestPrice) el('sumTotal').textContent = 'Price unavailable';
  } finally {
    if (seq === revision) {
      calculating = false;
      if (!el('productFinance').hidden && selectedFinance) el('productFinance').dispatchEvent(new Event('pricechange'));
    }
  }
}

async function updateLoan(seq) {
  el('loanRows').replaceChildren();
  el('saveReportBtn').disabled = true;
  try {
    const price = await SA.API.installationPrice({
      ...priceSettings(), panel_count: plan.feasible_panels, panel_watt: plan.panel_watt,
    });
    if (seq !== revision) return;
    renderLoan(price.emi_summary);
    latestPrice = price;
    if (result) result.emi_summary = price.emi_summary;
    el('saveReportBtn').disabled = savingReport || !result;
  } catch (err) {
    if (seq === revision) el('loanRows').textContent = err.message || 'Check the loan terms.';
  }
}

function updateControls(target) {
  if (target.closest('#productFinance, #financeModes')) return;
  financeRevision++;
  marketFinanceSnapshot = null;
  el('marketPayments').textContent = '';
  if (target.id === 'lineAmount') return;
  el('billAction').textContent = provider() ? 'Review my bill details' : 'Estimate savings from my bill';
  el('exportOptions').hidden = !el('includeExport').checked;
  el('customExport').hidden = el('exportMode').value !== 'user_entered_export_rate';
  el('regulatedRate').hidden = el('exportMode').value !== 'net_billing_2026';
  el('regulatedRate').textContent = '';
  el('lineEditor').hidden = true;
  editingLine = null;
  if (['deposit', 'loanRate', 'term'].includes(target.id)) {
    customLoanEdited = true;
    el('customFinance').dataset.edited = 'yes';
  }
  if (latestPrice && !calculating && ['deposit', 'loanRate', 'term'].includes(target.id)) {
    updateLoan(++revision);
    return;
  }
  if (target.id === 'package') {
    const values = packages[target.value];
    if (values) {
      if (!el('panelTier').disabled) el('panelTier').value = values[0];
      el('inverterTier').value = SA.ApplianceStore.getPlanningGoal() === 'hybrid' ? 'hybrid' : values[1];
      applyRoofMounting();
    }
    el('parts').open = !values;
  }
  if (target.id === 'mounting') el('roofMountBasis').textContent = 'Using your selected support allowance.';
  if (['panelTier', 'inverterTier', 'mounting'].includes(target.id)) el('package').value = 'custom';
  el('benchmark').hidden = el('breakdown').hidden = usingQuote();
  el('quoteBox').hidden = !el('useQuote').checked;
  el('marketBankField').hidden = !marketBank || usingQuote() || SA.ApplianceStore.getPlanningGoal() === 'on-grid';
  el('quoteHint').textContent = usingQuote() ? 'Using your total quote, including any connection charges.' :
    'Your project estimate applies until you enter a total installed price above zero.';
  for (const id of ['periodField', 'loadField', 'protectField']) el(id).hidden = provider() !== 'LESCO';
  if (target.id === 'useQuote' && !el('quote').value) return;
  const seq = ++revision;
  clearTimeout(timer);
  calculating = true;
  clearResult();
  timer = setTimeout(() => calculate(seq), 160);
}

async function saveEstimate() {
  if (!result || savingReport) return;
  const r = result;
  savingReport = true;
  el('saveReportBtn').disabled = true;
  try {
    await SA.API.saveReport({
      title: r.city + ' · ' + sourceLabel() + ' · ' + r.feasible_panels + ' × ' + r.panel_watt + ' W · 30% daytime use',
      city: r.city, system_kw: r.installed_dc_kwp, monthly_kwh: Number((r.annual_consumption_kwh / 12).toFixed(2)),
      system_cost: Math.round(r.total_capex_pkr), monthly_saving: Math.round(r.monthly_avg_net_savings_year1_pkr),
      payback_years: r.simple_payback_years ?? 0, annual_co2_kg: r.co2_impact.kg_co2_per_year,
      panel_brand: plan.market_panel?.name || r.panel_tier_label, inverter_brand: r.inverter_tier_label,
      report_json: { ...r, emi_summary: customLoanEdited && !marketFinanceSnapshot ? r.emi_summary : null, market_panel_name: plan.market_panel?.name, market_financing: marketFinanceSnapshot,
        planning_goal: SA.ApplianceStore.getPlanningGoal(), usage_basis: sourceLabel(), usage_months_recorded: historyEntries.length },
    });
    SAApp.showToast('Estimate saved to Reports.', 'success');
  } catch (err) { SAApp.showToast(err.message || 'Could not save the estimate.', 'error'); }
  finally { savingReport = false; el('saveReportBtn').disabled = !result; }
}

function setupInverterHelp() {
  const button = el('inverterHelp');
  const group = button.parentElement;
  let pinned = false;
  function show(open) {
    el('inverterTip').hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (!open) pinned = false;
  }
  group.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') show(true); });
  group.addEventListener('pointerleave', () => { if (!pinned) show(false); });
  button.addEventListener('focus', () => show(true));
  button.addEventListener('blur', () => show(false));
  button.addEventListener('click', () => { pinned = !pinned; show(pinned); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); });
  document.addEventListener('pointerdown', e => { if (!group.contains(e.target)) show(false); });
}

// A second system can use the same household tariff and financing assumptions.
// Keep absolute installer quotes tied to the system they were entered for.
function connectSourceChoices() {
  const key = 'ce_source_switch:' + SA.ApplianceStore.getOwnerScope();
  const fields = ['period', 'load', 'protection', 'exportMode', 'exportRate', 'aging', 'upkeep',
    'replacement', 'rateGrowth', 'deposit', 'loanRate', 'term', 'package', 'panelTier', 'inverterTier', 'mounting'];
  const pending = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  if (pending) {
    const saved = JSON.parse(pending);
    if (saved.source === plan.usage_source && saved.city === plan.city &&
        saved.historyStamp === plan.source_history_saved_at && Date.now() - saved.time < 60000) {
      for (const field of fields) el(field).value = saved.values[field];
      for (const radio of document.querySelectorAll('input[name="provider"]')) radio.checked = radio.value === saved.provider;
      el('includeExport').checked = saved.exportEnabled;
    }
  }
  el('usageChoices').addEventListener('click', event => {
    const link = event.target.closest('a[data-source]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (link.hasAttribute('aria-current') && !plan.trial_usage && !plan.use_demo_fallback) {
      event.preventDefault();
      return;
    }
    const values = Object.fromEntries(fields.map(field => [field, el(field).value]));
    sessionStorage.setItem(key, JSON.stringify({
      source: link.dataset.source, city: plan.city, historyStamp: plan.source_history_saved_at,
      values, provider: provider(), exportEnabled: el('includeExport').checked, time: Date.now(),
    }));
  });
}

function setFinanceBatteryOption() {
  const hardware = latestPrice?.capex_items.some(item => item.key === 'battery');
  const excluded = ['fin-meezan-solar-musawamah', 'fin-hbl-farm-irrigation-solar'].includes(selectedFinance?.financing_id);
  el('financeBatteryField').hidden = !hardware || excluded;
  if (!hardware || excluded) el('financeBattery').checked = false;
}

function connectFinanceCatalogue() {
  const deposit = el('marketDeposit'), rate = el('marketRate'), term = el('marketTerm');
  const output = el('marketPayments');
  function showFinanceRestriction(row) {
    output.textContent = row.product_status.startsWith('active_') ? 'Business or agricultural financing only.'
      : row.product_status.replaceAll('_', ' ') + ' · Household instalments unavailable.';
  }
  el('productFinance').addEventListener('pricechange', () => updateFinance());
  el('financeModes').onchange = event => {
    const custom = event.target.value === 'custom';
    el('customFinance').hidden = !custom;
    el('productFinance').hidden = custom;
    customLoanEdited = custom && el('customFinance').dataset.edited === 'yes';
    marketFinanceSnapshot = null;
    financeRevision++;
    output.textContent = '';
    updateControls(el('plan'));
  };
  el('financeScenario').oninput = () => { marketFinanceSnapshot = null; financeRevision++; updateFinance(); };
  el('meezanHistory').onchange = () => {
    deposit.min = el('meezanHistory').checked ? 15 : 30;
    deposit.value = Math.max(Number(deposit.min), Number(deposit.value));
    updateFinance();
  };
  SA.MarketPicker(el('marketFinance'), 'financing', row => {
    financeRevision++;
    selectedFinance = row;
    marketFinanceSnapshot = null;
    el('financeBattery').checked = false;
    setFinanceBatteryOption();
    output.textContent = '';
    el('financeScenario').hidden = !row || !SA.isHouseholdFinance(row);
    if (row && !SA.isHouseholdFinance(row)) showFinanceRestriction(row);
    if (!row || el('financeScenario').hidden) return;
    const isMeezan = row.financing_id === 'fin-meezan-solar-musawamah';
    el('meezanHistoryField').hidden = !isMeezan || SA.ApplianceStore.getPlanningGoal() === 'off-grid';
    el('meezanHistory').checked = false;
    deposit.min = isMeezan ? 30 : row.min_down_payment_pct || 0;
    deposit.max = row.financing_id === 'fin-meezan-solar-musawamah' ? 50 : 90;
    deposit.value = Math.min(Number(deposit.max), Math.max(Number(deposit.min), el('deposit').valueAsNumber || 0));
    rate.value = row.indicative_annual_rate_pct || '';
    term.min = Math.max(1, Number(row.tenor_min_years) * 12);
    term.max = Math.min(120, Number(row.tenor_max_years || 10) * 12);
    term.value = Math.max(Number(term.min), Math.min(Number(term.max), el('term').valueAsNumber || 36));
    updateFinance();
  });
  async function updateFinance() {
    const seq = ++financeRevision;
    const row = selectedFinance;
    if (!row) return;
    if (!SA.isHouseholdFinance(row)) { showFinanceRestriction(row); return; }
    if (!latestPrice || calculating) { output.textContent = 'Wait for the installed price to finish calculating.'; return; }
    const total = latestPrice.total_capex_pkr;
    const cashBattery = el('financeBattery').checked ? 0 :
      latestPrice.capex_items.filter(item => item.category === 'battery').reduce((sum, item) => sum + item.amount_pkr, 0);
    const connectionCash = row.financing_id === 'fin-meezan-solar-musawamah'
      ? latestPrice.capex_items.find(item => item.key === 'net_metering_fee')?.amount_pkr || 0 : 0;
    const eligible = total - cashBattery - connectionCash;
    if (usingQuote() && ((marketBank && SA.ApplianceStore.getPlanningGoal() !== 'on-grid') || row.financing_id === 'fin-meezan-solar-musawamah')) {
      output.textContent = 'This installed quote has one total. Use the itemized estimate to separate eligible equipment from battery and connection costs before comparing finance.';
      return;
    }
    if (!deposit.validity.valid) {
      output.textContent = 'Enter a down payment between ' + deposit.min + '% and ' + deposit.max + '%.';
      return;
    }
    const downPayment = eligible * deposit.valueAsNumber / 100;
    const principal = eligible - downPayment;
    const upfront = downPayment + cashBattery + connectionCash;
    function paymentSummary(loan, status = 'Lender quote needed') {
      const amounts = document.createElement('dl');
      amounts.id = 'marketPaymentAmounts';
      amounts.className = 'ce-rows';
      output.replaceChildren(amounts);
      rows(amounts.id, [
        ['Pay upfront', money(upfront)],
        ['Amount financed', money(principal)],
        ['Estimated monthly instalment', loan ? money(loan.monthly_emi_pkr) : status],
        ...(loan ? [['Total paid before fees', money(loan.total_payable_pkr + cashBattery + connectionCash)]] : []),
      ]);
      const notes = [];
      if (cashBattery) notes.push(money(cashBattery) + ' of the upfront amount covers the battery and any quoted battery installation.');
      if (connectionCash) notes.push(money(connectionCash) + ' covers the meter and connection upfront.');
      if (loan) notes.push('Assumes equal monthly payments at a constant rate. Confirm fees and the repayment schedule with your lender.');
      if (notes.length) {
        const note = document.createElement('p');
        note.textContent = notes.join(' ');
        output.append(note);
      }
    }
    if (row.amount_min_pkr && principal < Number(row.amount_min_pkr)) {
      paymentSummary(null, 'Below lender minimum of ' + money(Number(row.amount_min_pkr)));
      return;
    }
    if (row.amount_max_pkr && principal > Number(row.amount_max_pkr)) {
      paymentSummary(null, 'Above lender maximum of ' + money(Number(row.amount_max_pkr)));
      return;
    }
    if (!rate.value || !rate.validity.valid || !term.validity.valid) {
      paymentSummary(null, !rate.value ? 'Lender quote needed' : !rate.validity.valid
        ? 'Check the annual markup' : 'Enter a term between ' + term.min + ' and ' + term.max + ' months');
      return;
    }
    paymentSummary(null, 'Calculating…');
    try {
      const priced = await SA.API.installationPrice({...priceSettings(), capex_mode: 'user_supplied',
        panel_watt: plan.panel_watt, panel_count: plan.feasible_panels, custom_capex_pkr: eligible,
        component_prices_pkr: {}, down_payment_pct: deposit.valueAsNumber, loan_rate_pct: rate.valueAsNumber,
        loan_tenure_months: term.valueAsNumber});
      if (seq !== financeRevision) return;
      const loan = priced.emi_summary;
      const comparison = 'Pay upfront ' + money(loan.down_payment_pkr + cashBattery + connectionCash) + ' · Down payment ' + money(loan.down_payment_pkr) +
        (cashBattery ? ' + battery paid upfront ' + money(cashBattery) : '') +
        (connectionCash ? ' + connection paid upfront ' + money(connectionCash) : '') +
        ' · Financed amount ' + money(principal) + ' · Estimated monthly instalment ' + money(loan.monthly_emi_pkr) + ' · Total paid ' +
        money(loan.total_payable_pkr + cashBattery + connectionCash) + ' · Total markup ' + money(loan.total_interest_pkr) +
        ' · ' + rate.valueAsNumber + '% per year for ' + term.valueAsNumber + ' months. Equal-payment illustration, excluding lender fees. The lender’s payment schedule may vary.';
      paymentSummary(loan);
      marketFinanceSnapshot = {product: row.exact_product_name, rate: rate.valueAsNumber, months: term.valueAsNumber,
        checked: row.date_checked, summary: comparison};
    } catch (error) { if (seq === financeRevision) output.textContent = error.message; }
  }
}

function renderOffGridBudget() {
  const scope = SA.ApplianceStore.getOwnerScope();
  const read = key => {
    try { return JSON.parse(sessionStorage.getItem(key)) || {}; } catch { return {}; }
  };
  const bank = read('off_grid_bank:' + scope);
  const key = 'off_grid_quotes:' + scope;
  const quotes = read(key);
  const panel = plan?.market_panel;
  const count = plan?.feasible_panels || 0;
  const panelKey = JSON.stringify([panel?.id, plan?.panel_watt, plan?.panel_dimensions]);
  const listed = Number(panel?.unit_price) > 0 && panel.evidence !== 'verified_datasheet_price_stale_or_unverified';
  const panelInput = el('offGridPanelPrice');
  panelInput.value = quotes.panelKey === panelKey ? quotes.unitPrice || '' : '';
  el('offGridPanelQuoteField').hidden = !count || listed;
  el('offGridInverter').value = quotes.inverter ?? '';
  el('offGridInstall').value = quotes.install ?? '';
  const batteryInstall = Number(bank.quote?.user_install_cost_pkr || 0);
  const hardware = bank.quote ? bank.units * bank.quote.user_unit_price_pkr : bank.hardware_pkr;
  const battery = bank.units > 0 && hardware > 0 ? hardware + batteryInstall : null;
  el('offGridInstallNote').hidden = !batteryInstall;
  el('offGridPanelLink').href = panelPickerLink();
  el('standaloneCost').hidden = false;
  function update() {
    const inverter = el('offGridInverter'), install = el('offGridInstall');
    const unitPrice = listed ? Number(panel.unit_price) : panelInput.valueAsNumber;
    const panelTotal = count && unitPrice > 0 ? count * unitPrice : null;
    const items = [
      ['Panels', panelTotal, count ? count + ' × ' + (panel?.name || plan.panel_watt + ' W') : 'Size your array'],
      ['Battery bank', battery, battery !== null ? bank.units + ' × ' + bank.name + (batteryInstall ? ' including battery installation' : '') : 'Choose a bank in Battery Backup'],
      ['Inverter', inverter.validity.valid && inverter.value ? inverter.valueAsNumber : null, ''],
      ['Supports, wiring and installation', install.validity.valid && install.value ? install.valueAsNumber : null, ''],
    ];
    rows('offGridRows', items.map(([label, amount, detail]) =>
      [label, [detail, amount === null ? 'Awaiting price' : money(amount)].filter(Boolean).join(' · ')]));
    const known = items.filter(item => item[1] !== null);
    const label = known.length === items.length ? 'Estimated installed budget' :
      known.length === 1 && panelTotal ? 'Panel subtotal' : 'Known costs so far';
    el('offGridTotal').textContent = known.length ? label + ' · ' + money(known.reduce((sum, item) => sum + item[1], 0)) : 'Add a price to start your budget.';
    sessionStorage.setItem(key, JSON.stringify({panelKey, unitPrice: panelInput.value,
      inverter: inverter.value, install: install.value}));
  }
  el('standaloneCost').oninput = update;
  update();
}

function panelPickerLink() {
  const url = new URL('solar-calculator.html', location.href);
  if (plan?.usage_source && !plan.use_demo_fallback) url.searchParams.set('source', plan.usage_source);
  if (plan?.bill_amount_estimate && SA.ApplianceStore.loadBillAmountTrial()) url.searchParams.set('billAmount', '1');
  url.searchParams.set('pickPanel', '1');
  url.hash = 'panelChoice';
  return url.href;
}

function applyRoofMounting() {
  const setups = {
    terrace_rows: 'Tilted rows on your flat roof.',
    raised_canopy: 'Raised terrace or carport. Confirm the frame price with your installer.',
    flush_slope: 'Provisional allowance for a sloping roof. Rail and fixing costs depend on the roof covering.',
  };
  const setup = plan?.roof_options?.roof_type;
  el('mounting').value = SA.ApplianceStore.mountingForRoof(setup) || 'anodized';
  el('roofMountBasis').textContent = setups[setup] || '';
}

function init() {
  if (!plan || !Number.isInteger(plan.feasible_panels) || !plan.panel_watt) {
    el('empty').hidden = false;
    return;
  }
  el('plan').hidden = false;
  try { marketBank = JSON.parse(sessionStorage.getItem('market_bank:' + SA.ApplianceStore.getOwnerScope())); }
  catch { marketBank = null; }
  if (marketBank?.battery_id && marketBank.units > 0) {
    const unitPrice = marketBank.quote?.user_unit_price_pkr ?? marketBank.hardware_pkr / marketBank.units;
    const details = ['Include ' + marketBank.units + ' × ' + marketBank.name];
    if (unitPrice > 0) details.push(money(unitPrice) + ' each');
    if (marketBank.load_w > 0) details.push(marketBank.load_w + ' W');
    if (marketBank.target_hours > 0) details.push(marketBank.target_hours + ' h target');
    if (marketBank.usable_ac_kwh > 0) details.push(Number(marketBank.usable_ac_kwh).toFixed(2) + ' kWh usable at home');
    details.push(marketBank.quote?.user_install_cost_pkr ? 'Quoted installation included' : 'Installation extra');
    el('marketBankLabel').textContent = details.join(' · ');
    const bankKey = 'market_bank:' + SA.ApplianceStore.getOwnerScope();
    const toggle = el('attachMarketBank');
    toggle.checked = marketBank.includeInCost !== false;
    toggle.addEventListener('change', () => {
      if (bankKey !== 'market_bank:' + SA.ApplianceStore.getOwnerScope()) return;
      marketBank.includeInCost = toggle.checked;
      sessionStorage.setItem(bankKey, JSON.stringify(marketBank));
    });
  }
  applyRoofMounting();
  connectFinanceCatalogue();
  if (plan.feasible_panels === 0) {
    el('useQuote').disabled = true;
  }
  el('planTitle').textContent = plan.city + ' · ' + plan.feasible_panels + ' panels × ' + plan.panel_watt + ' W';
  let basis = sourceLabel() + (plan.monthly_kwh != null ? ' · ' + number(plan.monthly_kwh) + ' units/month' : '');
  if (historyEntries.length && !completeYear(historyEntries)) basis += ' · Missing months use your average';
  if (plan.is_roof_constrained) basis += ' · Limited by your roof';
  el('sourceText').textContent = basis;
  el('editPlan').href += '?source=' + (fromBills ? 'bills' : 'appliances');
  if (plan.bill_amount_estimate && SA.ApplianceStore.loadBillAmountTrial()) el('editPlan').href += '&billAmount=1';
  el('editUsage').href = fromBills ? 'bill-analyzer.html' : 'appliances.html';
  el('editUsage').textContent = fromBills ? 'Edit bills' : 'Edit appliances';
  const savedHistory = SA.BillHistoryStore.load();
  const sameSite = savedHistory && savedHistory.city === plan.city &&
    savedHistory.saved_at === plan.source_history_saved_at;
  const bill = !plan.bill_amount_estimate && (historyEntries.length || sameSite) && savedHistory?.bill_details;
  if (bill) {
    const value = bill.provider === 'LESCO' ? 'LESCO' : 'other';
    if (bill.provider) document.querySelector('input[name="provider"][value="' + value + '"]').checked = true;
    el('period').value = bill.billing_month;
    el('load').value = bill.sanctioned_load_kw;
    el('protection').value = bill.protection_status;
  }
  if (SA.ApplianceStore.getPlanningGoal() === 'hybrid') {
    el('package').value = 'custom';
    el('inverterTier').value = 'hybrid';
  }
  el('changePanel').href = panelPickerLink();
  connectSourceChoices();
  if (plan.market_panel?.id && marketPanelTotal() != null) {
    el('panelTier').disabled = true;
    el('panelTierField').hidden = true;
    el('chosenPanel').hidden = false;
    el('chosenPanel').textContent = plan.market_panel.name + ' · ' + money(plan.market_panel.unit_price) + ' per panel';
  }
  const goal = SA.ApplianceStore.getPlanningGoal();
  if (goal === 'hybrid') {
    el('inverterTier').value = 'hybrid';
    el('inverterTier').disabled = true;
  }
  if (goal === 'on-grid') {
    const hybrid = el('inverterTier').querySelector('option[value="hybrid"]');
    hybrid.disabled = true;
    if (el('inverterTier').value === 'hybrid') el('inverterTier').value = 'growatt';
  }
  el('saveReportBtn').hidden = !SA.API.isLoggedIn();
  el('saveReportBtn').addEventListener('click', saveEstimate);
  const printable = ['breakdown', 'billSettings', 'returns'];
  let openedForPrint = [];
  window.addEventListener('beforeprint', () => {
    el('printFinance').textContent = marketFinanceSnapshot
      ? marketFinanceSnapshot.product + ' · ' + marketFinanceSnapshot.summary
      : customLoanEdited && latestPrice && el('loanRows').querySelector('dd')
        ? 'Custom instalments · ' + money(latestPrice.emi_summary.monthly_emi_pkr) + '/month · Total paid ' + money(latestPrice.emi_summary.total_payable_pkr) : '';
    for (const id of printable) {
      const section = el(id);
      if (!section.hidden && !section.open) {
        section.open = true;
        openedForPrint.push(section);
      }
    }
    if (!el('breakdown').hidden && !el('breakdown').parentElement.closest('details').open) {
      const price = el('breakdown').parentElement.closest('details');
      price.open = true;
      openedForPrint.push(price);
    }
  });
  window.addEventListener('afterprint', () => {
    openedForPrint.forEach(section => { section.open = false; });
    openedForPrint = [];
  });
  for (const id of ['applyLine', 'includeLine', 'restoreLine', 'cancelLine']) {
    el(id).addEventListener('click', () => {
      if (!editingLine) return;
      if (id === 'applyLine') {
        el('lineAmount').required = true;
        if (!el('lineAmount').reportValidity()) return;
        componentPrices[editingLine] = el('lineAmount').valueAsNumber;
      } else if (id === 'includeLine') componentPrices[editingLine] = 0;
      else if (id === 'restoreLine') delete componentPrices[editingLine];
      focusLine = editingLine;
      updateControls(el('breakdown'));
    });
  }
  setupInverterHelp();
  el('dealerBtn').addEventListener('click', () => {
    if (!latestPrice) return;
    const price = latestPrice;
    const pairs = [
      ['Household', plan.city + ' · ' + sourceLabel() + ' · ' + number(plan.monthly_kwh) + ' units/month'],
      ['Planning goal', SA.ApplianceStore.getPlanningGoal() === 'off-grid' ? 'Off-grid requested · figures below assume a grid connection' : SA.ApplianceStore.getPlanningGoal() || 'Confirm with homeowner'],
      ['Panels', plan.feasible_panels + ' × ' + plan.panel_watt + ' W · ' + number(plan.installed_dc_kwp) + ' kWp'],
      ['Roof estimate', plan.max_panels_fit == null ? 'Measure usable roof space' : 'Up to ' + plan.max_panels_fit + ' panels fit'],
      ['Estimated generation', number(plan.annual_generation_kwh) + ' units/year'],
      ['Price basis', el('priceBasis').textContent],
      ...(plan.feasible_panels > 0 && plan.feasible_panels <= 4 ? [
        ['Inverter fit', 'Check that the panels can reach the proposed inverter’s minimum solar input voltage.'],
      ] : []),
      ...price.capex_items.map(item => [item.key === 'panels' ? item.label + ' · ' + item.unit_price_label : item.label, money(item.amount_pkr)]),
      ['Installed total', money(price.total_capex_pkr)],
      ['Battery', usingQuote() ? 'Confirm inclusion and usable capacity with dealer' :
        price.capex_items.some(item => item.key === 'battery') ? 'Hardware included. Confirm installation and compatibility.' : SA.ApplianceStore.getPlanningGoal() === 'on-grid' ? 'No backup battery in this plan' : 'Separate quote required for backup']
    ];
    if (result) pairs.push(['Savings basis', el('basisText').textContent],
      ...result.daytime_examples.map(item => [Math.round(item.self_use_fraction * 100) + '% daytime use',
        money(item.monthly_savings_pkr) + ' estimated monthly savings']));
    if (customLoanEdited && !marketFinanceSnapshot) pairs.push(['Custom monthly instalment', money(price.emi_summary.monthly_emi_pkr)]);
    if (marketFinanceSnapshot) pairs.push([marketFinanceSnapshot.product, marketFinanceSnapshot.summary]);
    rows('dealerRows', pairs);
    document.body.classList.add('print-dealer');
    window.print();
  });
  window.addEventListener('afterprint', () => document.body.classList.remove('print-dealer'));
  el('printBtn').addEventListener('click', () => window.print());
  el('plan').addEventListener('input', event => updateControls(event.target));
  updateControls(el('plan'));
}
window.addEventListener('storage', e => {
  if (['sa_token','sa_user','sa_appliances','sa_solar_context_v1','sa_bill_history_handoff_v1'].includes(e.key) || e.key === null) location.reload();
});
// Each source gets a freshly sized system. A Solar Calculator link carries its
// exact result, including a manual trial or a roof-limited array.
async function loadUsagePlan() {
  const store = SA.ApplianceStore;
  const scope = store.getSessionKey();
  const url = new URL(location.href);
  const requested = url.searchParams.get('source');
  const last = store.loadSolarHandoff();
  const settings = store.loadSolarSettings();
  const bills = SA.BillHistoryStore.load();
  const lastSource = last?.usage_source || (last?.bill_history_saved_at ? 'bills' : 'appliances');
  const arriving = url.searchParams.get('from') === 'solar';
  const useHandoff = last && arriving && (!requested || requested === lastSource);
  const loaded = await store.load();
  if (scope !== store.getSessionKey() || loaded.stale) { location.reload(); return; }

  const appliances = loaded.appliances.filter(item => item.watt > 0 && (item.daily_kwh ?? item.hours_day) > 0);
  const available = [];
  if (bills?.entries.some(entry => entry.units_kwh > 0)) available.push('bills');
  if (appliances.length) available.push('appliances');

  const preferenceKey = 'ce_usage_source:' + store.getOwnerScope();
  const remembered = sessionStorage.getItem(preferenceKey);
  const source = useHandoff ? lastSource :
    [requested, remembered, last ? lastSource : null, ...available]
      .find(candidate => available.includes(candidate));
  for (const link of el('usageChoices').querySelectorAll('a')) {
    link.hidden = !available.includes(link.dataset.source);
    if (link.dataset.source === source) link.setAttribute('aria-current', 'page');
  }
  el('usageChoices').hidden = available.length < 2 &&
      !(useHandoff && available.length && !available.includes(lastSource));

  const standaloneTrial = last && (last.trial_usage || last.use_demo_fallback ||
    (!last.usage_source && last.manual_monthly_kwh > 0));
  if (useHandoff || (!source && standaloneTrial)) {
    plan = last;
  } else if (source) {
    plan = await store.sizeUsagePlan(source, settings, bills, appliances);
    if (scope !== store.getSessionKey()) { location.reload(); return; }
  }
  if (source && (requested || arriving || available.length === 1)) sessionStorage.setItem(preferenceKey, source);
  historyEntries = plan?.bill_history || [];
  fromBills = plan?.usage_source === 'bills' || historyEntries.length > 0;
  el('sourceState').hidden = !loaded.error;
  if (loaded.error) {
    el('sourceState').textContent = 'Your saved appliances could not be loaded.';
    el('retrySource').hidden = false;
    if (!plan && store.getPlanningGoal() !== 'off-grid') return;
  }
  if (store.getPlanningGoal() === 'off-grid') renderOffGridBudget();
  else init();
}

el('retrySource').addEventListener('click', () => location.reload());
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
loadUsagePlan().catch(() => {
  el('sourceState').hidden = false;
  el('sourceState').textContent = 'We couldn’t load your solar estimate. Try again to recalculate it.';
  el('retrySource').hidden = false;
});
