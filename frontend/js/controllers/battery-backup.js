'use strict';

SA.Sidebar.mount('#sa-sidebar-root');
const el = id => document.getElementById(id);
const number = (value, digits = 2) => value.toLocaleString('en-PK', {maximumFractionDigits: digits});
const money = value => 'Rs. ' + number(value, 0);
const kwh = (value, digits) => number(value, digits) + ' kWh';
const example = [
  {name: 'Ceiling fans', watt: 75, qty: 2, surge_w: 75},
  {name: 'LED lights', watt: 10, qty: 6, surge_w: 10},
  {name: 'Refrigerator', watt: 150, qty: 1, surge_w: 600},
  {name: 'Wi-Fi router and laptop', watt: 50, qty: 1, surge_w: 50},
];

let saved = [];
let hasUnknownGeyserPower = false;
let appliances = [];
let isExample = false;
let preferredBank = null;
let requestId = 0;
let timer;
let lastPlan = null;
let quote = null;
let quoteTarget = null;
let selectedMarketBattery = null;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function numericField(labelText, value, min, max, onInput, step = 'any') {
  const label = element('label', labelText);
  const input = document.createElement('input');
  input.type = 'number';
  input.min = min;
  if (max !== null) input.max = max;
  input.step = step;
  input.value = value ?? '';
  input.required = min > 0;
  input.addEventListener('input', () => {
    onInput(input.value === '' ? null : input.valueAsNumber);
    schedule();
  });
  label.append(input);
  return label;
}

function drawAppliances() {
  el('applianceList').replaceChildren();
  for (const appliance of appliances) {
    const row = element('div', undefined, 'bp-item');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = appliance.selected;
    const name = element('span', appliance.name);
    name.append(element('small', number(appliance.watt) + (appliance.referencePump ? ' W each · reference pump estimate' : ' W each')));
    label.append(box, name);
    row.append(label);
    if (appliance.available > 1) {
      const qty = numericField('Quantity', appliance.qty, 1, appliance.available, v => { appliance.qty = v; }, '1');
      qty.lastChild.setAttribute('aria-label', 'Backup quantity for ' + appliance.name);
      qty.className = 'bp-qty';
      qty.hidden = !box.checked;
      row.append(qty);
    }
    box.addEventListener('change', () => {
      appliance.selected = box.checked;
      if (row.querySelector('.bp-qty')) row.querySelector('.bp-qty').hidden = !box.checked;
      drawLoadFields();
      schedule();
    });
    el('applianceList').append(row);
  }
  drawLoadFields();
}

function drawLoadFields() {
  const chosen = appliances.filter(a => a.selected);
  el('loadSettings').hidden = !chosen.length;
  el('loadFields').replaceChildren();
  for (const a of chosen) {
    const group = element('fieldset', undefined, 'bp-fields');
    group.append(element('legend', a.name));
    const duration = el('backupHours').valueAsNumber;
    const field = numericField('Hours during the outage', a.hours, 0, Number.isFinite(duration) ? duration : null,
      value => { a.hours = value; });
    const input = field.lastChild;
    input.placeholder = Number.isFinite(duration) ? 'All ' + number(duration) + ' hours' : 'Full outage';
    input.setAttribute('aria-label', 'Hours during the outage for ' + a.name);
    group.append(field);
    el('loadFields').append(group);
  }
}

function selectSource(useExample) {
  isExample = useExample;
  preferredBank = null;
  clearQuote();
  appliances = useExample ? example.map(a => ({
    ...a, available: a.qty, selected: true, hours: null, surge_source: 'indicative_preset'
  })) : saved;
  el('sourceNote').textContent = useExample ? 'Example household · Fans, lights, a fridge and Wi-Fi.' :
    saved.length ? 'Select the appliances you want on backup from your saved list.' :
    'Add the appliances you want to use during an outage. You can start with just one.';
  if (!useExample && hasUnknownGeyserPower)
    el('sourceNote').textContent += ' To include your electric geyser, enter its power setting in Appliances.';
  el('editAppliances').textContent = saved.length ? 'Edit saved appliances' : 'Add your appliances';
  el('exampleBtn').hidden = useExample;
  el('restoreBtn').hidden = !useExample || !saved.length;
  drawAppliances();
  schedule();
}

function clearQuote() {
  quote = null;
  quoteTarget = null;
  el('userUnitPrice').value = '';
  el('userInstallCost').value = '';
  el('quoteBox').open = false;
}

