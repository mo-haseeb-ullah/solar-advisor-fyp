'use strict';

/* Guest mode is allowed on dashboard/calculators (localStorage);
   account settings and server-side saving remain auth-protected. */

/* ── Mount sidebar component ─────────────────────────────────── */
SA.Sidebar.mount('#sa-sidebar-root');

/* ── Data — resolved via SA.ApplianceStore (server when signed in, localStorage for guest) ── */
let appliances = [];
let applianceLoadError = null;
let sizingSeq = 0;

const store = SA.ApplianceStore;
const el = id => document.getElementById(id);
const fmt = (n, decimals = 1) => n.toLocaleString('en-PK', {maximumFractionDigits: decimals});
const escHtml = s => SAApp.escHtml(s);
const dailyUse = a => a.daily_kwh ?? a.qty * a.watt * a.hours * a.days / 7000;
const monthlyUse = a => dailyUse(a) * 365 / 12;
let source, bills, selectedCity, backendSolar, backendSolarError, currentPlan;

function renderUsage() {
  const fromBills = source === 'bills';
  const records = [...(bills?.entries || [])].sort((a,b) => a.month.localeCompare(b.month));
  const groups = new Map();
  for (const item of appliances) {
    const use = monthlyUse(item);
    if (use > 0) groups.set(item.cat, (groups.get(item.cat) || 0) + use);
  }
  const total = fromBills ? records.reduce((sum, row) => sum + row.units_kwh, 0)
    : [...groups.values()].reduce((sum, v) => sum + v, 0);
  const monthly = fromBills ? total / records.length : total;
  el('k_monthly').textContent = (fromBills ? records.length : groups.size) ? fmt(monthly) + ' units' : '—';
  el('subTitle').textContent = (fromBills ? 'Based on your bills' : 'Based on saved appliance routines') + ' · ' + selectedCity;
  el('usageBasis').textContent = fromBills ? 'Average of ' + records.length + (records.length === 1 ? ' recorded month.' : ' recorded months.') : 'Estimated from saved routines.';
  el('usageHeading').textContent = fromBills ? 'Units on your bills' : 'Monthly use by appliance category';
  const rows = fromBills ? records.map(r => [
    new Date(r.month + '-15T12:00:00').toLocaleDateString('en-GB',{year:'numeric',month:'short'}), r.units_kwh
  ]) : [...groups].sort((a,b) => b[1] - a[1]);
  const largest = Math.max(0, ...rows.map(row => row[1]));
  el('chartBasis').textContent = fromBills && records.length ? 'Highest recorded use: ' +
    rows.filter(row => row[1] === largest).map(row => row[0]).join(', ') + ' · ' + fmt(largest) + ' units.' :
    groups.size ? 'Share of your estimated monthly appliance use.' : 'Add bills or appliance routines to see your electricity use.';
  el('usageRows').replaceChildren();
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'usage-row';
    const name = document.createElement('span');
    name.textContent = label;
    const track = document.createElement('meter');
    track.min = 0;
    track.max = Math.max(1, fromBills ? largest : total);
    track.value = value;
    track.setAttribute('aria-hidden', 'true');
    const amount = document.createElement('strong');
    amount.textContent = fmt(value) + ' units' + (fromBills ? '' : ' · ' + fmt(value / total * 100) + '%');
    row.append(name, track, amount);
    el('usageRows').append(row);
  }
  el('applianceTable').hidden = fromBills || !appliances.length;
  el('usageLink').textContent = fromBills ? 'Edit bills →' : 'Edit appliances →';
  el('usageLink').href = fromBills ? 'bill-analyzer.html' : 'appliances.html';
  el('solarLink').href = 'solar-calculator.html?from=' + source;
  el('impactLink').href = el('solarLink').href + '#co2ImpactCard';
  el('costLink').href = 'cost-estimate.html?source=' + source;
  for (const [key,id,hasData,entry] of [['bills','useBills',records.length,'bill-analyzer.html'],['appliances','useAppliances',appliances.length,'appliances.html']]) {
    const link = el(id);
    link.href = hasData ? '?source=' + key : entry;
    link.textContent = (hasData ? 'My ' : 'Add ') + key;
    if (source === key && hasData) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  return monthly > 0;
}

