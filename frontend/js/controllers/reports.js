/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SAVED REPORTS & PDF EXPORT CONTROLLER (UC-09)
   Owner-scoped report history, snapshot detail viewer,
   side-by-side comparison, in-app delete confirmation modal,
   and branded PDF download via GET /users/me/reports/{id}/pdf.

   Strict Historical Snapshot Guarantee:
     - Renders saved DB metadata & report_json verbatim.
     - Never recalculates using current tariffs or live APIs.
     - Handles legacy sparse snapshots safely without inventing data.
     - Escapes all untrusted/persisted text with SAApp.escHtml().

   Dependencies (load order):
     js/model.js → js/app.js → js/components/sidebar.js → js/api.js
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Sidebar.mount('#sa-sidebar-root');

const state = {
  reports: [],
  snapshots: new Map(), // reportId -> parsed report_json object
  selectedId: null,
  compareIds: [],
  compareVisible: false,
  pendingDeleteId: null,
  detailLoading: false,
  detailError: null,
};

/* ── Safe formatting helpers ─────────────────────────────── */
function esc(v) {
  return SAApp.escHtml(v == null ? '' : String(v));
}

function fmtRs(val, fallback = 'Not recorded') {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const sign = n < 0 ? '-' : '';
  return `${sign}Rs. ${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
}

function fmtNum(val, dec = 1, suffix = '', fallback = 'Not recorded') {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const formatted = dec > 0
    ? n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })
    : Math.round(n).toLocaleString('en-US');
  return `${formatted}${suffix}`;
}

function fmtDate(iso) {
  if (!iso) return 'Date not recorded';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-PK', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isRichSnapshot(snap) {
  return Boolean(
    snap && typeof snap === 'object' && (
      Array.isArray(snap.capex_items) ||
      Array.isArray(snap.monthly) ||
      (snap.tariff_context && typeof snap.tariff_context === 'object')
    )
  );
}

function getPaybackDisplay(report, snap) {
  if (snap && snap.payback_label) return String(snap.payback_label);
  if (report.payback_years != null && Number(report.payback_years) > 0) {
    return `${Number(report.payback_years).toFixed(1)} yrs`;
  }
  return 'No payback / Not recorded';
}

/* ── Page state visibility controller ────────────────────── */
function showPageState(mode, errorMsg = '') {
  const ids = {
    loading:   'stateLoading',
    unauth:    'stateUnauth',
    empty:     'stateEmpty',
    error:     'stateError',
    workspace: 'reportsWorkspace',
  };
  Object.entries(ids).forEach(([key, elId]) => {
    document.getElementById(elId)?.classList.toggle('hidden', key !== mode);
  });
  if (mode === 'error') {
    const msgEl = document.getElementById('stateErrorMessage');
    if (msgEl) msgEl.textContent = errorMsg || 'Unable to load saved reports.';
  }
}

/* ── Load reports list ───────────────────────────────────── */
async function loadReports() {
  if (typeof SA === 'undefined' || !SA.API || !SA.API.isLoggedIn()) {
    state.reports = [];
    state.selectedId = null;
    state.compareIds = [];
    state.compareVisible = false;
    showPageState('unauth');
    return;
  }

  showPageState('loading');
  try {
    const list = await SA.API.getReports();
    state.reports = Array.isArray(list) ? list : [];

    // Prune compareIds & snapshots for any deleted IDs
    const validIds = new Set(state.reports.map(r => r.id));
    state.compareIds = state.compareIds.filter(id => validIds.has(id));
    if (state.compareIds.length < 2) state.compareVisible = false;

    if (state.reports.length === 0) {
      state.selectedId = null;
      showPageState('empty');
      return;
    }

    showPageState('workspace');
    if (!state.selectedId || !validIds.has(state.selectedId)) {
      state.selectedId = state.reports[0].id;
    }

    renderCompareToolbar();
    renderReportsList();
    await selectReport(state.selectedId);
  } catch (err) {
    if (err?.status === 401 || /not authenticated|session expired/i.test(err?.message || '')) {
      showPageState('unauth');
      return;
    }
    showPageState('error', err?.message || 'Unable to reach Solar Advisor backend.');
  }
}

async function refreshReports() {
  state.snapshots.clear();
  await loadReports();
}
window.refreshReports = refreshReports;

/* ── Fetch & cache full snapshot JSON for a report ───────── */
async function ensureSnapshot(reportId) {
  if (state.snapshots.has(reportId)) {
    return state.snapshots.get(reportId);
  }
  const snap = await SA.API.getReport(reportId);
  const normalized = (snap && typeof snap === 'object') ? snap : {};
  state.snapshots.set(reportId, normalized);
  return normalized;
}

/* ── Render left-hand saved reports list ─────────────────── */
function renderReportsList() {
  const container = document.getElementById('reportsList');
  const countBadge = document.getElementById('reportCountBadge');
  if (countBadge) {
    const n = state.reports.length;
    countBadge.textContent = `${n} Saved Report${n === 1 ? '' : 's'}`;
  }
  if (!container) return;

  container.innerHTML = state.reports.map(r => {
    const isActive = r.id === state.selectedId;
    const isChecked = state.compareIds.includes(r.id);
    const snap = state.snapshots.get(r.id);
    const legacyTag = (snap !== undefined && !isRichSnapshot(snap))
      ? `<span class="badge badge-muted">Legacy Snapshot</span>`
      : '';

    return `
      <div class="report-item${isActive ? ' active' : ''}" role="listitem" data-report-id="${r.id}">
        <div class="flex items-start justify-between gap-2 mb-2">
          <button type="button"
                  class="report-item__select-btn flex-1 min-w-0"
                  onclick="selectReport(${r.id})"
                  aria-current="${isActive ? 'true' : 'false'}">
            <p class="font-display font-semibold text-sm text-white truncate">${esc(r.title || `Report #${r.id}`)}</p>
            <p class="text-[11px] text-gray-400 mt-0.5">${esc(fmtDate(r.created_at))}</p>
          </button>
          <label class="flex items-center gap-1.5 text-[11px] text-gray-400 cursor-pointer flex-shrink-0 pt-0.5"
                 title="Select for side-by-side comparison">
            <input type="checkbox"
                   class="compare-checkbox"
                   data-compare-id="${r.id}"
                   ${isChecked ? 'checked' : ''}
                   onchange="toggleCompareSelection(${r.id}, this.checked)"
                   aria-label="Compare ${esc(r.title || `Report #${r.id}`)}"/>
            <span>Compare</span>
          </label>
        </div>
        <button type="button"
                class="report-item__select-btn"
                onclick="selectReport(${r.id})">
          <div class="flex flex-wrap items-center gap-1.5 mb-2">
            <span class="badge badge-solar">${esc(r.city || 'Unknown City')}</span>
            <span class="badge badge-blue">${esc(fmtNum(r.system_kw, 2, ' kWp'))}</span>
            ${legacyTag}
          </div>
          <div class="grid grid-cols-2 gap-2 text-[11px] pt-2 border-t border-white/10">
            <div>
              <span class="text-gray-400 block">CapEx</span>
              <span class="font-semibold text-white">${esc(fmtRs(r.system_cost))}</span>
            </div>
            <div class="text-right">
              <span class="text-gray-400 block">Monthly Saving</span>
              <span class="font-semibold text-green-400">${esc(fmtRs(r.monthly_saving))}</span>
            </div>
          </div>
        </button>
      </div>`;
  }).join('');
}

/* ── Select and display one report ───────────────────────── */
async function selectReport(reportId) {
  const report = state.reports.find(r => r.id === reportId);
  if (!report) return;

  state.selectedId = reportId;
  state.detailError = null;
  state.detailLoading = !state.snapshots.has(reportId);
  renderReportsList();
  renderReportDetail();

  if (state.detailLoading) {
    try {
      await ensureSnapshot(reportId);
    } catch (err) {
      state.detailError = err?.message || 'Could not load full saved snapshot.';
    } finally {
      state.detailLoading = false;
      renderReportsList();
      renderReportDetail();
    }
  }
}
window.selectReport = selectReport;

/* ── Render active report detail panel ───────────────────── */
function renderReportDetail() {
  const panel = document.getElementById('reportDetailPanel');
  if (!panel) return;

  const report = state.reports.find(r => r.id === state.selectedId);
  if (!report) {
    panel.innerHTML = '';
    return;
  }

  if (state.detailLoading) {
    panel.innerHTML = `
      <div class="card p-8 text-center" role="status" aria-busy="true">
        <div class="sa-spinner" aria-hidden="true"></div>
        <p class="text-sm font-medium text-white">Loading saved snapshot #${report.id}…</p>
      </div>`;
    return;
  }

  if (state.detailError) {
    panel.innerHTML = `
      <div class="card p-6" role="alert" style="border-color:rgba(239,68,68,.4)">
        <h2 class="font-display font-semibold text-white text-base">Failed to load snapshot details</h2>
        <p class="text-xs text-red-300 mt-1">${esc(state.detailError)}</p>
        <button type="button" onclick="selectReport(${report.id})" class="sa-btn-primary sa-btn-sm mt-4">Retry</button>
      </div>`;
    return;
  }

  const snap = state.snapshots.get(report.id) || {};
  const rich = isRichSnapshot(snap);
  const savedDate = fmtDate(report.created_at);
  const paybackDisplay = getPaybackDisplay(report, snap);

  // Header & Actions
  let html = `
    <div class="card p-6">
      <div class="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/10">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2 mb-1.5">
            <span class="badge badge-solar">Report #${report.id}</span>
            <span class="badge badge-blue">${esc(report.city || 'Not recorded')}</span>
            <span class="badge ${rich ? 'badge-green' : 'badge-muted'}">
              ${rich ? 'Full Phase 2 Snapshot' : 'Legacy / Sparse Snapshot'}
            </span>
          </div>
          <h2 class="font-display text-xl font-bold text-white break-words">${esc(report.title || `Solar Report #${report.id}`)}</h2>
          <p class="text-xs text-gray-400 mt-1">
            Saved on <strong class="text-gray-200">${esc(savedDate)}</strong>
            ${report.report_json?.planning_goal ? ' · Household goal: ' + esc(report.report_json.planning_goal) : ''}
            ${report.panel_brand ? ` · Panels: ${esc(report.panel_brand)}` : ''}
            ${report.inverter_brand ? ` · Inverter: ${esc(report.inverter_brand)}` : ''}
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2 no-print">
          <button type="button" id="btnDownloadPdf" onclick="exportReportPdf(${report.id})"
                  class="sa-btn-primary sa-btn-sm flex items-center gap-1.5">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586l5.414 5.414V19a2 2 0 01-2 2z"/>
            </svg>
            Download PDF
          </button>
          <button type="button" onclick="window.print()"
                  class="sa-btn-ghost sa-btn-sm flex items-center gap-1.5"
                  title="Print or Save as PDF from browser">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"/>
            </svg>
            Print View
          </button>
          <button type="button" id="btnDeleteReport" onclick="openDeleteModal(${report.id})"
                  class="sa-btn-danger">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
            </svg>
            Delete
          </button>
        </div>
      </div>

      <!-- Historical Snapshot Preservation Notice -->
      <div class="mt-4 p-3.5 rounded-xl text-xs"
           style="border:1px solid rgba(59,130,246,.30);background:rgba(59,130,246,.07)">
        <p class="font-semibold text-blue-300">Historical Snapshot Preserved</p>
        <p class="text-gray-300 mt-0.5 leading-relaxed">
          All numbers below reflect the saved calculation snapshot from <strong>${esc(savedDate)}</strong>.
          Solar Advisor does not recalculate saved reports using today's tariff slabs or market prices.
        </p>
      </div>

      <!-- Executive KPI Grid -->
      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-5">
        <div class="kpi-tile">
          <p class="kpi-tile__label">System Capacity</p>
          <p class="kpi-tile__value">${esc(fmtNum(report.system_kw, 2, ' kWp'))}</p>
          <p class="kpi-tile__sub">Indicative inverter size: ${esc(fmtNum(snap.nominal_inverter_ac_kw, 1, ' kW AC', 'Not recorded'))}</p>
        </div>
        <div class="kpi-tile">
          <p class="kpi-tile__label">Monthly Load</p>
          <p class="kpi-tile__value">${esc(fmtNum(report.monthly_kwh, 1, ' kWh'))}</p>
          <p class="kpi-tile__sub">City: ${esc(report.city || 'Not recorded')}</p>
        </div>
        <div class="kpi-tile">
          <p class="kpi-tile__label">Estimated CapEx</p>
          <p class="kpi-tile__value">${esc(fmtRs(report.system_cost))}</p>
          <p class="kpi-tile__sub">${esc(snap.capex_mode === 'user_supplied' ? 'User-supplied quote' : (snap.price_benchmark_date ? `Benchmark ${snap.price_benchmark_date}` : 'Saved CapEx'))}</p>
        </div>
        <div class="kpi-tile">
          <p class="kpi-tile__label">Est. Monthly Saving</p>
          <p class="kpi-tile__value text-green-400">${esc(fmtRs(report.monthly_saving))}</p>
          <p class="kpi-tile__sub">${rich ? 'Year-1 net monthly avg' : 'Saved summary metric'}</p>
        </div>
        <div class="kpi-tile">
          <p class="kpi-tile__label">Simple Payback</p>
          <p class="kpi-tile__value">${esc(paybackDisplay)}</p>
          <p class="kpi-tile__sub">${snap.cumulative_payback_year ? `Cumulative breakeven: Yr ${esc(snap.cumulative_payback_year)}` : 'Saved payback metric'}</p>
        </div>
        <div class="kpi-tile">
          <p class="kpi-tile__label">Annual CO₂ Avoided</p>
          <p class="kpi-tile__value text-emerald-400">${esc(fmtNum(report.annual_co2_kg, 1, ' kg/yr'))}</p>
          <p class="kpi-tile__sub">${esc(snap.co2_impact?.source_label || 'Saved annual CO₂ estimate')}</p>
        </div>
      </div>
    </div>
  `;

  // Legacy / Sparse Snapshot Rendering (no invented data)
  if (!rich) {
    const extraPairs = Object.entries(snap).filter(([k, v]) =>
      ![
        'title', 'city', 'system_kw', 'monthly_kwh', 'system_cost',
        'monthly_saving', 'payback_years', 'annual_co2_kg',
        'panel_brand', 'inverter_brand',
      ].includes(k) &&
      v !== null && v !== undefined && v !== '' &&
      typeof v !== 'object'
    );

    html += `
      <div class="card p-6" style="border-color:rgba(245,158,11,.35);background:rgba(245,158,11,.05)">
        <h3 class="font-display font-semibold text-solar-400 text-sm">Legacy / Partial Snapshot Notice</h3>
        <p class="text-xs text-gray-300 mt-1.5 leading-relaxed">
          This record was saved with a minimal or legacy schema. Itemized CapEx lines, 12-month generation &amp;
          utility bill projections, and detailed tariff provenance were <strong>not recorded</strong> when this report
          was created. Solar Advisor preserves the stored summary values above without inventing missing breakdowns
          or recomputing with current rates.
        </p>
        ${extraPairs.length > 0 ? `
          <div class="mt-4 pt-4 border-t border-white/10">
            <p class="text-xs font-semibold text-white mb-2">Additional Recorded Snapshot Fields</p>
            <div class="grid sm:grid-cols-2 gap-2 text-xs">
              ${extraPairs.map(([k, v]) => `
                <div class="p-2.5 rounded-lg bg-white/[0.03] border border-white/10">
                  <span class="text-gray-400 block">${esc(k.replace(/_/g, ' '))}</span>
                  <span class="text-white font-medium">${esc(v)}</span>
                </div>`).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;
    panel.innerHTML = html;
    return;
  }

  // Rich Phase 2 Snapshot: 1. System, CapEx & Lifecycle
  const capexItems = Array.isArray(snap.capex_items) ? snap.capex_items : [];
  html += `
    <div class="card p-6">
      <h3 class="font-display font-semibold text-white text-base mb-3">CapEx Breakdown &amp; System Summary</h3>
      <div class="grid sm:grid-cols-2 gap-3 text-xs mb-4 p-3.5 rounded-xl bg-white/[0.02] border border-white/10">
        <div><span class="text-gray-400">Panel Configuration:</span> <strong class="text-white">${esc(snap.is_roof_constrained ? `Roof-constrained (${snap.feasible_panels}/${snap.required_panels} panels)` : `${snap.feasible_panels ?? '—'} × ${snap.panel_watt ?? '—'}W`)}</strong></div>
        <div><span class="text-gray-400">Annual Solar Generation:</span> <strong class="text-white">${esc(fmtNum(snap.annual_generation_kwh, 1, ' kWh/yr'))}</strong></div>
        <div><span class="text-gray-400">Self-Use / Import / Export:</span> <strong class="text-white">${esc(fmtNum(snap.annual_self_use_kwh, 0))} / ${esc(fmtNum(snap.annual_import_kwh, 0))} / ${esc(fmtNum(snap.annual_export_kwh, 0))} kWh</strong></div>
        <div><span class="text-gray-400">Export Regime:</span> <strong class="text-white">${esc(snap.export_regime || 'Not recorded')} (${esc(fmtNum(snap.export_rate_pkr_per_kwh, 2, ' PKR/kWh'))})</strong></div>
      </div>

      ${snap.planning_goal ? '<p>System type · ' + esc(snap.planning_goal) + '</p>' : ''}
      ${!snap.market_financing?.summary && snap.emi_summary?.monthly_emi_pkr != null ? '<p>Saved instalment estimate · Rs. ' + esc(Number(snap.emi_summary.monthly_emi_pkr).toLocaleString('en-PK')) + '/month</p>' : ''}
      ${snap.market_panel_name ? `<p>Selected panel · ${esc(snap.market_panel_name)}</p>` : ''}
      ${snap.market_financing?.summary ? `<p><strong>${esc(snap.market_financing.product)}</strong> · ${esc(snap.market_financing.rate)}% for ${esc(snap.market_financing.months)} months</p><p>${esc(snap.market_financing.summary)}</p>` : ''}
      ${capexItems.length > 0 ? `
        <div class="overflow-x-auto">
          <table class="report-table">
            <thead>
              <tr>
                <th scope="col">Component</th>
                <th scope="col">Quantity</th>
                <th scope="col">Unit Price</th>
                <th scope="col" class="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${capexItems.map(it => `
                <tr>
                  <td class="font-medium">${esc(it.label)}</td>
                  <td>${esc(it.quantity_label)}</td>
                  <td>${esc(it.unit_price_label)}</td>
                  <td class="text-right font-semibold">${esc(fmtRs(it.amount_pkr))}</td>
                </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td>Total Estimated CapEx</td>
                <td>${esc(snap.feasible_panels ?? '—')} panels</td>
                <td>${esc(snap.capex_mode === 'user_supplied' ? 'User Quote' : (snap.price_benchmark_date || 'Saved Ref'))}</td>
                <td class="text-right">${esc(fmtRs(snap.total_capex_pkr ?? report.system_cost))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : '<p class="text-xs text-gray-400">Itemized CapEx lines were not recorded in this snapshot.</p>'}
    </div>
  `;

  // Rich Phase 2 Snapshot: 2. Financial & Lifecycle Summary
  html += `
    <div class="card p-6">
      <h3 class="font-display font-semibold text-white text-base mb-3">Financial, Payback &amp; Lifecycle Summary</h3>
      <div class="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
        ${[
          ['Year-1 Grid Bill Before Solar', fmtRs(snap.annual_bill_before_pkr)],
          ['Year-1 Grid Bill After Solar',  fmtRs(snap.annual_bill_after_pkr)],
          ['Avoided Grid Bill (Yr 1)',      fmtRs(snap.annual_avoided_bill_pkr)],
          ['Export Credit (Yr 1)',          fmtRs(snap.annual_export_credit_pkr)],
          ['Annual O&M Cost',               fmtRs(snap.annual_om_pkr)],
          ['Year-1 Net Savings',            fmtRs(snap.annual_net_savings_year1_pkr)],
          ['10-Year Net Savings',           fmtRs(snap.net_savings_10yr_pkr)],
          [`${snap.analysis_years || 25}-Year Net Savings`, fmtRs(snap.net_savings_lifecycle_pkr)],
        ].map(([k, v]) => `
          <div class="flex items-center justify-between py-1.5 border-b border-white/5">
            <span class="text-gray-400">${esc(k)}</span>
            <span class="font-semibold text-white">${esc(v)}</span>
          </div>`).join('')}
      </div>
    </div>
  `;

  // Rich Phase 2 Snapshot: 3. 12-Month Projection
  const monthly = Array.isArray(snap.monthly) ? snap.monthly : [];
  if (monthly.length > 0) {
    html += `
      <div class="card p-6">
        <h3 class="font-display font-semibold text-white text-base mb-3">12-Month Energy &amp; Bill Projection</h3>
        <div class="overflow-x-auto">
          <table class="report-table">
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col" class="text-right">Load</th>
                <th scope="col" class="text-right">Solar</th>
                <th scope="col" class="text-right">Self-Use</th>
                <th scope="col" class="text-right">Import</th>
                <th scope="col" class="text-right">Export</th>
                <th scope="col" class="text-right">Before</th>
                <th scope="col" class="text-right">After</th>
                <th scope="col" class="text-right">Savings</th>
              </tr>
            </thead>
            <tbody>
              ${monthly.map(m => `
                <tr>
                  <td class="font-semibold">${esc(m.month)}</td>
                  <td class="text-right">${esc(fmtNum(m.consumption_kwh, 1, '', '—'))}</td>
                  <td class="text-right text-solar-400">${esc(fmtNum(m.generation_kwh, 1, '', '—'))}</td>
                  <td class="text-right text-green-400">${esc(fmtNum(m.self_use_kwh, 1, '', '—'))}</td>
                  <td class="text-right">${esc(fmtNum(m.import_kwh, 1, '', '—'))}</td>
                  <td class="text-right text-blue-400">${esc(fmtNum(m.export_kwh, 1, '', '—'))}</td>
                  <td class="text-right">${esc(fmtNum(m.bill_before_pkr, 0, '', '—'))}</td>
                  <td class="text-right font-medium">${esc(fmtNum(m.bill_after_pkr, 0, '', '—'))}</td>
                  <td class="text-right text-green-400 font-semibold">${esc(fmtNum(m.total_utility_savings_pkr, 0, '', '—'))}</td>
                </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td>Annual</td>
                <td class="text-right">${esc(fmtNum(snap.annual_consumption_kwh, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_generation_kwh, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_self_use_kwh, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_import_kwh, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_export_kwh, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_bill_before_pkr, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_bill_after_pkr, 0, '', '—'))}</td>
                <td class="text-right">${esc(fmtNum(snap.annual_gross_savings_pkr, 0, '', '—'))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }

  // Rich Phase 2 Snapshot: 4. Tariff Provenance, Assumptions & Scope Limitations
  const tc = snap.tariff_context && typeof snap.tariff_context === 'object' ? snap.tariff_context : null;
  const notes = [
    ...(Array.isArray(snap.assumptions) ? snap.assumptions : []),
    ...(Array.isArray(snap.disclaimers) ? snap.disclaimers : []),
  ];
  html += `
    <div class="card p-6">
      <h3 class="font-display font-semibold text-white text-base mb-3">Tariff Provenance, Assumptions &amp; Scope Limitations</h3>
      ${tc ? `
        <div class="space-y-1.5 text-xs text-gray-300 mb-4">
          <p><strong class="text-white">Utility &amp; Class:</strong> ${esc(tc.provider_name || tc.provider || 'Not recorded')} — ${esc(tc.tariff_category || 'Not recorded')}</p>
          <p><strong class="text-white">Billing Month &amp; Effective Dates:</strong> ${esc(tc.billing_month || 'Not recorded')} (${esc(tc.effective_dates || 'Not recorded')})</p>
          <p><strong class="text-white">Official Source Dates:</strong> ${Array.isArray(tc.official_source_dates) && tc.official_source_dates.length ? tc.official_source_dates.map(esc).join(' · ') : 'Not recorded'}</p>
          <p><strong class="text-white">Annual Projection Basis:</strong> ${esc(tc.annual_projection_note || 'Not recorded')}</p>
        </div>
      ` : '<p class="text-xs text-gray-400 mb-3">Tariff provenance metadata was not recorded in this snapshot.</p>'}

      ${notes.length > 0 ? `
        <div class="pt-3 border-t border-white/10 space-y-1.5 text-xs text-gray-400">
          ${notes.map(n => `<p>• ${esc(n)}</p>`).join('')}
        </div>
      ` : '<p class="text-xs text-gray-400">No additional assumption or limitation notes were recorded in this snapshot.</p>'}
    </div>
  `;

  panel.innerHTML = html;
}

/* ── Comparison (2–3 Saved Reports) ──────────────────────── */
function renderCompareToolbar() {
  const btnToggle = document.getElementById('btnToggleCompare');
  const btnClear = document.getElementById('btnClearCompare');
  const count = state.compareIds.length;

  if (btnToggle) {
    btnToggle.classList.toggle('hidden', count < 2);
    btnToggle.textContent = state.compareVisible
      ? `Hide Comparison (${count})`
      : `Compare Selected (${count})`;
  }
  if (btnClear) {
    btnClear.classList.toggle('hidden', count === 0);
  }
}

async function toggleCompareSelection(reportId, checked) {
  if (checked) {
    if (!state.compareIds.includes(reportId)) {
      if (state.compareIds.length >= 3) {
        SAApp.showToast('You can compare up to 3 saved reports at once.', 'info');
        renderReportsList();
        return;
      }
      state.compareIds.push(reportId);
    }
  } else {
    state.compareIds = state.compareIds.filter(id => id !== reportId);
    if (state.compareIds.length < 2) {
      state.compareVisible = false;
      document.getElementById('compareSection')?.classList.add('hidden');
    }
  }
  renderCompareToolbar();
  if (state.compareVisible && state.compareIds.length >= 2) {
    await renderCompareTable();
  }
}
window.toggleCompareSelection = toggleCompareSelection;

async function toggleComparePanel() {
  if (state.compareIds.length < 2) return;
  state.compareVisible = !state.compareVisible;
  renderCompareToolbar();
  const sec = document.getElementById('compareSection');
  if (sec) sec.classList.toggle('hidden', !state.compareVisible);
  if (state.compareVisible) {
    await renderCompareTable();
    sec?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}
window.toggleComparePanel = toggleComparePanel;

function hideComparePanel() {
  state.compareVisible = false;
  document.getElementById('compareSection')?.classList.add('hidden');
  renderCompareToolbar();
}
window.hideComparePanel = hideComparePanel;

function clearCompareSelection() {
  state.compareIds = [];
  state.compareVisible = false;
  document.getElementById('compareSection')?.classList.add('hidden');
  renderCompareToolbar();
  renderReportsList();
}
window.clearCompareSelection = clearCompareSelection;

async function renderCompareTable() {
  const wrap = document.getElementById('compareTableWrap');
  if (!wrap) return;

  const selected = state.compareIds
    .map(id => state.reports.find(r => r.id === id))
    .filter(Boolean);

  if (selected.length < 2) {
    wrap.innerHTML = '';
    return;
  }

  wrap.innerHTML = `<p class="text-xs text-gray-400 py-4">Loading saved snapshots for comparison…</p>`;

  // Load any missing snapshot JSONs in parallel
  await Promise.all(selected.map(r => ensureSnapshot(r.id).catch(() => ({}))));

  const showDelta = selected.length === 2;
  const rA = selected[0];
  const rB = selected[1];

  const rows = [
    {
      label: 'Saved Date',
      val: r => fmtDate(r.created_at),
      delta: () => '—',
    },
    {
      label: 'City',
      val: r => r.city || 'Not recorded',
      delta: () => (rA.city === rB.city ? 'Same city' : 'Different'),
    },
    {
      label: 'System Size (DC kWp)',
      val: r => fmtNum(r.system_kw, 2, ' kWp'),
      delta: () => {
        const d = Number(rB.system_kw || 0) - Number(rA.system_kw || 0);
        return `${d >= 0 ? '+' : ''}${d.toFixed(2)} kWp`;
      },
    },
    {
      label: 'Monthly Load',
      val: r => fmtNum(r.monthly_kwh, 1, ' kWh'),
      delta: () => {
        const d = Number(rB.monthly_kwh || 0) - Number(rA.monthly_kwh || 0);
        return `${d >= 0 ? '+' : ''}${d.toFixed(1)} kWh`;
      },
    },
    {
      label: 'Estimated CapEx',
      val: r => fmtRs(r.system_cost),
      delta: () => {
        const d = Number(rB.system_cost || 0) - Number(rA.system_cost || 0);
        return `${d >= 0 ? '+' : ''}${fmtRs(d)}`;
      },
    },
    {
      label: 'Est. Monthly Saving',
      val: r => fmtRs(r.monthly_saving),
      delta: () => {
        const d = Number(rB.monthly_saving || 0) - Number(rA.monthly_saving || 0);
        return `${d >= 0 ? '+' : ''}${fmtRs(d)}`;
      },
    },
    {
      label: 'Simple Payback',
      val: r => getPaybackDisplay(r, state.snapshots.get(r.id)),
      delta: () => {
        const a = Number(rA.payback_years || 0);
        const b = Number(rB.payback_years || 0);
        if (a <= 0 || b <= 0) return '—';
        const d = b - a;
        return `${d >= 0 ? '+' : ''}${d.toFixed(1)} yrs`;
      },
    },
    {
      label: 'Annual CO₂ Avoided',
      val: r => fmtNum(r.annual_co2_kg, 1, ' kg/yr'),
      delta: () => {
        const d = Number(rB.annual_co2_kg || 0) - Number(rA.annual_co2_kg || 0);
        return `${d >= 0 ? '+' : ''}${d.toFixed(1)} kg/yr`;
      },
    },
    {
      label: 'Equipment Tiers',
      val: r => `${r.panel_brand || 'Not recorded'} / ${r.inverter_brand || 'Not recorded'}`,
      delta: () => '—',
    },
    {
      label: 'Tariff Schedule (Saved)',
      val: r => {
        const tc = state.snapshots.get(r.id)?.tariff_context;
        return tc ? `${tc.provider || ''} ${tc.tariff_category || ''} (${tc.billing_month || ''})`.trim() : 'Not recorded in snapshot';
      },
      delta: () => '—',
    },
    {
      label: 'Export Rate Regime',
      val: r => {
        const s = state.snapshots.get(r.id);
        return s && s.export_regime
          ? `${s.export_regime} (${fmtNum(s.export_rate_pkr_per_kwh, 2, ' PKR/kWh')})`
          : 'Not recorded in snapshot';
      },
      delta: () => '—',
    },
  ];

  wrap.innerHTML = `
    <table class="report-table">
      <thead>
        <tr>
          <th scope="col">Metric</th>
          ${selected.map(r => `<th scope="col">${esc(r.title || `Report #${r.id}`)} <span class="text-gray-400 font-normal">(#${r.id})</span></th>`).join('')}
          ${showDelta ? '<th scope="col">Difference (B − A)</th>' : ''}
        </tr>
      </thead>
      <tbody>
        ${rows.map(row => `
          <tr>
            <th scope="row" class="font-semibold text-gray-300">${esc(row.label)}</th>
            ${selected.map(r => `<td>${esc(row.val(r))}</td>`).join('')}
            ${showDelta ? `<td class="font-medium text-solar-400">${esc(row.delta())}</td>` : ''}
          </tr>`).join('')}
      </tbody>
    </table>
  `;
}

/* ── Authenticated Branded PDF Export ────────────────────── */
async function exportReportPdf(reportId) {
  const btn = document.getElementById('btnDownloadPdf');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Generating PDF…';
  }
  try {
    const { blob, filename } = await SA.API.downloadReportPdf(reportId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    SAApp.showToast(`Downloaded ${filename}`, 'success');
  } catch (err) {
    if (err?.status === 401) {
      showPageState('unauth');
      SAApp.showToast('Session expired. Please sign in again.', 'error');
    } else {
      SAApp.showToast(err?.message || 'PDF export failed.', 'error');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}
window.exportReportPdf = exportReportPdf;

/* ── In-App Accessible Delete Confirmation Modal ─────────── */
function openDeleteModal(reportId) {
  const report = state.reports.find(r => r.id === reportId);
  if (!report) return;
  state.pendingDeleteId = reportId;
  const nameEl = document.getElementById('deleteModalReportName');
  if (nameEl) nameEl.textContent = report.title || `Report #${report.id}`;
  const modal = document.getElementById('deleteModal');
  if (modal) {
    modal.classList.remove('hidden');
    document.getElementById('btnCancelDelete')?.focus();
  }
}
window.openDeleteModal = openDeleteModal;

function closeDeleteModal() {
  state.pendingDeleteId = null;
  document.getElementById('deleteModal')?.classList.add('hidden');
}
window.closeDeleteModal = closeDeleteModal;

async function confirmDeleteReport() {
  const reportId = state.pendingDeleteId;
  if (!reportId) return;

  const confirmBtn = document.getElementById('btnConfirmDelete');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Deleting…';
  }

  try {
    await SA.API.deleteReport(reportId);
    state.reports = state.reports.filter(r => r.id !== reportId);
    state.snapshots.delete(reportId);
    state.compareIds = state.compareIds.filter(id => id !== reportId);
    if (state.compareIds.length < 2) {
      state.compareVisible = false;
      document.getElementById('compareSection')?.classList.add('hidden');
    }

    closeDeleteModal();
    SAApp.showToast('Saved report deleted.', 'success');

    if (state.reports.length === 0) {
      state.selectedId = null;
      showPageState('empty');
      return;
    }

    if (state.selectedId === reportId) {
      state.selectedId = state.reports[0].id;
    }
    renderCompareToolbar();
    renderReportsList();
    await selectReport(state.selectedId);
    if (state.compareVisible && state.compareIds.length >= 2) {
      await renderCompareTable();
    }
  } catch (err) {
    SAApp.showToast(err?.message || 'Failed to delete report.', 'error');
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Delete Permanently';
    }
  }
}
window.confirmDeleteReport = confirmDeleteReport;

/* Close delete modal on Escape key or backdrop click */
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && state.pendingDeleteId !== null) {
    closeDeleteModal();
  }
});
document.getElementById('deleteModal')?.addEventListener('click', e => {
  if (e.target.id === 'deleteModal') closeDeleteModal();
});

/* ── Init ────────────────────────────────────────────────── */
loadReports();