function priceRange(cost) {
  if (cost.total_cost_low_pkr === cost.total_cost_high_pkr) return money(cost.total_cost_low_pkr);
  return money(cost.total_cost_low_pkr) + ' – ' + number(cost.total_cost_high_pkr, 0);
}

function buildPayload() {
  const selected = appliances.filter(a => a.selected);
  return {
    backup_hours: el('backupHours').valueAsNumber,
    appliances: selected.map(a => ({
      name: a.name, qty: a.qty, watt: a.watt, duty_factor: a.hours == null ? 1 : a.hours / el('backupHours').valueAsNumber,
      surge_w: a.surge_w ?? null, surge_source: a.surge_source || 'unknown',
    })),
    system_bus_voltage_v: Number(el('busVoltage').value) || null,
    market_battery_id: selectedMarketBattery?.battery_id || null,
  };
}

function status(message, retry = false) {
  el('planStatus').textContent = message;
  el('planStatus').hidden = !message;
  el('retry').hidden = !retry;
}

function schedule() {
  el('useMarketBank').hidden = true;
  el('chooseInverterVoltage').hidden = true;
  el('genericOptions').hidden = !!selectedMarketBattery;
  el('startingBanks').replaceChildren();
  const id = ++requestId;
  clearTimeout(timer);
  lastPlan = null;
  el('printPlan').hidden = el('result').hidden = el('quoteBox').hidden = true;
  renderMarketModel(selectedMarketBattery);
  if (!appliances.some(a => a.selected)) {
    status('Choose at least one appliance to see a backup estimate.');
    return;
  }
  for (const input of el('loadFields').querySelectorAll('input')) {
    input.setCustomValidity(input.value !== '' && input.valueAsNumber === 0
      ? 'Enter a positive time, or untick the appliance.' : '');
  }
  const invalid = [...document.querySelectorAll('#backupHours, #loadFields input, .bp-qty:not([hidden]) input')]
    .find(input => !input.validity.valid);
  if (invalid) {
    status('Check ' + (invalid.getAttribute('aria-label') || invalid.labels[0].textContent).trim() + '. ' + invalid.validationMessage);
    return;
  }
  status('Calculating your backup estimate…');
  timer = setTimeout(() => calculate(id), 130);
}

async function calculate(id) {
  const payload = buildPayload();
  if (payload.system_bus_voltage_v === 12 && !selectedMarketBattery) {
    status('Choose a market battery for your 12 V system.');
    return;
  }
  try {
    const plan = await SA.API.calculateBattery(payload);
    if (id !== requestId) return;
    if (selectedMarketBattery) {
      const row = selectedMarketBattery;
      const market = plan.market_comparison;
      if (quoteTarget !== row.battery_id) clearQuote();
      quoteTarget = row.battery_id;
      if (!market?.units) {
        status(market?.message || 'Could not estimate runtime for this model.');
        el('chooseInverterVoltage').hidden = !market?.requires_inverter_voltage;
        return;
      }
      lastPlan = plan;
      renderMarket(plan, row, market);
      status('');
      return;
    }
    const choice = plan.options.find(o => o.id === (preferredBank || plan.recommended_scenario_id));
    if (quoteTarget !== choice.id) clearQuote();
    quoteTarget = choice.id;
    let cost = choice.cost;
    if (quote) {
      const priced = await SA.API.calculateBattery({...payload, pricing_mode: 'user_quote', ...quote});
      if (id !== requestId) return;
      cost = priced.options.find(o => o.id === choice.id).cost;
    }
    lastPlan = plan;
    render(plan, choice, cost);
    status('');
  } catch (error) {
    if (id === requestId) {
      status('Could not update the estimate. ' + (error.message || 'Please try again.'), true);
      if (quote) el('quoteBox').hidden = false;
    }
  }
}

