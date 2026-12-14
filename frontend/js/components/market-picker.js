'use strict';

SA.panelHasCurrentPrice = row => !!row.price_pkr_per_panel && !!row.price_date &&
  row.local_availability_status !== 'stale_listing' && row.evidence_status !== 'verified_datasheet_price_stale_or_unverified';

function mountPanelPicker(root, records, show, details) {
  const menu = document.getElementById('panelPickerTemplate').content.firstElementChild.cloneNode(true);
  const trigger = menu.querySelector('summary');
  const search = menu.querySelector('input');
  const watts = menu.querySelector('select');
  const body = menu.querySelector('tbody');
  const empty = menu.querySelector('[role="status"]');
  const wattages = new Set(records.map(row => Number(row.rated_power_w)).filter(w => w > 0));
  for (const w of [...wattages].sort((a, b) => a - b)) watts.add(new Option(w + ' W', String(w)));
  function filterRows() {
    const query = search.value.trim().toLowerCase();
    for (const tr of body.rows) {
      tr.hidden = !tr.dataset.name.includes(query) || (watts.value !== '' && tr.dataset.watts !== watts.value);
    }
    empty.hidden = !!body.querySelector('tr:not([hidden])');
    menu.querySelector('.panel-picker-results').scrollTop = 0;
  }
  for (const row of records) {
    const tr = body.insertRow();
    const name = row.brand + ' · ' + row.exact_model;
    tr.dataset.name = (name + ' ' + (row.series_or_family || '')).toLowerCase();
    tr.dataset.watts = row.rated_power_w ? String(Number(row.rated_power_w)) : '';
    const select = document.createElement('button');
    select.type = 'button';
    select.textContent = name;
    tr.insertCell().append(select);
    tr.insertCell().textContent = row.rated_power_w || '/';
    tr.insertCell().textContent = SA.panelHasCurrentPrice(row) ? Number(row.price_pkr_per_panel).toLocaleString('en-PK') : 'Quote';
    tr.onclick = () => {
      trigger.textContent = name;
      menu.open = false;
      trigger.focus();
      show(row.panel_id);
    };
  }
  search.oninput = filterRows;
  watts.onchange = filterRows;
  menu.ontoggle = () => {
    if (menu.open) { search.focus(); search.select(); }
  };
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      event.preventDefault();
      menu.open = false;
      trigger.focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  root.replaceChildren(menu, details);
  filterRows();
  const previous = records.find(row => row.panel_id === root.dataset.restore);
  if (previous) {
    trigger.textContent = previous.brand + ' · ' + previous.exact_model;
    show(previous.panel_id);
  }
}

