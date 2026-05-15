/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — APPLIANCES PAGE CONTROLLER
   Manages the appliance list: quick-add cards, custom form,
   table rendering, summary panel, edit modal, and export.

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

/* ── Mount sidebar component ─────────────────────────────────── */
SA.Sidebar.mount('#sa-sidebar-root');

/* ── Constants — pulled from central store ───────────────────── */
const { RATE: WAPDA_RATE, COST_PER_KW } = SA.CONSTANTS;
const PSH = 5.8; /* Karachi default peak sun hours */

/* ── Quick-add appliance presets (21st.dev card pattern) ─────── */
const presets = [
  {name:'Split AC (1.5T)',cat:'cooling', watt:1800,hours:8, color:'#3b82f6', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z"/>`},
  {name:'Refrigerator',    cat:'kitchen', watt:150, hours:24, color:'#22c55e', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4"/>`},
  {name:'Ceiling Fan',     cat:'cooling', watt:75,  hours:12, color:'#f59e0b', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1M3 12h1m16 0h1m-4.22-7.07l-.71.71M6.93 17.36l-.71.71m11.31 0l-.71-.71M6.22 6.93l-.71-.71"/><circle cx="12" cy="12" r="3"/>`},
  {name:'LED Bulbs (10)',  cat:'lighting',watt:100, hours:6,  color:'#fbbf24', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z"/>`},
  {name:'Washing Machine', cat:'washing', watt:500, hours:1,  color:'#8b5cf6', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>`},
  {name:'Water Pump',      cat:'pumping', watt:750, hours:2,  color:'#06b6d4', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z"/>`},
  {name:'Microwave',       cat:'kitchen', watt:1000,hours:0.5,color:'#ef4444', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/>`},
  {name:'LED TV 50"',      cat:'entertainment',watt:120,hours:6,color:'#f97316', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>`},
  {name:'Iron',            cat:'other',   watt:1000,hours:0.5,color:'#64748b', icon:`<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"/>`},
];

/* ── Appliance state ─────────────────────────────────────────── */
let appliances = SA.ApplianceModel.load();

function save() {
  SA.ApplianceModel.save(appliances);
}

/* ── HTML escaping helper ─────────────────────────────────────── */
function escHtml(s) { return SAApp.escHtml(s); }

/* ── Quick-add cards ─────────────────────────────────────────── */
/* Renders the preset appliance grid at the top of the page */
function renderQuickCards() {
  const container = document.getElementById('quickCards');
  container.innerHTML = presets.map((p, i) => `
    <div class="appliance-card" onclick="quickAdd(${i})" tabindex="0" role="button" aria-label="Add ${p.name}">
      <div class="flex items-start justify-between">
        <div class="card-icon" style="background:${p.color}18;border:1px solid ${p.color}30">
          <svg class="w-5 h-5" style="color:${p.color}" fill="none" viewBox="0 0 24 24" stroke="currentColor">${p.icon}</svg>
        </div>
        <span class="text-xs font-mono font-semibold text-gray-400">${p.watt}W</span>
      </div>
      <div>
        <p class="text-sm font-semibold text-white leading-tight" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${p.name}</p>
        <p class="text-xs text-gray-400 mt-0.5">${p.hours}h/day typical</p>
      </div>
      <div class="card-footer">
        <span class="text-xs text-gray-500">${p.cat}</span>
        <span class="add-chip">
          <svg class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4"/></svg>
          Add
        </span>
      </div>
    </div>
  `).join('');
}

/* ── Quick add — one-click preset insertion ───────────────────── */
function quickAdd(idx) {
  const p = presets[idx];
  const app = { id: SA.ApplianceModel.nextId(), name: p.name, cat: p.cat, qty: 1, watt: p.watt, hours: p.hours, days: 7 };
  appliances.push(app);
  save();
  renderTable();
  updateSummary();
  SAApp.showToast(`${p.name} added!`, 'success');
}

/* ── Form validation helpers ─────────────────────────────────── */
/* Sets error/valid CSS classes and toggles the error message element */
function setField(id, valid, errId) {
  const f = document.getElementById(id);
  const e = document.getElementById(errId);
  f.classList.toggle('error', !valid);
  f.classList.toggle('valid', valid);
  if (e) e.style.display = valid ? 'none' : 'block';
  return valid;
}

function validateName(blur = false) {
  const v = document.getElementById('appName').value.trim();
  const ok = v.length >= 2 && v.length <= 60;
  if (blur || v.length > 0) {
    setField('appName', ok, 'nameErr');
    document.getElementById('nameCheck').classList.toggle('hidden', !ok);
  }
  return ok;
}

function validateQty(blur = false) {
  const v = parseInt(document.getElementById('appQty').value);
  const ok = !isNaN(v) && v >= 1 && v <= 100;
  if (blur || document.getElementById('appQty').value) setField('appQty', ok, 'qtyErr');
  return ok;
}

function validateWatt(blur = false) {
  const v = parseFloat(document.getElementById('appWatt').value);
  const ok = !isNaN(v) && v >= 1 && v <= 20000;
  if (blur || document.getElementById('appWatt').value) {
    setField('appWatt', ok, 'wattErr');
    if (ok) {
      /* Show a friendly hint when wattage is near a known appliance */
      const tips = { 100: 'Typical LED bulb', 75: 'Ceiling fan', 150: 'Refrigerator', 1800: '1.5T Split AC', 1000: 'Microwave' };
      const closest = Object.keys(tips).sort((a, b) => Math.abs(a - v) - Math.abs(b - v))[0];
      if (Math.abs(closest - v) < 200) document.getElementById('wattHint').textContent = `Similar to: ${tips[closest]}`;
    }
  }
  return ok;
}

function validateHours(blur = false) {
  const v = parseFloat(document.getElementById('appHours').value);
  const ok = !isNaN(v) && v >= 0.1 && v <= 24;
  if (blur || document.getElementById('appHours').value) setField('appHours', ok, 'hoursErr');
  return ok;
}

/* Stepper buttons for the Quantity field */
function changeQty(delta) {
  const inp = document.getElementById('appQty');
  const v = parseInt(inp.value) || 1;
  inp.value = Math.max(1, Math.min(100, v + delta));
  validateQty(true);
}

/* ── Live calculation preview ────────────────────────────────── */
/* Shows real-time kWh estimate while the user fills in the form */
function updateLiveCalc() {
  const watt  = parseFloat(document.getElementById('appWatt').value);
  const hours = parseFloat(document.getElementById('appHours').value);
  const qty   = parseInt(document.getElementById('appQty').value) || 1;
  const prev  = document.getElementById('livePreview');

  if (!isNaN(watt) && !isNaN(hours) && watt > 0 && hours > 0) {
    prev.classList.remove('hidden');
    const totalW  = watt * qty;
    const daily   = (totalW * hours) / 1000;
    const monthly = daily * 30;
    document.getElementById('prevTotalW').textContent    = totalW.toLocaleString() + ' W';
    document.getElementById('prevDailyKwh').textContent  = daily.toFixed(2) + ' kWh';
    document.getElementById('prevMonthlyKwh').textContent = monthly.toFixed(1) + ' kWh';
  } else {
    prev.classList.add('hidden');
  }
}

/* ── Form submit ─────────────────────────────────────────────── */
document.getElementById('applianceForm').addEventListener('submit', e => {
  e.preventDefault();
  const vN = validateName(true), vQ = validateQty(true), vW = validateWatt(true), vH = validateHours(true);
  if (!vN || !vQ || !vW || !vH) {
    /* Focus the first invalid field and shake it */
    const firstErr = document.querySelector('.field.error');
    if (firstErr) {
      firstErr.classList.add('shake');
      setTimeout(() => firstErr.classList.remove('shake'), 400);
      firstErr.focus();
    }
    SAApp.showToast('Please fix the highlighted errors', 'error');
    return;
  }
  const app = {
    id:    SA.ApplianceModel.nextId(),
    name:  document.getElementById('appName').value.trim(),
    cat:   document.getElementById('appCategory').value || 'other',
    qty:   parseInt(document.getElementById('appQty').value),
    watt:  parseFloat(document.getElementById('appWatt').value),
    hours: parseFloat(document.getElementById('appHours').value),
    days:  parseInt(document.getElementById('appDays').value),
  };
  appliances.push(app);
  save();
  renderTable();
  updateSummary();
  SAApp.showToast(`${app.name} added successfully!`, 'success');
  resetForm();
});

/* ── Reset form to initial state ────────────────────────────── */
function resetForm() {
  document.getElementById('appName').value    = '';
  document.getElementById('appQty').value     = '1';
  document.getElementById('appWatt').value    = '';
  document.getElementById('appHours').value   = '';
  document.getElementById('appCategory').value = '';
  document.getElementById('appDays').value    = '7';

  ['appName', 'appQty', 'appWatt', 'appHours'].forEach(id => {
    const f = document.getElementById(id);
    f.classList.remove('error', 'valid');
  });
  ['nameErr', 'qtyErr', 'wattErr', 'hoursErr'].forEach(id => {
    document.getElementById(id).style.display = 'none';
  });
  document.getElementById('nameCheck').classList.add('hidden');
  document.getElementById('livePreview').classList.add('hidden');
  document.getElementById('wattHint').textContent = 'Check the label on your appliance or user manual';
}

/* ── Render appliance table ──────────────────────────────────── */
/* Rebuilds the full <tbody> from the appliances array */
function renderTable() {
  const tbody      = document.getElementById('applianceTable');
  const empty      = document.getElementById('emptyState');
  const tableWrap  = document.getElementById('tableWrap');
  const totals     = document.getElementById('tableTotals');
  const clearBtn   = document.getElementById('clearBtn');
  const countBadge = document.getElementById('countBadge');

  countBadge.textContent = appliances.length + ' item' + (appliances.length !== 1 ? 's' : '');

  if (appliances.length === 0) {
    empty.classList.remove('hidden');
    tableWrap.classList.add('hidden');
    totals.classList.add('hidden');
    clearBtn.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  tableWrap.classList.remove('hidden');
  totals.classList.remove('hidden');
  clearBtn.classList.remove('hidden');

  const catColors = { cooling:'#3b82f6', heating:'#ef4444', kitchen:'#22c55e', entertainment:'#f97316', lighting:'#fbbf24', washing:'#8b5cf6', pumping:'#06b6d4', other:'#64748b' };

  tbody.innerHTML = appliances.map(a => {
    const totalW  = a.qty * a.watt;
    const daily   = (totalW * a.hours) / 1000;
    const monthly = daily * (a.days / 7) * 30;
    const col     = catColors[a.cat] || '#64748b';
    return `
    <tr class="appliance-row row-enter">
      <td class="py-3 pl-2">
        <div class="flex items-center gap-2.5">
          <div class="w-2 h-8 rounded-full flex-shrink-0" style="background:${col}50;border:1px solid ${col}40"></div>
          <div>
            <p class="text-sm font-medium text-white">${escHtml(a.name)}</p>
            <p class="text-xs text-gray-500 capitalize">${a.cat}</p>
          </div>
        </div>
      </td>
      <td class="py-3 text-center text-sm text-gray-300">${a.qty}</td>
      <td class="py-3 text-right text-sm text-gray-300">${a.watt.toLocaleString()} W</td>
      <td class="py-3 text-right text-sm font-medium text-white">${totalW.toLocaleString()} W</td>
      <td class="py-3 text-right text-sm text-gray-300">${a.hours}h/${a.days}d</td>
      <td class="py-3 text-right"><span class="badge badge-solar">${daily.toFixed(2)}</span></td>
      <td class="py-3 text-right"><span class="badge badge-green">${monthly.toFixed(1)}</span></td>
      <td class="py-3 text-right pr-2">
        <div class="flex items-center justify-end gap-1.5">
          <button onclick="editItem(${a.id})" class="btn-ghost w-7 h-7 flex items-center justify-center text-xs" title="Edit">
            <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
          </button>
          <button onclick="deleteItem(${a.id})" class="btn-danger w-7 h-7 flex items-center justify-center text-xs" title="Delete">
            <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
          </button>
        </div>
      </td>
    </tr>`;
  }).join('');

  /* Footer totals row */
  const totW = appliances.reduce((s, a) => s + a.qty * a.watt, 0);
  const totD = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
  const totM = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0);
  document.getElementById('totTotalW').textContent    = totW.toLocaleString() + ' W';
  document.getElementById('totDailyKwh').textContent  = totD.toFixed(2) + ' kWh';
  document.getElementById('totMonthlyKwh').textContent = totM.toFixed(1) + ' kWh';
}

/* ── Summary / KPI panel ─────────────────────────────────────── */
/* Updates the right-side panel: consumption KPIs, solar estimate,
   category breakdown bars */
function updateSummary() {
  const daily   = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
  const monthly = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0);
  const annual  = monthly * 12;

  document.getElementById('s_daily').textContent   = daily.toFixed(2) + ' kWh';
  document.getElementById('s_monthly').textContent = monthly.toFixed(1) + ' kWh';
  document.getElementById('s_annual').textContent  = annual.toFixed(0) + ' kWh';
  /* Progress bar maxes out at 40 kWh/day (large home threshold) */
  document.getElementById('s_dailyBar').style.width = Math.min((daily / 40) * 100, 100) + '%';

  if (daily > 0) {
    const sysKw   = Math.ceil((daily / PSH) * 1.25 * 2) / 2; /* round to nearest 0.5 kW */
    const panels  = Math.ceil((sysKw * 1000) / 500);
    const cost    = sysKw * COST_PER_KW;
    const wapda   = monthly * WAPDA_RATE;
    const saving  = wapda * 0.85;
    const payback = cost / (saving * 12);
    document.getElementById('s_sysSize').textContent = sysKw.toFixed(1) + ' kW';
    document.getElementById('s_panels').textContent  = panels + ' panels';
    document.getElementById('s_cost').textContent    = 'Rs. ' + Math.round(cost / 1000) + 'K';
    document.getElementById('s_saving').textContent  = 'Rs. ' + Math.round(saving).toLocaleString() + '/mo';
    document.getElementById('s_payback').textContent = payback.toFixed(1) + ' years';
  } else {
    ['s_sysSize', 's_panels', 's_cost', 's_saving', 's_payback'].forEach(id => {
      document.getElementById(id).textContent = '—';
    });
    document.getElementById('s_sysSize').textContent = '— kW';
  }

  /* Category breakdown bars */
  const cats = {};
  appliances.forEach(a => {
    const kwh = (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30;
    cats[a.cat] = (cats[a.cat] || 0) + kwh;
  });
  const catColors = { cooling:'#3b82f6', heating:'#ef4444', kitchen:'#22c55e', entertainment:'#f97316', lighting:'#fbbf24', washing:'#8b5cf6', pumping:'#06b6d4', other:'#64748b' };
  const total = Object.values(cats).reduce((s, v) => s + v, 0) || 1;
  const bl    = document.getElementById('breakdownList');

  if (Object.keys(cats).length === 0) {
    bl.innerHTML = '<p class="text-sm text-gray-500 text-center py-4">Add appliances to see breakdown</p>';
    return;
  }
  bl.innerHTML = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([cat, kwh]) => `
    <div>
      <div class="flex justify-between text-xs mb-1">
        <span class="text-gray-300 capitalize font-medium">${cat}</span>
        <span class="text-gray-400">${kwh.toFixed(1)} kWh/mo (${Math.round(kwh / total * 100)}%)</span>
      </div>
      <div class="h-1.5 rounded-full overflow-hidden" style="background:rgba(255,255,255,0.06)">
        <div class="h-full rounded-full transition-all duration-500" style="width:${kwh / total * 100}%;background:${catColors[cat] || '#64748b'}"></div>
      </div>
    </div>`).join('');
}

/* ── Delete / Edit / Clear ───────────────────────────────────── */
function deleteItem(id) {
  const a = appliances.find(x => x.id === id);
  appliances = appliances.filter(x => x.id !== id);
  save();
  renderTable();
  updateSummary();
  if (a) SAApp.showToast(`${a.name} removed`, 'error');
}

function clearAll() {
  if (!appliances.length) return;
  appliances = [];
  save();
  renderTable();
  updateSummary();
  SAApp.showToast('All appliances cleared', 'error');
}

function editItem(id) {
  const a = appliances.find(x => x.id === id);
  if (!a) return;
  document.getElementById('m_name').value  = a.name;
  document.getElementById('m_qty').value   = a.qty;
  document.getElementById('m_watt').value  = a.watt;
  document.getElementById('m_hours').value = a.hours;
  document.getElementById('m_days').value  = a.days;
  document.getElementById('m_editId').value = id;
  document.getElementById('editModal').classList.remove('hidden');
}

/* ── Modal save ──────────────────────────────────────────────── */
function saveEdit() {
  const id    = parseInt(document.getElementById('m_editId').value);
  const name  = document.getElementById('m_name').value.trim();
  const qty   = parseInt(document.getElementById('m_qty').value);
  const watt  = parseFloat(document.getElementById('m_watt').value);
  const hours = parseFloat(document.getElementById('m_hours').value);
  const days  = parseInt(document.getElementById('m_days').value);

  /* Inline validation for modal fields */
  let ok = true;
  const sv = (errId, val, valid, fieldId) => {
    document.getElementById(errId).style.display = valid ? 'none' : 'block';
    document.getElementById(fieldId).classList.toggle('error', !valid);
    return valid;
  };
  if (!sv('m_nameErr',  name,  name.length >= 2, 'm_name'))                      ok = false;
  if (!sv('m_qtyErr',   qty,   !isNaN(qty)  && qty  >= 1   && qty  <= 100, 'm_qty'))  ok = false;
  if (!sv('m_wattErr',  watt,  !isNaN(watt) && watt >= 1   && watt <= 20000, 'm_watt')) ok = false;
  if (!sv('m_hoursErr', hours, !isNaN(hours)&& hours >= 0.1 && hours <= 24, 'm_hours')) ok = false;
  if (!ok) return;

  const idx = appliances.findIndex(x => x.id === id);
  if (idx > -1) { appliances[idx] = { ...appliances[idx], name, qty, watt, hours, days }; }
  save();
  renderTable();
  updateSummary();
  closeModal();
  SAApp.showToast(`${name} updated!`, 'success');
}

/* ── Modal open / close ──────────────────────────────────────── */
function openModal() {
  document.getElementById('modalTitle').textContent = 'Add Appliance';
  document.getElementById('m_name').value   = '';
  document.getElementById('m_qty').value    = '1';
  document.getElementById('m_watt').value   = '';
  document.getElementById('m_hours').value  = '';
  document.getElementById('m_editId').value = '';
  document.getElementById('editModal').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('editModal').classList.add('hidden');
}

/* ── JSON export ─────────────────────────────────────────────── */
function exportJSON() {
  if (!appliances.length) { SAApp.showToast('No appliances to export', 'error'); return; }
  const daily   = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours) / 1000, 0);
  const monthly = appliances.reduce((s, a) => s + (a.qty * a.watt * a.hours / 1000) * (a.days / 7) * 30, 0);
  const data = {
    exported: new Date().toISOString(),
    summary: { daily_kwh: +daily.toFixed(2), monthly_kwh: +monthly.toFixed(1), total_appliances: appliances.length },
    appliances,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a    = document.createElement('a');
  a.href     = URL.createObjectURL(blob);
  a.download = 'solar-advisor-appliances.json';
  a.click();
  SAApp.showToast('Exported as JSON', 'success');
}

/* ── Init ────────────────────────────────────────────────────── */
renderQuickCards();
renderTable();
updateSummary();