function render(plan, bank, cost) {
  const recommended = bank.id === plan.recommended_scenario_id;
  el('resultTitle').textContent = (isExample ? 'Example · ' : '') + (recommended ? 'Recommended battery setup' : 'Selected battery setup');
  el('batteryName').textContent = bank.total_units + ' × ' + bank.short_name;
  el('ratedCapacity').textContent = number(bank.unit_voltage_v) + ' V / ' + number(bank.unit_ah) + ' Ah each · ' + kwh(bank.total_nameplate_kwh) + ' total capacity · ' + kwh(bank.total_usable_ac_kwh) + ' usable at home';
  showRuntime(bank.modeled_runtime_hours, plan.backup_hours);
  el('priceTitle').textContent = quote ? 'Cost from your quote' : 'Estimated installed cost';
  el('bankPrice').textContent = priceRange(cost);
  const quoteNote = quote?.user_install_cost_pkr ? 'Includes ' + money(cost.install_allowance_mid_pkr) + ' for installation and wiring.' : 'No separate installation or wiring charge entered.';
  el('priceBasis').textContent = quote ?
    'Based on your quoted price per battery. ' + quoteNote :
    'Includes batteries and an installation allowance. Pakistan price estimate dated ' + plan.price_benchmark_date + '.';
  el('energyBasis').textContent = 'Selected appliances need ' + kwh(plan.required_ac_energy_kwh) + ' for ' + number(plan.backup_hours) +
    ' hours at an average of ' + number(plan.continuous_load_w) + ' W.';
  el('compatibility').replaceChildren(...bank.warnings.map(w => element('p', w, 'bp-warning')));
  if (appliances.some(a => a.selected && /fridge|refrigerator|freezer|pump/i.test(a.name))) {
    el('compatibility').append(element('p', 'Ask your installer to confirm your inverter can start appliances with a motor, such as a fridge or pump.', 'bp-muted'));
  }
  el('powerCheck').textContent = 'Runtime assumes the same average appliance use continues.';
  const specs = [
    ['Minimum rated storage for this target', kwh(bank.required_dc_nameplate_kwh)],
    ['Battery model', bank.model_label], ['Battery arrangement', bank.string_topology_label],
    ['Usable share of stored energy', number(bank.dod * 100) + '% depth of discharge'],
    ['Discharge efficiency', number(bank.discharge_efficiency * 100) + '%'],
    ['Energy needed by appliances', number(plan.continuous_load_kw, 3) + ' kW × ' + number(plan.backup_hours) + ' h = ' + kwh(plan.required_ac_energy_kwh)],
  ];
  renderSpecs(specs);
  el('specsTitle').textContent = 'View specifications';
  renderAlternatives(plan, bank);
  renderStartingOptions(plan);
  el('quoteFor').textContent = 'Enter the quoted price for one ' + bank.model_label + '.';
  el('result').hidden = el('quoteBox').hidden = el('printPlan').hidden = false;
}

function renderStartingOptions(plan) {
  const picker = el('marketBatteries');
  const starts = el('startingBanks');
  starts.replaceChildren();
  if (picker.querySelector('.bp-picker') && plan.market_starting_options?.length) {
    starts.append(element('strong', plan.market_starting_options[0].bus + ' V market options · hardware only'));
    for (const option of plan.market_starting_options) {
      const button = element('button', option.units + ' × ' + option.name + ' · ' + money(option.hardware_pkr));
      button.type = 'button';
      button.onclick = () => picker.dispatchEvent(new CustomEvent('choose-battery', {detail: option}));
      starts.append(button);
    }
  }
}

function renderSpecs(specs) {
  el('specs').replaceChildren(...specs.map(([key, value]) => {
    const row = document.createElement('div');
    row.append(element('dt', key), element('dd', value));
    return row;
  }));
}

function showRuntime(hours, target) {
  el('runtime').textContent = '≈ ' + number(hours, 1) + ' h';
  const delta = hours - target;
  el('runtimeMargin').textContent = Math.abs(delta) < .05 ? 'Meets your target'
    : (delta > 0 ? '+' : '−') + number(Math.abs(delta), 1) + ' h vs ' + number(target) + ' h target';
}

function renderMarketModel(row) {
  el('marketModel').hidden = !row;
  el('resultTitle').textContent = row ? row.brand + ' · ' + row.exact_model : 'Your backup estimate';
  if (!row) return;
  const rating = [row.chemistry];
  if (row.nominal_voltage_v) rating.push(number(Number(row.nominal_voltage_v)) + ' V');
  if (row.nominal_capacity_ah) rating.push(number(Number(row.nominal_capacity_ah)) + ' Ah');
  el('modelRating').textContent = rating.join(' · ');
  const capacity = [];
  if (row.nominal_energy_kwh_dc) capacity.push(kwh(Number(row.nominal_energy_kwh_dc)) + ' rated');
  capacity.push(row.usable_energy_kwh_dc ? kwh(Number(row.usable_energy_kwh_dc), 3) + ' usable DC per battery' : 'Usable capacity to confirm');
  el('modelCapacity').textContent = capacity.join(' · ');
  el('modelUnitPrice').textContent = row.hardware_price_pkr
    ? money(Number(row.hardware_price_pkr)) + ' listed per battery'
    : 'Ask a dealer for the unit price';
}