function mountBatteryPicker(root, records, show, details) {
  const menu = document.getElementById('batteryPickerTemplate').content.firstElementChild.cloneNode(true);
  const search = menu.querySelector('input');
  const type = menu.querySelector('.bp-type');
  const voltage = menu.querySelector('.bp-voltage');
  const inverter = document.getElementById('busVoltage');
  const trigger = menu.querySelector('summary');
  const body = menu.querySelector('tbody');
  const labels = {LFP: 'Lithium (LFP)', 'AGM-Gel VRLA Lead-Acid': 'AGM / VRLA',
    'Tall-Tubular Lead-Acid': 'Tubular lead-acid', 'Sealed Deep-Cycle Lead-Acid': 'Sealed deep-cycle'};
  for (const chemistry of new Set(records.map(row => row.chemistry)))
    type.add(new Option(labels[chemistry] || chemistry, chemistry));

  function choose(row) {
    menu.open = false;
    trigger.textContent = row ? 'Change battery · ' + row.exact_model : 'Choose a battery';
    show(row?.battery_id);
    trigger.focus();
  }
  function renderRows() {
    body.replaceChildren();
    const bus = Number(voltage.value);
    const query = search.value.toLowerCase().trim();
    const matches = records.filter(row => {
      const v = Number(row.nominal_voltage_v);
      const lithiumClass = ({12.8:12, 25.6:24, 51.2:48})[v] || v;
      const voltageFits = !bus || (row.chemistry === 'LFP' ? lithiumClass === bus : v > 0 && bus % v === 0);
      return voltageFits && (!type.value || row.chemistry === type.value) &&
        (row.brand + ' ' + row.exact_model).toLowerCase().includes(query);
    });
    for (const [title, group] of [
      ['Category defaults', matches.filter(row => row.category_default)],
      ['Other models', matches.filter(row => !row.category_default)],
    ]) {
      if (!group.length) continue;
      const heading = document.createElement('th');
      heading.colSpan = 5;
      heading.textContent = title;
      body.insertRow().append(heading);
      for (const row of group) {
        const tr = body.insertRow();
        tr.dataset.model = row.battery_id;
        const cell = tr.insertCell();
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = row.brand + ' · ' + row.exact_model;
        cell.append(button);
        const chemistry = labels[row.chemistry] || row.chemistry;
        const volts = Number(row.nominal_voltage_v) + ' V';
        const meta = document.createElement('small');
        meta.className = 'bp-mobile-meta';
        meta.textContent = chemistry + ' · ' + volts;
        cell.append(meta);
        for (const value of [chemistry, volts]) {
          const detail = tr.insertCell();
          detail.className = 'bp-detail-col';
          detail.textContent = value;
        }
        tr.insertCell().textContent = row.usable_energy_kwh_dc ? Number(row.usable_energy_kwh_dc).toLocaleString('en-PK', {maximumFractionDigits:2}) : '—';
        tr.insertCell().textContent = row.hardware_price_pkr ? Number(row.hardware_price_pkr).toLocaleString('en-PK') : 'Quote';
        tr.onclick = () => choose(row);
      }
    }
    menu.querySelector('[role=status]').hidden = matches.length > 0;
    menu.querySelector('.bp-scroll').scrollTop = 0;
  }
  menu.querySelector('.bp-generic').onclick = () => choose(null);
  menu.ontoggle = () => {
    if (menu.open) { voltage.value = inverter.value; renderRows(); search.focus(); }
  };
  menu.onkeydown = event => {
    if (event.key === 'Escape') { menu.open = false; trigger.focus(); }
  };
  search.oninput = type.onchange = renderRows;
  voltage.onchange = () => {
    inverter.value = voltage.value;
    inverter.dispatchEvent(new Event('change'));
  };
  inverter.addEventListener('change', () => { voltage.value = inverter.value; renderRows(); });
  document.addEventListener('pointerdown', event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  root.addEventListener('choose-battery', event => {
    const row = records.find(item => item.battery_id === event.detail.battery_id);
    if (!row) return;
    inverter.value = String(event.detail.bus);
    inverter.dispatchEvent(new Event('change'));
    choose(row);
  });
  voltage.value = inverter.value;
  root.replaceChildren(menu, details);
  renderRows();
  root.dispatchEvent(new Event('battery-picker-ready'));
}

const businessFinanceIds = new Set(['fin-js-smart-roshni-solar', 'fin-pmyb-als-solar', 'fin-hbl-farm-irrigation-solar']);
SA.isHouseholdFinance = row => row.product_status.startsWith('active_') && !businessFinanceIds.has(row.financing_id);

function mountFinancePicker(root, records, show, details) {
  const menu = document.getElementById('financePickerTemplate').content.firstElementChild.cloneNode(true);
  const summary = menu.querySelector('summary');
  const search = menu.querySelector('input');
  const scope = menu.querySelector('[data-scope]');
  const type = menu.querySelector('[data-type]');
  const status = menu.querySelector('[data-status]');
  const body = menu.querySelector('tbody');
  function filter() {
    body.replaceChildren();
    const query = search.value.trim().toLowerCase();
    for (const row of records) {
      const name = row.institution_name + ' ' + row.exact_product_name;
      const structure = row.islamic_or_conventional;
      if ((scope.value === 'home' && !SA.isHouseholdFinance(row)) ||
          (type.value && !structure.includes(type.value) && structure !== 'Mixed / Both') ||
          (status.value && row.product_status !== status.value) || !name.toLowerCase().includes(query)) continue;
      const tr = body.insertRow();
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = row.exact_product_name;
      const bank = document.createElement('small');
      bank.textContent = row.institution_name;
      tr.insertCell().append(button, bank);
      tr.insertCell().textContent = row.min_down_payment_pct ? Number(row.min_down_payment_pct) + '%' : 'Ask lender';
      const min = row.tenor_min_years, max = row.tenor_max_years;
      tr.insertCell().textContent = max ? (min && min !== max ? min + '–' : min ? '' : 'Up to ') + max + ' yr' : 'Ask lender';
      button.onclick = () => {
        summary.textContent = row.exact_product_name;
        menu.open = false;
        summary.focus();
        show(row.financing_id);
      };
    }
    menu.querySelector('[role="status"]').hidden = body.rows.length > 0;
  }
  menu.oninput = filter;
  menu.ontoggle = () => { if (menu.open) search.focus(); };
  menu.onkeydown = event => {
    if (event.key === 'Escape') { menu.open = false; summary.focus(); }
  };
  document.addEventListener('pointerdown', event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  root.replaceChildren(menu, details);
  filter();
}

SA.MarketPicker = async function (root, kind, onChange, sourceContainer) {
  const config = {
    panels: ['panel_id', 'Panel model'], batteries: ['battery_id', 'Battery model'],
    financing: ['financing_id', 'Financing product'],
  };
  const [id, label] = config[kind];
  root.textContent = 'Loading ' + kind + '…';
  let records;
  try {
    records = await SA.API.marketCatalogue(kind);
  } catch {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Reload ' + kind;
    retry.onclick = () => SA.MarketPicker(root, kind, onChange, sourceContainer);
    root.replaceChildren('Catalogue unavailable. ', retry);
    return;
  }
  const details = document.createElement('div');
  details.className = 'market-details';
  function show(key) {
    const current = records.find(row => row[id] === key);
    details.replaceChildren();
    sourceContainer?.replaceChildren();
    if (current) {
      const r = current;
      const price = value => value ? 'Rs. ' + Number(value).toLocaleString('en-PK') : 'Quote required';
      const facts = kind === 'panels' ? [
        r.rated_power_w + ' W · ' + r.length_mm + ' × ' + r.width_mm + ' mm',
        SA.panelHasCurrentPrice(r) ? price(r.price_pkr_per_panel) + ' per panel · ' + r.price_date : 'Quote required',
      ] : kind === 'batteries' ? [] : [r.institution_name + ' · ' + r.product_status.replaceAll('_', ' '),
        r.eligibility_summary, r.down_payment_notes, r.published_rate_formula, r.kibor_benchmark_date && 'Rate benchmark dated ' + r.kibor_benchmark_date, r.product_scope_and_battery_inclusion, r.processing_and_other_fees];
      if (r.evidence_status === 'seller_price_reference_dimensions') facts.push('Roof fit uses estimated dimensions. Confirm the size on your quote.');
      if (kind !== 'panels' && r.local_availability_status) facts.push(r.local_availability_status.replaceAll('_', ' '));
      const sources = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = (kind === 'financing' ? 'Eligibility, fees and sources · ' : 'Sources and limitations · ') + r.date_checked;
      sources.append(summary);
      for (const fact of (kind === 'batteries' ? [] : facts.filter(Boolean))) {
        const p = document.createElement('p');
        p.textContent = fact;
        (kind === 'financing' ? sources : details).append(p);
      }
      for (const [text, url] of [['Specifications', r.datasheet_source_url], ['Price source', r.local_price_source_url],
                                 ['Official terms', r.term_source_url], ['Schedule of charges', r.soc_or_kfs_url]]) {
        if (!url || !/^https?:\/\//i.test(url)) continue;
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = text;
        sources.append(link, ' ');
      }
      const note = document.createElement('p');
      note.textContent = r.evidence_gaps;
      sources.append(note);
      (sourceContainer || details).append(sources);
    }
    onChange(current || null);
  }
  if (kind === 'batteries') {
    mountBatteryPicker(root, records, show, details);
    return;
  }
  if (kind === 'panels') {
    mountPanelPicker(root, records, show, details);
    return;
  }
  mountFinancePicker(root, records, show, details);
};
