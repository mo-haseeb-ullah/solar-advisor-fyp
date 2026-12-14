'use strict';
(() => {
  SA.Sidebar.mount('#sa-sidebar-root');
  const store = SA.ApplianceStore;
  const $ = id => document.getElementById(id);
  for (const slot of document.querySelectorAll('.scene-slot'))
    slot.append($('solarScene').content.cloneNode(true));
  for (const [link, icon] of [['#backup','battery'], ['#compare','compare'], ['#start a:first-child','receipt'], ['#start a:last-child','list']]) {
    const badge = document.createElement('span');
    badge.className = 'route-icon';
    badge.setAttribute('aria-hidden', 'true');
    badge.innerHTML = SA.Sidebar._icon(icon);
    document.querySelector(link).prepend(badge);
  }
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let showShare = false;
  const units = n => n.toLocaleString('en-PK', { maximumFractionDigits: 1 });
  let bills, appliances = [], source, plan, revision = 0;
  const hasBills = () => Boolean(bills?.entries.length);
  const monthlyUse = item => (item.daily_kwh ?? (item.qty * item.watt * item.hours * item.days / 7000)) * 365 / 12;

  const goalNotes = {
    'on-grid': 'Usually the lowest upfront cost. No battery needed. A standard on-grid system stops during an outage.',
    hybrid: 'Usually costs more upfront. Add a battery to keep selected appliances running during outages.',
    'off-grid': 'Usually the highest upfront cost for the same home. It runs independently and needs storage for nights and low-sun days. Standalone sizing needs a site assessment.'
  };
  let pinnedHelp = null;
  function showGoalHelp(active) {
    for (const info of document.querySelectorAll('.goal-info')) {
      $(info.getAttribute('aria-controls')).hidden = info !== active;
      info.setAttribute('aria-expanded', String(info === active));
    }
  }
  for (const info of document.querySelectorAll('.goal-info')) {
    info.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') showGoalHelp(info);
    });
    info.parentElement.addEventListener('pointerleave', () => showGoalHelp(pinnedHelp));
    info.addEventListener('focus', () => showGoalHelp(info));
    info.addEventListener('blur', () => { pinnedHelp = null; showGoalHelp(null); });
    info.addEventListener('click', () => {
      pinnedHelp = pinnedHelp === info ? null : info;
      showGoalHelp(pinnedHelp);
    });
  }
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.goal-info, .goal-tip')) { pinnedHelp = null; showGoalHelp(null); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { pinnedHelp = null; showGoalHelp(null); }
  });
  function renderGoal() {
    const goal = store.getPlanningGoal();
    const offGrid = goal === 'off-grid';
    for (const button of document.querySelectorAll('[data-goal]'))
      button.setAttribute('aria-pressed', String(button.dataset.goal === goal));
    $('goalNote').textContent = goalNotes[goal] || '';
    $('goalBackup').hidden = goal !== 'hybrid' && !offGrid;
    $('goalBackup').href = $('backup').href;
    document.querySelector('.panel.plan').hidden = offGrid;
    $('further').hidden = offGrid;
  }
  for (const button of document.querySelectorAll('[data-goal]')) {
    button.addEventListener('click', () => {
      store.setPlanningGoal(button.dataset.goal);
      renderGoal();
    });
  }
  renderGoal();

  function showActions(visible) {
    for (const id of ['actions', 'compare', 'payback', 'impact', 'metrics']) $(id).hidden = !visible;
  }

  function bar(label, value, max, total) {
    const row = document.createElement('div');
    row.className = 'bar-row';
    const name = document.createElement('span');
    name.textContent = label;
    const track = document.createElement('div');
    track.className = 'track';
    const fill = document.createElement('i');
    const share = total > 0 ? 100 * value / total : 0;
    fill.style.width = (showShare ? share : max > 0 ? 100 * value / max : 0) + '%';
    track.append(fill);
    const amount = document.createElement('span');
    amount.textContent = showShare ? units(share) + '%' : units(value) + ' units';
    row.append(name, track, amount);
    $('bars').append(row);
  }

  function showUsage() {
    const fromBills = source === 'bills';
    const edit = fromBills ? 'bill-analyzer.html' : 'appliances.html';
    $('editUsage').href = $('chartLink').href = edit;
    $('editUsage').textContent = fromBills ? 'Edit bills' : 'Edit appliances';
    $('chartLink').textContent = fromBills ? 'View my bills' : 'View all appliances';
    $('bars').replaceChildren();
    $('peakBill').hidden = true;
    $('categoryDetails').hidden = true;
    $('categoryRows').replaceChildren();
    let entries, total;
    if (fromBills) {
      const months = [...bills.entries].sort((a, b) => a.month.localeCompare(b.month));
      const average = months.reduce((sum, m) => sum + m.units_kwh, 0) / months.length;
      total = average * months.length;
      $('usage').textContent = units(average) + ' units/month on average from ' + months.length +
        (months.length === 1 ? ' recorded bill.' : ' recorded bills.') +
        (bills.sizing_target === 'peak_month' ? ' Sized for your highest recorded month.' : ' Sized for average usage.');
      $('chartTitle').textContent = 'Units on your recorded bills';
      entries = months.map(m => [
        new Date(m.month + '-15T12:00:00').toLocaleDateString('en-GB', {month: 'short', year: 'numeric'}), m.units_kwh,
      ]);
      $('chart').hidden = false;
      if (entries.length > 1) {
        const peak = Math.max(...entries.map(([, value]) => value));
        const highest = entries.filter(([, value]) => value === peak);
        $('peakBill').textContent = highest.length === entries.length
          ? 'Each recorded month used ' + units(peak) + ' units.'
          : 'Highest recorded use · ' + units(peak) + ' units in ' + highest.map(([month]) => month).join(', ');
        $('peakBill').hidden = false;
      }
    } else {
      let low = 0, high = 0, estimate = 0;
      const groups = new Map();
      const categories = new Map();
      for (const item of appliances) {
        const amount = monthlyUse(item);
        if (!(amount > 0)) continue;
        const p = item.usage_profile;
        low += p ? p.daily_low * 365 / 12 : amount;
        high += p ? p.daily_high * 365 / 12 : amount;
        estimate += amount;
        categories.set(item.cat, (categories.get(item.cat) || 0) + amount);
        groups.set(item.name, (groups.get(item.name) || 0) + amount);
      }
      const range = units(low) === units(high) ? units(low) : units(low) + '–' + units(high);
      $('usage').textContent = estimate > 0 ? range + ' estimated units/month from your appliances. Solar sizing uses ' +
        units(estimate) + ' units/month.' : 'Add a usage routine to estimate monthly units.';
      if (estimate > 0 && appliances.some(item => !(monthlyUse(item) > 0)))
        $('usage').textContent += ' Entries without a planning estimate are excluded.';
      entries = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 3);
      total = estimate;
      for (const [category, amount] of [...categories].sort((a, b) => b[1] - a[1])) {
        const name = document.createElement('dt');
        name.textContent = category;
        const use = document.createElement('dd');
        use.textContent = units(amount) + ' units · ' + units(100 * amount / total) + '%';
        $('categoryRows').append(name, use);
      }
      $('categoryDetails').hidden = categories.size === 0;
      $('chartTitle').textContent = 'Highest estimated monthly use';
      $('chart').hidden = !entries.length;
    }
    const max = Math.max(0, ...entries.map(entry => entry[1]));
    $('relative').setAttribute('aria-label', fromBills ? 'Share of all recorded units' : 'Share of total appliance use');
    $('shareBasis').textContent = fromBills ? 'Share of all units on the recorded bills.' : 'Share of total estimated appliance use.';
    $('shareBasis').hidden = !showShare;
    for (const [label, value] of entries) bar(label, value, max, total);
  }

  async function select(value, remember = false) {
    const seq = ++revision, scope = store.getSessionKey();
    source = value;
    $('categoryDetails').open = false;
    if (remember || new URLSearchParams(location.search).has('source')) {
      const url = new URL(location.href);
      url.searchParams.set('source', source);
      history.replaceState(history.state, '', url);
    }
    plan = null;
    showActions(false);
    $('retryPlan').hidden = true;
    for (const key of ['bills', 'appliances']) $(key).setAttribute('aria-pressed', String(key === source));
    $('sizingReason').hidden = true;
    showUsage();
    const context = store.sizingContext();
    $('planTitle').textContent = 'Your solar plan for ' + context.city;
    $('output').textContent = '';
    $('roofNote').hidden = true;
    const usable = source === 'bills' ? bills.entries.some(m => m.units_kwh > 0) : appliances.some(a => monthlyUse(a) > 0);
    if (!usable) {
      $('panels').textContent = 'More usage details needed';
      return;
    }
    $('panels').textContent = 'Sizing your system…';
    try {
      const result = await store.sizeUsagePlan(source, context.previous, bills, appliances);
      if (seq !== revision || scope !== store.getSessionKey()) return;
      plan = result;
      if (remember) store.saveSolarHandoff(plan);
      const calculator = 'solar-calculator.html?from=' + source;
      const cost = 'cost-estimate.html?source=' + source;
      $('planTitle').textContent = 'Your solar plan for ' + plan.city;
      $('panels').textContent = plan.feasible_panels ? plan.feasible_panels +
        (plan.feasible_panels === 1 ? ' panel' : ' panels') + ' × ' + plan.panel_watt + ' W' : 'No panels fit this roof estimate';
      $('roofNote').hidden = !plan.is_roof_constrained;
      $('roofNote').textContent = 'Your roof fits ' + plan.feasible_panels + ' of the ' + plan.required_panels + ' panels needed.';
      $('capacity').textContent = plan.installed_dc_kwp.toLocaleString('en-PK', {maximumFractionDigits: 2}) + ' kW';
      $('output').textContent = units(Math.round(plan.annual_generation_kwh)) + ' units/year';
      if (!motion.matches) $('panels').animate([{opacity: .4, transform:'translateY(5px)'},{opacity:1,transform:'none'}], 280);
      let reason = 'Your selected usage target calls for ' + plan.required_panels + ' panels at ' + plan.panel_watt + ' W.';
      if (source === 'appliances') {
        const upperMonthly = appliances.reduce((sum, item) => sum + (monthlyUse(item) > 0
          ? (item.usage_profile?.daily_high != null ? item.usage_profile.daily_high * 365 / 12 : monthlyUse(item)) : 0), 0);
        if (upperMonthly > 0) reason += ' At the upper estimate of ' + units(upperMonthly) +
          ' units/month, this array would generate about ' + Math.round(plan.annual_generation_kwh / (12 * upperMonthly) * 100) +
          '% of that yearly electricity use.';
      }
      $('sizingExplanation').textContent = reason;
      $('sizingReason').hidden = false;
      const priceNext = plan.max_panels_fit != null && plan.feasible_panels > 0;
      $('next').textContent = priceNext ? 'Estimate cost for ' + plan.feasible_panels + (plan.feasible_panels === 1 ? ' panel' : ' panels') : 'Check my roof';
      $('next').href = priceNext ? cost : calculator + '#roofFeasibilityCard';
      $('payback').href = cost;
      $('details').href = calculator;
      $('compare').href = 'system-comparison.html?source=' + source;
      $('impact').href = calculator + '#co2ImpactCard';
      showActions(true);
    } catch (error) {
      if (seq !== revision || scope !== store.getSessionKey()) return;
      $('panels').textContent = 'Solar sizing is unavailable';
      $('roofNote').hidden = false;
      $('roofNote').textContent = error.message || 'Please try again.';
      $('retryPlan').hidden = false;
    }
  }

  async function load() {
    const seq = ++revision;
    plan = null;
    $('household').hidden = $('start').hidden = $('further').hidden = $('reload').hidden = true;
    $('chart').hidden = true;
    $('loadStatus').hidden = false;
    $('loadStatus').textContent = 'Loading your household…';
    const result = await store.load();
    if (seq !== revision || result.stale) return;
    appliances = result.appliances || [];
    const context = store.sizingContext();
    bills = context.bills;
    $('bills').textContent = hasBills() ? 'My bills' : 'Add bills';
    $('appliances').textContent = appliances.length ? 'My appliances' : 'Add appliances';
    $('loadStatus').hidden = $('reload').hidden = !result.error;
    if (result.error) $('loadStatus').textContent = 'Your saved appliances could not be loaded.';
    const hasData = hasBills() || appliances.length > 0;
    $('household').hidden = !hasData;
    $('start').hidden = hasData || Boolean(result.error);
    $('further').hidden = false;
    $('backupHint').textContent = appliances.length ? 'Choose which saved appliances should stay on during an outage.' :
      'Choose the appliances you want to keep running during an outage.';
    $('backup').href = appliances.length ? 'battery-backup.html' : 'appliances.html?from=battery';
    if (hasData) document.querySelector('#household .sourcebar').after($('goalPanel'));
    else $('start').before($('goalPanel'));
    renderGoal();
    showActions(false);
    if (!hasData) return;
    const available = ['bills', 'appliances'].filter(key => key === 'bills' ? hasBills() : appliances.length);
    const requested = new URLSearchParams(location.search).get('source');
    const preferred = available.includes(requested) ? requested : context.previous?.usage_source;
    const usable = available.filter(key => key === 'bills'
      ? bills.entries.some(entry => entry.units_kwh > 0) : appliances.some(item => monthlyUse(item) > 0));
    await select(available.includes(preferred) ? preferred : usable[0] || available[0]);
  }

  for (const key of ['bills', 'appliances']) {
    $(key).onclick = () => {
      if (key === 'bills' && !hasBills()) location.href = 'bill-analyzer.html';
      else if (key === 'appliances' && !appliances.length) location.href = 'appliances.html';
      else select(key, true);
    };
  }
  $('retryPlan').onclick = () => select(source, true);
  $('reload').onclick = load;
  for (const id of ['next', 'details', 'impact', 'compare', 'payback'])
    $(id).onclick = () => { if (plan) store.saveSolarHandoff(plan); };
  window.addEventListener('pageshow', e => { if (e.persisted) load(); });
  window.addEventListener('storage', e => {
    if (e.key === 'sa_planning_goal:' + store.getOwnerScope()) renderGoal();
    if (e.key === 'sa_token' || e.key === 'sa_user' || e.key === null) { location.reload(); return; }
    if (['sa_appliances', 'sa_bill_history_handoff_v1', 'sa_solar_context_v1'].includes(e.key)) load();
  });
  for (const id of ['byUnits','relative']) $(id).onclick = () => {
    showShare = id === 'relative';
    $('byUnits').setAttribute('aria-pressed', String(!showShare));
    $('relative').setAttribute('aria-pressed', String(showShare));
    showUsage();
  };
  async function init() {
    const auth = await SA.API.handleOAuthCallback();
    if (auth.status === 'error') { location.replace('login.html?error=oauth_exchange_failed'); return; }
    if (auth.status === 'ok') SA.Sidebar.mount('#sa-sidebar-root');
    await load();
  }
  init();
})();