function renderMarket(plan, row, market) {
  el('batteryName').textContent = market.units === 1 ? '1 battery' : number(market.units, 0) + ' batteries';
  el('ratedCapacity').textContent = market.bus_voltage_v + ' V inverter class · ' + kwh(market.usable_ac_kwh) + ' usable at home';
  showRuntime(market.hours, plan.backup_hours);
  const installation = quote?.user_install_cost_pkr || 0;
  const cost = quote ? market.units * quote.user_unit_price_pkr + installation : market.hardware_pkr;
  el('priceTitle').textContent = quote && installation ? 'Quoted battery and installation cost' : 'Battery hardware cost';
  el('bankPrice').textContent = cost == null ? 'Quote required' : money(cost);
  el('priceBasis').textContent = quote ? money(quote.user_unit_price_pkr) + ' per battery · ' +
    (installation ? money(installation) + ' installation and wiring' : 'hardware only') :
    row.hardware_price_pkr ? (row.local_price_source_name || 'Listed price') + ' · ' + row.price_date + ' · installation extra' : 'Enter a dealer quote to price this bank.';
  el('energyBasis').textContent = number(plan.continuous_load_w) + ' W average load · ' +
    kwh(plan.required_ac_energy_kwh) + ' needed for ' + number(plan.backup_hours) + ' hours';
  const details = [
    ['Bank arrangement', market.parallel_groups + (market.parallel_groups === 1 ? ' string of ' : ' strings of ') + market.series_units],
    ['Assumed discharge efficiency', market.efficiency_pct + '%'],
  ];
  if (row.continuous_discharge_kw) details.push(['Continuous discharge per battery', row.continuous_discharge_kw + ' kW']);
  renderSpecs(details);
  el('specsTitle').textContent = 'View bank calculation';
  el('powerCheck').textContent = [row.energy_basis_note, row.dod_condition_pct && row.dod_condition_pct + '% depth of discharge',
    !row.continuous_discharge_kw && 'Continuous power rating unknown. Confirm this load with the dealer.',
    market.parallel_groups > 2 && row.chemistry !== 'LFP' && 'Several parallel strings are needed. Confirm bank weight, layout and discharge performance with your installer.'
  ].filter(Boolean).join(' ');
  el('compatibility').replaceChildren(element('p', 'Confirm inverter support, starting loads and the permitted number of batteries for this model.', 'bp-muted'));
  el('quoteFor').textContent = 'Enter the price for one ' + row.brand + ' ' + row.exact_model + '.';
  const goal = SA.ApplianceStore.getPlanningGoal();
  el('useMarketBank').hidden = cost == null || isExample || goal === 'on-grid';
  el('result').hidden = el('quoteBox').hidden = el('printPlan').hidden = false;
}

function renderAlternatives(plan, selected) {
  const voltage = Number(el('busVoltage').value);
  const labels = plan.options.filter(bank => !voltage || bank.bus_voltage_v === voltage).map(bank => {
    const label = element('label', undefined, 'bp-choice');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'bank';
    radio.value = bank.id;
    radio.checked = bank.id === selected.id;
    radio.addEventListener('change', () => {
      preferredBank = bank.id;
      clearQuote();
      quoteTarget = bank.id;
      render(plan, bank, bank.cost);
      el('alternatives').querySelector('input:checked').focus();
    });
    const labelText = bank.short_name + (bank.id === plan.recommended_scenario_id ? ' · Recommended' : '');
    const title = element('span', labelText);
    title.append(element('small', bank.total_units + ' units · ' + number(bank.modeled_runtime_hours, 1) + ' hours · ' + priceRange(bank.cost)));
    label.append(radio, title);
    return label;
  });
  el('alternatives').replaceChildren(...labels);
}

// The tab keeps backup choices during a visit to Appliance Manager.
function draftKey() {
  return 'sa_battery_visit:' + SA.ApplianceStore.getOwnerScope();
}

el('editAppliances').addEventListener('click', () => {
  const selected = saved.filter(a => a.selected).map(a => ({id: a.id, qty: a.qty, hours: a.hours}));
  sessionStorage.setItem(draftKey(), JSON.stringify({
    duration: el('backupHours').value, voltage: el('busVoltage').value, selected,
  }));
});