async function syncBackendSizing() {
  const seq = ++sizingSeq, scope = store.getSessionKey();
  currentPlan = backendSolar = backendSolarError = null;
  el('k_panels').textContent = '—';
  const usable = renderUsage();
  el('solarStatus').textContent = usable ? 'Sizing your plan…' : 'Add usage to size a plan.';
  renderCO2Summary(usable);
  if (!usable) return;
  try {
    const settings = store.sizingContext().previous;
    const options = {...settings, city:selectedCity, source_history_saved_at:bills?.saved_at,
      roof_options:settings?.city === selectedCity ? settings.roof_options : {}};
    const {plan, solar} = await store.sizeUsagePlanWithResult(source, options, bills, appliances);
    if (seq !== sizingSeq || scope !== store.getSessionKey()) return;
    currentPlan = plan;
    backendSolar = solar;
    el('k_panels').textContent = plan.feasible_panels + (plan.feasible_panels === 1 ? ' panel' : ' panels') + ' × ' + plan.panel_watt + ' W';
    el('solarStatus').textContent = plan.is_roof_constrained ? 'Your roof limits the plan to ' + plan.feasible_panels + ' panels.' :
      (plan.sizing_target === 'peak_month' ? 'Sized for the highest recorded month.' : 'Sized for average usage.');
  } catch (error) {
    if (seq !== sizingSeq || scope !== store.getSessionKey()) return;
    backendSolarError = error.message || 'Sizing unavailable.';
    el('solarStatus').textContent = backendSolarError;
  }
  renderCO2Summary();
}

function setDashImpactShareFeedback(message, tone = '') {
  const statusEl = document.getElementById('dashImpactShareStatus');
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.className = 'sa-impact-status' + (tone ? ` sa-impact-status--${tone}` : '');
}

function setDashImpactShareButtonEnabled(enabled) {
  const btn = document.getElementById('dashDownloadImpactBtn');
  if (!btn) return;
  btn.disabled = !enabled;
  btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
}

function renderCO2Summary(loading = false) {
  const kgEl       = document.getElementById('dash_co2_kg');
  const tonnesEl   = document.getElementById('dash_co2_tonnes');
  const dispEl     = document.getElementById('dash_co2_displaced');
  const surplusEl  = document.getElementById('dash_co2_surplus');
  const treesEl    = document.getElementById('dash_co2_trees');
  const carsEl     = document.getElementById('dash_co2_cars');
  const sourceEl   = document.getElementById('dashCo2Source');
  const assumpEl   = document.getElementById('dashCo2Assumption');
  if (!kgEl) return;

  const c = backendSolar?.co2_impact;
  const check = typeof SA !== 'undefined' && SA.ImpactImage
    ? SA.ImpactImage.validatePayload(c)
    : { valid: Boolean(c), reason: 'Impact image generator unavailable.' };

  if (!c || !check.valid) {
    kgEl.textContent      = '—';
    tonnesEl.textContent  = '—';
    dispEl.textContent    = '—';
    surplusEl.textContent = '—';
    treesEl.textContent   = '—';
    carsEl.textContent    = '—';
    setDashImpactShareButtonEnabled(false);

    let msg = 'Enter electricity use to estimate environmental impact.';
    let shareMsg = 'A solar estimate enables the impact image.';
    let tone = '';
    if (applianceLoadError && source === 'appliances') {
      msg = `Backend CO₂ calculation unavailable while saved appliances cannot be loaded: ${applianceLoadError}`;
      shareMsg = 'Unavailable: saved appliances could not be loaded.';
      tone = 'error';
    } else if (backendSolarError) {
      msg = `Backend CO₂ calculation unavailable: ${backendSolarError}`;
      shareMsg = 'Unavailable: backend CO₂ calculation could not be loaded.';
      tone = 'error';
    } else if (c && !check.valid) {
      msg = `Backend CO₂ response was incomplete or invalid: ${check.reason}`;
      shareMsg = `Unavailable: ${check.reason}`;
      tone = 'error';
    } else if (loading) {
      msg = 'Calculating verified annual CO₂e impact from backend solar sizing…';
      shareMsg = 'Waiting for verified CO₂ calculation…';
    }
    if (assumpEl) assumpEl.textContent = msg;
    setDashImpactShareFeedback(shareMsg, tone);
    return;
  }

  kgEl.textContent      = c.kg_formatted;
  tonnesEl.textContent  = `${c.tonnes_co2_per_year.toFixed(3)} tonnes CO₂e/yr`;
  dispEl.textContent    = `${c.displaced_grid_kwh.toLocaleString()} kWh/yr`;
  surplusEl.textContent = c.exported_surplus_kwh > 0
    ? `Uncredited surplus: ${c.exported_surplus_kwh.toLocaleString()} kWh/yr`
    : 'All feasible generation within load';
  treesEl.textContent   = `${c.trees_equivalent.toLocaleString()} trees`;
  carsEl.textContent    = `${c.cars_off_road.toFixed(2)} cars`;
  if (sourceEl) sourceEl.textContent = `${c.source_citation} · Scope: ${c.emission_scope.replace('_', ' ')}`;
  if (assumpEl) assumpEl.textContent = `${c.displaced_energy_assumption} ${c.equivalency_disclaimer}`;

  setDashImpactShareButtonEnabled(true);
  setDashImpactShareFeedback('Generates a local PNG card in your browser (no account or personal data included).');
}

