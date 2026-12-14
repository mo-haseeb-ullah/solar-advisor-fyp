'use strict';
(() => {
  SA.Sidebar.mount('#sa-sidebar-root');
  const { catalog, calculate, availableVariants, customWatts, kettleEnergy, alwaysOnTank, standingLoss, tankExample } = SA.ApplianceRoutines;
  const store = SA.ApplianceStore;
  const byId = (id) => document.getElementById(id);
  const form = byId('editor');
  const fmt = (value) => value.toLocaleString('en-PK', { maximumFractionDigits: 1 });
  const month = 365 / 12;
  const geyserExampleRate = 40; // Illustrative rupees per kWh for the two tank examples.
  const wattageNames = { Heating: 'room heater', Microwave: 'microwave', 'Room cooler': 'room cooler' };
  const coolerTypes = { '12 V cooler': 'Battery-powered cooler (12 V DC)' };
  const timerWash = 'Timer / twin-tub (cold wash)';
  const unsureWash = 'Automatic · setting unsure';
  const washerProgrammes = {
    'Automatic · tap-temperature wash': 'Cold / tap water',
    'Automatic · cold wash': 'Cold / tap water (saved preset)',
    'Automatic · hot wash (60 °C)': '60°C · machine heats water',
    'Automatic · eco wash': 'Eco programme',
    'Automatic · geyser supplies hot water': 'Hot water from my geyser',
    [unsureWash]: 'I’m not sure',
  };
  const washHints = {
    'Automatic · tap-temperature wash': 'Choose this when the washer runs on tap water without heating it.',
    'Automatic · cold wash': 'Your saved cold-wash estimate uses the earlier reference range.',
    'Automatic · hot wash (60 °C)': 'A built-in heater warms the water during this cycle. The machine can do this with just a cold tap connected.',
    'Automatic · eco wash': 'Use this for an energy-saving heated programme. Choose Cold if your eco wash runs at tap temperature.',
    'Automatic · geyser supplies hot water': 'Choose this when the geyser does all the heating. We estimate the washer’s electricity using a cold cycle as a reference. Count electric water heating under Electric geyser.',
    [unsureWash]: 'If you usually press Start and don’t know the temperature, use this broader estimate.',
  };
  const fromBattery = new URLSearchParams(location.search).get('from') === 'battery';
  const defaults = { qty: 1, days: 7, speed: 'Unsure', size: '1.5 ton', coolDays: 30, months: 12 };
  let items = [],
    current = null,
    ready = false,
    busy = false,
    dirty = false,
    lastFocus;
  let initialFamily = { '#washing-machine': 'Washing machine', '#electric-geyser': 'Electric geyser' }[location.hash];
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function btn(text, action, label) {
    const el = node('button', text);
    el.type = 'button';
    el.onclick = action;
    if (label) el.setAttribute('aria-label', label);
    return el;
  }
  function bounds(item) {
    if (item.usage_profile) return [item.usage_profile.daily_low, item.usage_profile.daily_high];
    const daily = (item.qty * item.watt * item.hours * item.days) / 7000;
    return [daily, daily];
  }
  function units(lo, hi) {
    const a = fmt(lo * month),
      b = fmt(hi * month);
    return (a === b ? a : a + '–' + b) + ' units';
  }
  function wholeRange(values, multiplier = 1) {
    return values.map(value => Math.round(value * multiplier).toLocaleString('en-PK')).join('–');
  }
  function describe(item) {
    const p = item.usage_profile,
      s = p?.settings || {};
    if (p?.family === 'Electric geyser' && s.timing === alwaysOnTank) return 'Always on · ' + s.tankSize + ' reference tank';
    if (p?.family === 'Electric geyser' && ['Always on / unsure', 'Unsure'].includes(s.timing)) return 'Runtime unknown';
    if (p?.family === 'Kettle' && s.fill) return (s.boils || 'Unknown') + ' boils/day · ' + s.fill + ' · ' + item.days + ' days/week';
    if (p && catalog[p.family]?.mode === 'sessions' && p.variant !== 'Timer / twin-tub (cold wash)')
      return s.sessions ? s.sessions + ' uses per week in total' : 'Weekly use unknown';
    if (p?.family === 'Room cooler')
      return (item.hours || 'Unknown') + ' h/day · ' + item.days + ' days/week · ' + (s.months ?? 12) + ' months/year';
    if (p && catalog[p.family]?.mode === 'daily')
      return s.year ? s.year + ' units/year each' : 'Daily fridge or freezer use';
    if (p?.family === 'AC')
      return [
        s.hours ? s.hours + ' h on cooling days' : 'Cooling hours needed',
        s.coolDays + ' days/month',
        s.months + ' months/year',
      ].join(' · ');
    if (s.minutes) return s.minutes + ' min/day · ' + item.days + ' days/week';
    return item.hours ? item.hours + ' h/day · ' + item.days + ' days/week' : 'Daily hours needed';
  }
  function render() {
    const saved = byId('saved');
    saved.replaceChildren();
    let low = 0,
      high = 0,
      dailyPlan = 0,
      pending = 0, geyserLimits = 0, standbyExamples = 0;
    const contributions = new Map();
    for (const item of items) {
      const [lo, hi] = bounds(item);
      const planned = item.daily_kwh ?? (lo + hi) / 2;
      dailyPlan += planned;
      low += lo;
      const upperOnly = item.usage_profile?.family === 'Electric geyser' && hi > 0;
      if (upperOnly) geyserLimits++;
      else high += hi;
      const family = item.usage_profile?.family || item.name;
      contributions.set(family, (contributions.get(family) || 0) + planned);
      const label = item.qty + ' × ' + item.name;
      const row = node('tr', null, 'ap-row');
      const name = node('th', item.name);
      name.scope = 'row';
      const quantity = node('td', String(item.qty));
      quantity.dataset.label = 'Quantity';
      const routine = node('td', describe(item));
      routine.dataset.label = 'Routine';
      const settings = item.usage_profile?.settings;
      const standby = item.usage_profile?.family === 'Electric geyser' && settings?.timing === alwaysOnTank
        ? tankExample(settings.tankSize, item.qty) : null;
      if (standby) standbyExamples++;
      else if (!hi) pending++;
      const monthly = node('td', standby ? wholeRange(standby.standby) + ' standby units / 30 days (reference)'
        : upperOnly ? 'Up to ' + units(hi, hi) : hi ? units(lo, hi) : 'Awaiting estimate');
      monthly.dataset.label = 'Monthly use';
      const actionCell = node('td');
      const actions = node('div', null, 'ap-actions');
      actions.append(
        btn('Edit', (e) => open(null, item, e.currentTarget), 'Edit ' + label),
        btn('Remove', () => remove(item), 'Remove ' + label),
      );
      actionCell.append(actions);
      row.append(name, quantity, routine, monthly, actionCell);
      saved.append(row);
    }
    byId('savedTable').hidden = !items.length;
    const empty = byId('savedEmpty');
    empty.hidden = Boolean(items.length);
    empty.textContent = ready
      ? 'Your first saved appliance will appear here.'
      : 'Appliance list unavailable.';
    byId('manage').hidden = !items.length;
    byId('total').textContent = high ? units(low, high) : '—';
    const planning = fmt(dailyPlan * month);
    byId('basis').textContent = high
      ? 'Average month for the routines you entered. Solar planning uses ' + planning + ' units/month.'
      : items.length ? 'No monthly planning estimate yet.' : 'Add an appliance and its routine to see your estimate.';
    if (geyserLimits)
      byId('basis').textContent = (high ? byId('basis').textContent + ' ' : '') +
        'Geyser upper limits appear in your list and are excluded from solar sizing.';
    if (standbyExamples)
      byId('basis').textContent += ' Geyser standby examples are shown separately from your household total.';
    if (pending)
      byId('basis').textContent +=
        ' ' +
        pending +
        ' saved ' +
        (pending === 1 ? 'entry needs' : 'entries need') +
        ' more information and ' +
        (pending === 1 ? 'is' : 'are') +
        ' excluded.';
    const top = [...contributions].sort((a, b) => b[1] - a[1])[0];
    byId('topUse').textContent =
      top && high && contributions.size > 1
        ? 'Largest share: ' + top[0] + ' · ' + Math.round((100 * top[1]) / dailyPlan) + '% of estimated use.'
        : '';
    for (const button of document.querySelectorAll('[data-family]')) {
      button.setAttribute('aria-pressed', String(current?.family === button.dataset.family));
      button.disabled = !ready || busy;
    }
    byId('battery').textContent = fromBattery ? 'Return to Battery Backup' : 'Plan battery backup';
  }
  const narrow = window.matchMedia('(max-width: 800px)');
  function placeEditor() {
    const slot = byId('editorSlot');
    byId('editorIdle').hidden = Boolean(current);
    const choice =
      current &&
      [...document.querySelectorAll('[data-family]')].find(
        (button) => button.dataset.family === current.family,
      );
    if (narrow.matches && choice) {
      if (choice.closest('#more')) byId('more').open = true;
      choice.after(form);
    } else if (form.parentElement !== slot) {
      slot.append(form);
    }
  }
  narrow.addEventListener('change', placeEditor);
  function close(focus = true) {
    current = null;
    dirty = false;
    form.hidden = true;
    placeEditor();
    render();
    if (focus) (lastFocus?.isConnected ? lastFocus : byId('custom')).focus();
  }
  function open(family, item, trigger) {
    if (!ready || busy || (dirty && !confirm('Discard the changes in the open editor?'))) return;
    const p = item?.usage_profile;
    family = p && catalog[p.family]?.variants[p.variant] !== undefined ? p.family : family || 'Custom';
    const variant =
      p && catalog[family].variants[p.variant] !== undefined
        ? p.variant
        : family === 'Washing machine' ? unsureWash : availableVariants(family)[0];
    const settings = { ...defaults, ...(p?.settings || {}) };
    if (family === 'Kettle' && !item) settings.fill = '2 cups (500 ml)';
    if (family === 'Electric geyser') {
      delete settings.unitRate;
      settings.power ??= 'Unsure';
      settings.timing ??= 'Known time';
      if (settings.timing === 'Always on / unsure') settings.timing = 'Unsure';
    }
    if (family === 'Water pump' && settings.watts) settings.pumpPower = 'Enter watts';
    if (item) {
      settings.qty = item.qty;
      if (!p || family === 'Custom')
        Object.assign(settings, {
          name: item.name,
          watts: item.watt,
          hours: item.hours || '',
          days: item.days,
        });
    }
    current = { family, variant, settings, item };
    lastFocus = trigger;
    dirty = false;
    form.hidden = false;
    byId('editTitle').textContent =
      (item ? 'Edit ' : 'Add ') + (family === 'Custom' ? 'custom appliance' : family === 'Heating' ? 'room heater' : family);
    byId('save').textContent = item ? 'Save changes' : 'Add to my appliances';
    placeEditor();
    fields();
    render();
    byId('editTitle').focus();
  }
  function fields() {
    const root = byId('fields');
    root.replaceChildren();
    byId('geyserRefill')?.remove();
    const { family, variant, settings: s } = current;
    const spec = catalog[family];
    function field(key, title, options = {}, parent = root) {
      const label = node('label', title);
      const el = node(options.choices ? 'select' : 'input');
      el.name = key;
      if (options.choices) {
        for (const value of options.choices) el.add(new Option(options.labels?.[value] || value, value));
      } else {
        el.type = options.text ? 'text' : 'number';
        if (options.text) el.maxLength = 120;
        else {
          // A zero step base makes the native arrows start at one and keeps
          // manually entered fractions (including saved routines) valid.
          el.min = options.min ?? 0;
          el.max = options.max ?? 24;
          el.step = options.step ?? 'any';
        }
      }
      el.required = !options.optional;
      el.value = options.value ?? (key === 'variant' ? variant : (s[key] ?? ''));
      el.oninput = () => {
        el.setCustomValidity(
          el.type === 'number' && el.value !== '' && el.valueAsNumber === 0
            ? 'Enter a value greater than zero.' : ''
        );
        dirty = true;
        if (key === 'variant' || key === 'washerType') {
          current.variant = key === 'washerType'
            ? (el.value === 'Automatic' ? unsureWash : timerWash)
            : el.value;
          delete s.measured;
          if (variant === customWatts) delete s.watts;
          if (family === 'Deep freezer') {
            const savedProfile = current.item?.usage_profile;
            if (current.variant === savedProfile?.variant && savedProfile.settings?.year)
              s.year = savedProfile.settings.year;
            else delete s.year;
          }
          fields();
          (root.querySelector('[name=' + key + ']') || root.querySelector('[name=washerType]')).focus();
        } else {
          s[key] = el.value;
          if (['timing', 'power', 'pumpPower'].includes(key)) {
            if (key === 'pumpPower' && el.value !== 'Enter watts') delete s.watts;
            fields();
            root.querySelector('[name=' + key + ']').focus();
          }
          if (family === 'AC' && ['hours', 'size'].includes(key) && s.measured) {
            delete s.measured;
          }
        }
        preview();
      };
      label.append(el);
      parent.append(label);
      return el;
    }
    const variants = availableVariants(family, current.item?.usage_profile?.variant);
    const washerEditor = family === 'Washing machine' && (variant === timerWash || variant in washerProgrammes);
    if (washerEditor)
      field('washerType', 'Washing machine type', { choices: ['Automatic', 'Timer / twin-tub'], value: variant === timerWash ? 'Timer / twin-tub' : 'Automatic' });
    else if (variants.length > 1)
      field('variant', family === 'Washing machine' ? 'Usual wash' : 'Type', {
        choices: variants, labels: family === 'Room cooler' ? coolerTypes : undefined,
      });
    if (family === 'Custom') field('name', 'Appliance name', { text: true });
    const qty = field('qty', 'How many?', { min: 1, max: 1000, step: 1 });
    const controls = node('span', null, 'ap-step');
    qty.after(controls);
    function step(delta) {
      qty.value = Math.min(1000, Math.max(1, (Number(qty.value) || 1) + delta));
      qty.dispatchEvent(new Event('input'));
    }
    controls.append(
      btn('−', () => step(-1), 'One fewer'),
      qty,
      btn('+', () => step(1), 'One more'),
    );
    if (washerEditor && variant !== timerWash) {
      const choices = Object.keys(washerProgrammes).filter(key => variants.includes(key));
      field('variant', 'Which wash do you usually run?', { choices, labels: washerProgrammes });
    }
    if (!spec.variants[variant] && spec.mode !== 'geyser')
      field('watts', family === 'Microwave' ? 'Input power on the label (W)' : 'Watts per appliance (W)', { max: 100000 });
    function duration(title, optional = false, inlineUnit = false) {
      const label = node('label', title);
      const input = node('input');
      const unit = node('select');
      input.type = 'number';
      input.name = 'duration';
      input.required = !optional;
      input.min = 0;
      input.step = 'any';
      unit.setAttribute('aria-label', 'Time unit for ' + title.toLowerCase());
      unit.add(new Option('Minutes', 'minutes'));
      unit.add(new Option('Hours', 'hours'));
      unit.value = s.timeUnit || 'minutes';
      function display() {
        input.max = unit.value === 'hours' ? 24 : 1440;
        input.value = s.minutes ? Number((s.minutes / (unit.value === 'hours' ? 60 : 1)).toFixed(6)) : '';
      }
      display();
      input.oninput = () => {
        dirty = true;
        input.setCustomValidity(input.value !== '' && input.valueAsNumber <= 0 ? 'Enter a positive time.' : '');
        s.minutes = input.value === '' ? '' : input.valueAsNumber * (unit.value === 'hours' ? 60 : 1);
        preview();
      };
      unit.onchange = () => { s.timeUnit = unit.value; display(); };
      if (inlineUnit) {
        const group = node('div', null, 'ap-duration');
        input.id = 'pumpRuntime';
        label.htmlFor = input.id;
        group.append(label, input, unit);
        root.append(group);
        return;
      }
      label.append(input);
      root.append(label);
      const unitLabel = node('label', 'Time unit');
      unitLabel.append(unit);
      root.append(unitLabel);
    }
    if (spec.mode === 'fan' && ['Regular ceiling fan', 'Inverter ceiling fan'].includes(variant))
      field('speed', 'Usual speed', { choices: ['Unsure', 'Low', 'Medium', 'High'] });
    if (spec.mode === 'ac') {
      field('size', 'AC size', { choices: ['Unsure', '0.75 ton', '1 ton', '1.5 ton', '2 ton', 'Other'] });
      field('hours', 'Hours on a cooling day', { optional: fromBattery });
      field('coolDays', 'Cooling days in a 30-day month', { min: 1, max: 30, step: 1 });
      field('months', 'Months you use the AC per year', { min: 1, max: 12, step: 1 });
    } else if (spec.mode === 'geyser') {
      field('power', 'Power setting you use', { choices: ['Unsure', '800 W', '1200 W', '2000 W', 'Other'] });
      if (s.power === 'Other') field('watts', 'Power printed on your geyser (W)', { max: 100000 });
      field('timing', 'Time switched on', { choices: ['Known time', alwaysOnTank, 'Unsure'] });
      if (s.timing === alwaysOnTank) {
        s.tankSize ??= '50 L';
        field('tankSize', 'Reference tank size', { choices: Object.keys(standingLoss) });
      } else if (s.timing === 'Known time') {
        duration('Time switched on per day', fromBattery);
        field('days', 'Days used per week', { max: 7 });
      }
    } else if (variant === 'Timer / twin-tub (cold wash)') {
      duration('Total running time on a laundry day', fromBattery);
      field('days', 'Laundry days per week', { max: 7 });
    } else if (variant === 'Water pump') {
      field('days', 'Days used per week', { max: 7 });
      duration('Daily runtime per pump', true, true);
      s.pumpPower ??= 'Estimate for me';
      field('pumpPower', 'Pump power', { choices: ['Estimate for me', 'Enter watts'] });
      if (s.pumpPower === 'Enter watts')
        field('watts', 'Electrical input (W)', { max: 100000 }).parentElement.classList.add('ap-pump-watts');
    } else if (family === 'Kettle' && s.fill) {
      field('fill', 'Water per boil', { choices: Object.keys(kettleEnergy) });
      field('boils', 'Boils per day, each', { max: 200, optional: fromBattery });
      field('days', 'Days used per week', { max: 7 });
    } else if (spec.mode === 'sessions') {
      field(
        'sessions',
        family === 'Washing machine' ? 'Total washes per week' : 'How many times a week do you cook with it, in total?',
        { max: 1000, optional: fromBattery },
      );
    } else if (spec.mode !== 'daily') {
      if (spec.mode === 'minutes')
        field('minutes', 'Minutes used per day, each', { max: 1440, optional: fromBattery });
      else field('hours', 'Hours used per day, each', { optional: fromBattery });
      field('days', 'Days used per week', { max: 7, step: 'any' });
      if (family === 'Room cooler') field('months', 'Months used per year', { min: 1, max: 12, step: 1 });
    }
    if (family === 'Fridge') {
      const details = node('details');
      details.append(
        node('summary', 'Use the number on my energy sticker'),
        node('p', 'If the energy label says 365 kWh/year, enter 365. Otherwise the fridge size is enough.', 'muted'),
      );
      field('year', 'Units per year for one appliance', { max: 20000, optional: true }, details);
      details.open = Boolean(s.year);
      root.append(details);
    }
    let hint = spec.note;
    if (family === 'Microwave' && variant === customWatts)
      hint = 'Use the watts marked “Input” or “Power consumption” on the label. The front usually shows cooking output.';
    if (variant === '12 V cooler')
      hint = 'Choose this for a cooler that runs on a 12-volt battery supply. We estimate 80–100 watts while it runs.';
    if (family === 'Deep freezer' && +s.year > 0)
      hint = 'Using your saved ' + s.year + ' units/year per freezer. Choosing another type uses its estimate.';
    if (spec.mode === 'ac') hint = 'Count only the months you normally use cooling. This helps estimate your average bill units across the year.';
    if (variant === 'Timer / twin-tub (cold wash)') hint = 'Add up washing and spinning across the day, leaving out breaks. Assumes about 15 minutes washing for every 5 minutes spinning.';
    else if (family === 'Washing machine') hint = washHints[variant] || 'Starting the machine twice on Sunday counts as two washes.';
    if (variant === 'Water pump') {
      hint = 'Add up all runs on a day you use the pump.';
      if (s.pumpPower === 'Estimate for me')
        hint += ' Estimated power is 520–1,250 W. Battery Backup uses 1,250 W.';
    }
    if (family === 'Kettle' && s.fill) hint = 'Based on a reference kettle test. Starting water temperature and model affect energy use.';
    if (spec.mode === 'geyser' && s.timing !== alwaysOnTank)
      hint = 'Use the power setting on your switch or sticker if known. The thermostat pauses heating.';
    byId('hint').textContent = hint;
    preview();
  }
  function preview() {
    const { family, variant, settings: s } = current;
    const r = calculate(family, variant, Number(s.qty), s);
    if (family === 'Washing machine' && variant in washerProgrammes) {
      const [, lo, hi] = catalog[family].variants[variant];
      const draft = byId('draft');
      draft.replaceChildren(node('small', lo + '–' + hi + ' units per wash · reference estimate'));
      if (+s.sessions > 0)
        draft.append(node('strong', units(r.daily_low, r.daily_high) + ' per month'));
      return;
    }
    if (family === 'Electric geyser') {
      if (s.timing === alwaysOnTank) {
        const example = tankExample(s.tankSize, Number(s.qty));
        const history = SA.BillHistoryStore.load();
        const bill = history?.bill_details;
        const hasRate = Number.isFinite(bill?.energy_rate_per_unit) && bill.energy_rate_per_unit > 0 &&
          history.entries.some(row => row.month === bill.billing_month && row.units_kwh === bill.units_kwh);
        const rate = hasRate ? bill.energy_rate_per_unit : geyserExampleRate;
        const rateLabel = rate.toLocaleString('en-PK', { maximumFractionDigits: 2 });
        byId('hint').textContent = (hasRate
          ? 'Your ' + bill.provider + ' bill estimate for ' + bill.billing_month + ' averages Rs ' + rateLabel + ' per unit.'
          : 'Example costs assume Rs ' + rateLabel + ' per unit. Check your bill in Bill Analyzer for a household rate.') +
          ' Costs exclude taxes and fixed charges.';
        const draft = byId('draft');
        draft.replaceChildren(node('small', 'Keeping the tank hot for 30 days'),
          node('strong', wholeRange(example.standby) + ' units · Rs ' + wholeRange(example.standby, rate)));
        draft.append(node('span', 'Based on two reference tanks at 65°C with no water drawn.'));
        let details = byId('geyserRefill');
        if (!details) {
          details = node('details');
          details.id = 'geyserRefill';
          details.append(node('summary', 'What if I also use hot water?'), node('p', '', 'muted'));
          draft.after(details);
        }
        details.lastElementChild.textContent = 'If you also reheat one full ' + s.tankSize +
          ' tank per geyser each day from 20°C to 65°C, the total is about ' +
          wholeRange(example.withDailyRefill) + ' units in 30 days (Rs ' + wholeRange(example.withDailyRefill, rate) +
          '). Actual use depends on how much water you heat. These examples are excluded from solar sizing.';
        return;
      }
      byId('draft').textContent = r.daily_high > 0
        ? 'Up to ' + units(r.daily_high, r.daily_high) + ' per average month. This full-power limit is excluded from your solar estimate.'
        : s.timing === 'Unsure' ? 'You can save the geyser. Its monthly use is unknown.'
          : 'Enter power and switched-on time to see a monthly upper limit.';
      return;
    }
    if (variant === 'Water pump' && !s.minutes) {
      byId('draft').textContent = 'Unsure of the runtime? Leave it blank to save the pump without a monthly estimate.';
      return;
    }
    byId('draft').textContent =
      r.daily_high > 0 && Number.isFinite(r.daily_high)
        ? 'This entry adds about ' + units(r.daily_low, r.daily_high) + ' per average month.'
        : family === 'AC' && s.hours
          ? 'No estimate is available for this AC type and size. You can still save this appliance.'
          : '';
  }
  async function operation(action) {
    if (!ready || busy) return;
    busy = true;
    const wrapper = document.querySelector('.ap-wrap');
    wrapper.inert = true;
    try {
      await action();
    } catch (error) {
      byId('status').textContent = error.message || 'Could not save. Please try again.';
    } finally {
      busy = false;
      wrapper.inert = false;
      render();
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const { family, variant, settings: s, item } = current;
    if (family === 'Custom' && !String(s.name || '').trim()) {
      const field = form.querySelector('[name=name]');
      field.setCustomValidity('Enter an appliance name.');
      field.reportValidity();
      return;
    }
    const qty = Number(s.qty),
      r = calculate(family, variant, qty, s);
    let name = variant;
    if (family === 'Custom') name = s.name.trim();
    else if (variant === customWatts) name = r.watt + ' W ' + (wattageNames[family] || family.toLowerCase());
    else if (family === 'Room cooler') name = coolerTypes[variant] || variant;
    else if (family === 'AC' && !['Unsure', 'Other'].includes(s.size)) name = variant + ' · ' + s.size;
    else if (family === 'Electric geyser' && r.watt) name = variant + ' · ' + r.watt + ' W';
    const payload = {
      name,
      category: family === 'Custom' ? item?.category || 'other' : catalog[family].category,
      qty,
      watt: r.watt,
      hours_day: r.hours,
      days_week: r.days,
      usage_profile: {
        family,
        variant,
        settings: { ...s },
        daily_low: r.daily_low,
        daily_high: r.daily_high,
        daily_plan: r.daily_plan,
      },
    };
    operation(async () => {
      const result = item ? await store.update(item.id, payload) : await store.add(payload);
      if (result.stale) return;
      if (!result.item) {
        await load();
        return;
      }
      if (item) items = items.map((a) => (a.id === item.id ? result.item : a));
      else items.push(result.item);
      close(false);
      byId('status').textContent = payload.name + ' saved.';
    });
  };
  function remove(item) {
    if (
      !confirm('Remove ' + item.qty + ' × ' + item.name + ' (' + describe(item) + ') from your appliances?')
    )
      return;
    operation(async () => {
      if ((await store.remove(item.id)).stale) return;
      items = items.filter((a) => a.id !== item.id);
      if (current?.item?.id === item.id) close(false);
      byId('status').textContent = item.name + ' removed.';
    });
  }
  byId('clear').onclick = () => {
    if (!confirm('Remove all saved appliances?')) return;
    operation(async () => {
      if ((await store.clearAll()).stale) return;
      items = [];
      close(false);
      byId('status').textContent = 'Appliance list cleared.';
    });
  };
  byId('export').onclick = () => {
    const a = node('a'),
      daily = items.reduce((sum, item) => {
        const [lo, hi] = bounds(item);
        return sum + (item.daily_kwh ?? (lo + hi) / 2);
      }, 0);
    const data = {
      exported: new Date().toISOString(),
      source: store.isSignedIn() ? 'account' : 'guest',
      summary: { daily_kwh: daily, monthly_kwh: daily * month, total_appliances: items.length },
      appliances: items,
    };
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'solar-advisor-appliances.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  byId('cancel').onclick = () => close();
  const popular = ['Fans', 'Lights', 'Fridge', 'AC', 'Washing machine', 'Water pump', 'Room cooler', 'Electric geyser'];
  for (const family of Object.keys(catalog)) {
    const button = family === 'Custom' ? byId('custom') : btn(family === 'Heating' ? 'Room heater' : family);
    button.dataset.family = family;
    button.onclick = (e) => open(family, null, e.currentTarget);
    if (family !== 'Custom') byId(popular.includes(family) ? 'choices' : 'extra').append(button);
  }
  async function load() {
    ready = false;
    items = [];
    close(false);
    byId('retry').hidden = true;
    byId('status').textContent = 'Loading your appliances…';
    const result = await store.load();
    if (result.stale) return;
    if (result.error) {
      byId('status').textContent = result.error;
      byId('retry').hidden = false;
      return;
    }
    items = result.appliances;
    ready = true;
    render();
    byId('status').textContent = fromBattery
      ? 'Add the appliances you need during an outage, then return to Battery Backup. Daily hours are optional for backup.'
      : '';
    if (initialFamily) {
      const button = document.querySelector('button[data-family="' + initialFamily + '"]');
      open(initialFamily, null, button);
      initialFamily = null;
    }
  }
  byId('retry').onclick = load;
  window.addEventListener('storage', (e) => {
    if (['sa_token', 'sa_user'].includes(e.key)) {
      store.resetMemory();
      load();
    } else if (e.key === 'sa_appliances' && !store.isSignedIn()) load();
    else if (e.key === 'sa_bill_history_handoff_v1' && current?.family === 'Electric geyser') preview();
  });
  load();
})();