function restoreApplianceVisit() {
  const key = draftKey();
  const raw = sessionStorage.getItem(key);
  if (!raw) return;
  sessionStorage.removeItem(key);
  let visit;
  try { visit = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(visit?.selected)) return;
  el('backupHours').value = visit.duration;
  el('busVoltage').value = visit.voltage || '';
  for (const a of saved) {
    const previous = visit.selected.find(item => item.id === a.id);
    if (previous) {
      a.selected = true;
      a.qty = Math.min(a.available, previous.qty || 1);
      a.hours = previous.hours ?? null;
    }
  }
}

async function load() {
  try {
    const data = await SA.ApplianceStore.load();
    if (data.stale) { location.reload(); return; }
    if (data.error) throw new Error(data.error);
    hasUnknownGeyserPower = data.appliances.some(a => a.usage_profile?.family === 'Electric geyser' && a.watt === 0);
    saved = data.appliances.filter(a => a.watt > 0 && a.qty > 0).map(a => ({
      id: a.id, name: a.name, watt: a.watt, qty: a.qty, available: a.qty, selected: false, hours: null,
      referencePump: a.usage_profile?.variant === 'Water pump' && !Number(a.usage_profile.settings?.watts),
    }));
    restoreApplianceVisit();
    selectSource(false);
  } catch {
    el('sourceNote').textContent = 'Your saved appliances could not be loaded.';
    el('exampleBtn').hidden = false;
    status('Retry loading your appliances or try the example.', true);
  }
}

el('exampleBtn').onclick = () => selectSource(true);
el('restoreBtn').onclick = () => selectSource(false);
el('backupHours').oninput = () => { drawLoadFields(); schedule(); };
el('busVoltage').onchange = () => { preferredBank = null; schedule(); };
el('chooseInverterVoltage').onclick = () => {
  el('inverterSettings').open = true;
  el('busVoltage').focus();
};
el('retry').onclick = () => appliances.some(a => a.selected) ? schedule() : load();
el('clearQuote').onclick = () => { clearQuote(); schedule(); };
el('printPlan').onclick = () => window.print();
el('applyQuote').onclick = () => {
  if (!lastPlan) return;
  const price = el('userUnitPrice');
  if (!price.reportValidity() || !el('userInstallCost').reportValidity()) return;
  quote = {user_unit_price_pkr: price.valueAsNumber, user_install_cost_pkr: el('userInstallCost').valueAsNumber || 0};
  schedule();
};
window.addEventListener('pageshow', event => {
  if (event.persisted && SA.ApplianceStore.getPlanningGoal() !== 'on-grid') load();
});
window.addEventListener('storage', event => {
  if (event.key === 'sa_token' || event.key === 'sa_user') location.reload();
});
el('marketBatteries').addEventListener('battery-picker-ready', () => {
  if (lastPlan && !selectedMarketBattery) renderStartingOptions(lastPlan);
});
el('useMarketBank').onclick = () => {
  const bank = lastPlan?.market_comparison;
  if (!bank?.units || isExample || !selectedMarketBattery) return;
  const key = SA.ApplianceStore.getPlanningGoal() === 'off-grid' ? 'off_grid_bank:' : 'market_bank:';
  sessionStorage.setItem(key + SA.ApplianceStore.getOwnerScope(), JSON.stringify({
    battery_id: selectedMarketBattery.battery_id, name: selectedMarketBattery.brand + ' ' + selectedMarketBattery.exact_model,
    target_hours: lastPlan.backup_hours, usable_ac_kwh: bank.usable_ac_kwh,
    hardware_pkr: bank.hardware_pkr, quote: quote ? {...quote} : null, units: bank.units, hours: bank.hours, load_w: lastPlan.continuous_load_w,
  }));
  location.href = 'cost-estimate.html?from=battery';
};
if (SA.ApplianceStore.getPlanningGoal() === 'on-grid') {
  for (const button of document.querySelectorAll('[data-battery-goal]')) {
    button.onclick = () => {
      SA.ApplianceStore.setPlanningGoal(button.dataset.batteryGoal);
      location.reload();
    };
  }
} else {
  SA.MarketPicker(el('marketBatteries'), 'batteries', row => { selectedMarketBattery = row; schedule(); });
  load();
}