async function downloadDashboardImpactImage() {
  const c = backendSolar?.co2_impact;
  if (typeof SA === 'undefined' || !SA.ImpactImage) {
    const errMsg = 'Impact image generator is unavailable in this browser.';
    setDashImpactShareFeedback(errMsg, 'error');
    if (window.SAApp) SAApp.showToast(errMsg, 'error');
    return;
  }

  const check = SA.ImpactImage.validatePayload(c);
  if (!check.valid) {
    setDashImpactShareButtonEnabled(false);
    setDashImpactShareFeedback(check.reason, 'error');
    if (window.SAApp) SAApp.showToast(check.reason, 'error');
    return;
  }

  setDashImpactShareButtonEnabled(false);
  setDashImpactShareFeedback('Generating local PNG impact image…');

  const res = await SA.ImpactImage.download(c, {
    city: backendSolar.city,
    installedDcKwp: currentPlan.installed_dc_kwp,
    panelCount: currentPlan.feasible_panels,
    panelWatt: backendSolar.panel_watt,
    isDemoFallback: Boolean(backendSolar.is_demo_fallback),
  });

  const stillValid = SA.ImpactImage.validatePayload(backendSolar?.co2_impact).valid;
  setDashImpactShareButtonEnabled(stillValid);

  if (res.ok) {
    const okMsg = `Downloaded ${res.filename} (${res.width}×${res.height} PNG).`;
    setDashImpactShareFeedback(okMsg, 'ok');
    if (window.SAApp) SAApp.showToast('Impact image downloaded.', 'success');
  } else {
    setDashImpactShareFeedback(res.error, 'error');
    if (window.SAApp) SAApp.showToast(res.error, 'error');
  }
}
window.downloadDashboardImpactImage = downloadDashboardImpactImage;

function renderBreakdown() {
  const el  = document.getElementById('breakdownTable');
  const cnt = document.getElementById('breakdownCount');
  if (!appliances.length) {
    cnt.textContent = '';
    el.innerHTML = `<div class="empty-dash">
      <p class="text-gray-400 font-medium">No data to display</p>
      <p class="text-gray-500 text-sm mt-1">Add appliances to calculate kWh</p>
      <a href="appliances.html" class="sa-btn-primary sa-btn-sm inline-flex items-center gap-2 mt-4">
        <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
        Add Appliances</a></div>`;
    return;
  }

  const CAT_COLORS = { cooling:'#3b82f6', heating:'#ef4444', kitchen:'#22c55e', entertainment:'#f97316', lighting:'#fbbf24', washing:'#8b5cf6', pumping:'#06b6d4', other:'#64748b' };
  const sorted = [...appliances].sort((a, b) => {
    const ka = monthlyUse(a);
    const kb = monthlyUse(b);
    return kb - ka;
  });
  const totalM = sorted.reduce((s, a) => s + monthlyUse(a), 0);
  cnt.textContent = `${appliances.length} appliances · ${fmt(totalM, 1)} kWh/month total`;

  el.innerHTML = `<div class="overflow-x-auto">
    <table class="w-full min-w-[640px]">
      <thead><tr class="text-xs text-gray-500 uppercase tracking-wider border-b border-white/5">
        <th class="text-left pb-3 font-medium">Appliance</th>
        <th class="text-center pb-3 font-medium">Qty</th>
        <th class="text-right pb-3 font-medium">Wattage</th>
        <th class="text-right pb-3 font-medium">Total W</th>
        <th class="text-right pb-3 font-medium">Hrs/Day</th>
        <th class="text-right pb-3 font-medium">Daily kWh</th>
        <th class="text-right pb-3 font-medium">Monthly kWh</th>
        <th class="text-right pb-3 font-medium">% Share</th>
      </tr></thead>
      <tbody>
        ${sorted.map(a => {
          const totalW  = a.qty * a.watt;
          const daily   = dailyUse(a);
          const monthly = monthlyUse(a);
          const pct     = totalM > 0 ? monthly / totalM * 100 : 0;
          const col     = CAT_COLORS[a.cat] || '#64748b';
          return `<tr class="border-b border-white/4 hover:bg-white/2 transition-colors">
            <td class="py-3 pr-4">
              <div class="flex items-center gap-2.5">
                <div class="w-1.5 h-8 rounded-full flex-shrink-0" style="background:${col}60"></div>
                <div><p class="text-sm font-medium text-white">${escHtml(a.name)}</p><p class="text-xs text-gray-500 capitalize">${escHtml(a.cat)}</p></div>
              </div>
            </td>
            <td class="py-3 text-center text-sm text-gray-300">${a.qty}</td>
            <td class="py-3 text-right text-sm text-gray-300">${a.watt.toLocaleString()} W</td>
            <td class="py-3 text-right text-sm text-white font-medium">${totalW.toLocaleString()} W</td>
            <td class="py-3 text-right text-sm text-gray-300">${a.hours}h</td>
            <td class="py-3 text-right"><span class="text-sm font-semibold text-solar-400">${fmt(daily, 3)}</span></td>
            <td class="py-3 text-right"><span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold" style="background:rgba(245,158,11,.1);color:#fbbf24;border:1px solid rgba(245,158,11,.2)">${fmt(monthly, 1)}</span></td>
            <td class="py-3 text-right">
              <div class="flex items-center justify-end gap-2">
                <div class="w-12 h-1 rounded-full overflow-hidden" style="background:rgba(255,255,255,.08)"><div style="width:${pct.toFixed(0)}%;height:100%;background:${col}"></div></div>
                <span class="text-xs text-gray-400">${pct.toFixed(0)}%</span>
              </div>
            </td>
          </tr>`;
        }).join('')}
        <tr class="border-t border-white/10 bg-white/2">
          <td class="py-3 text-sm font-bold text-white" colspan="3">Total</td>
          <td class="py-3 text-right text-sm font-bold text-white">${sorted.reduce((s, a) => s + a.qty * a.watt, 0).toLocaleString()} W</td>
          <td></td>
          <td class="py-3 text-right text-sm font-bold text-solar-400">${fmt(sorted.reduce((s, a) => s + dailyUse(a), 0), 2)}</td>
          <td class="py-3 text-right text-sm font-bold text-flame-400">${fmt(totalM, 1)}</td>
          <td class="py-3 text-right text-xs text-gray-400">100%</td>
        </tr>
      </tbody>
    </table></div>`;
}

async function reloadDashboardAppliances() {
  const seq = ++sizingSeq;
  applianceLoadError = null;
  const res = await SA.ApplianceStore.load();
  if (res.stale || seq !== sizingSeq) return;
  if (res.error) {
    applianceLoadError = res.error;
    appliances = [];
    backendSolar = null;
    backendSolarError = null;
  } else {
    applianceLoadError = null;
    appliances = res.appliances;
  }
  el('applianceErrorBanner').classList.toggle('hidden', !applianceLoadError);
  const context = store.sizingContext();
  bills = context.bills;
  selectedCity = context.city;
  el('dashCitySelect').value = selectedCity;
  const options = [];
  if (bills?.entries.length) options.push('bills');
  if (appliances.length) options.push('appliances');
  source = [new URLSearchParams(location.search).get('source'), context.previous?.usage_source, ...options]
    .find(key => options.includes(key)) || 'appliances';
  renderBreakdown();
  await syncBackendSizing();
}
window.reloadDashboardAppliances = reloadDashboardAppliances;

window.addEventListener('pageshow', event => { if (event.persisted) reloadDashboardAppliances(); });
window.addEventListener('storage', e => {
  if (e.key === 'sa_token' || e.key === 'sa_user' || e.key === null) {
    location.reload();
    return;
  }
  if (['sa_appliances', 'sa_bill_history_handoff_v1', 'sa_solar_context_v1'].includes(e.key)) {
    SA.ApplianceStore.resetMemory();
    reloadDashboardAppliances();
  }
});

/* ── Init — exchange OAuth handoff code (if any), then render ── */
async function init() {
  if (typeof SA !== 'undefined' && SA.API && SA.API.handleOAuthCallback) {
    const oauthRes = await SA.API.handleOAuthCallback();
    if (oauthRes && oauthRes.status === 'error') {
      window.location.href = 'login.html?error=oauth_exchange_failed';
      return;
    }
    if (oauthRes && oauthRes.status === 'ok') {
      SA.Sidebar.mount('#sa-sidebar-root');
    }
  }
  for (const id of ['solarLink','impactLink','costLink']) el(id).onclick = () => {
    if (currentPlan) store.saveSolarHandoff(currentPlan);
  };
  const citySel = document.getElementById('dashCitySelect');
  if (citySel) {
    citySel.addEventListener('change', () => {
      selectedCity = citySel.value;
      SA.UserModel.setCity(selectedCity);
      syncBackendSizing();
    });
  }
  const dlBtn = document.getElementById('dashDownloadImpactBtn');
  if (dlBtn) {
    dlBtn.addEventListener('click', downloadDashboardImpactImage);
  }
  reloadDashboardAppliances();
}

init();
