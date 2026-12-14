/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — ADMIN PANEL CONTROLLER (IMP-02)
   Guarded UI for effective-dated LESCO A-1(a) tariff preview,
   explicit activation, and activation history.

   Security: Always verifies live server authorization via
   GET /admin/tariffs/lesco-a1a (never relies solely on
   localStorage role cache).
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Sidebar.mount('#sa-sidebar-root');

(function initAdminPanel() {
  const roleBadge      = document.getElementById('adminRoleBadge');
  const guardSection   = document.getElementById('adminGuardSection');
  const guardTitle     = document.getElementById('adminGuardTitle');
  const guardMessage   = document.getElementById('adminGuardMessage');
  const guardActions   = document.getElementById('adminGuardActions');
  const guardLoginLink = document.getElementById('adminGuardLoginLink');
  const workspace      = document.getElementById('adminWorkspace');

  const baselineSummary = document.getElementById('baselineSummaryText');
  const baselineMeta    = document.getElementById('baselineMetaGrid');
  const loadBaselineBtn = document.getElementById('loadBaselineBtn');

  const form            = document.getElementById('tariffDraftForm');
  const feedbackBox     = document.getElementById('adminFeedbackBox');
  const slabEditorBody  = document.getElementById('slabEditorBody');
  const previewBtn      = document.getElementById('previewTariffBtn');
  const activateBtn     = document.getElementById('activateTariffBtn');

  const previewCard     = document.getElementById('previewResultCard');
  const previewBadge    = document.getElementById('previewStatusBadge');
  const previewConflict = document.getElementById('previewConflictBox');
  const previewKpis     = document.getElementById('previewKpiGrid');

  const historyBody     = document.getElementById('historyTableBody');
  const activeCountEl   = document.getElementById('activeCountBadge');

  let bundledBaseline = null;

  function esc(val) {
    return SAApp.escHtml(val == null ? '' : String(val));
  }

  function fmtRs(val) {
    return 'Rs. ' + Number(val || 0).toLocaleString('en-PK', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function showGuard(title, message, { showLogin = false, badge = 'Access Denied' } = {}) {
    guardTitle.textContent   = title;
    guardMessage.textContent = message;
    guardActions.classList.remove('hidden');
    guardLoginLink.classList.toggle('hidden', !showLogin);
    guardSection.classList.remove('hidden');
    workspace.classList.add('hidden');
    roleBadge.textContent = badge;
    roleBadge.className   = 'sa-badge sa-badge-solar';
  }

  function showFeedback(msg, kind = 'error') {
    feedbackBox.textContent = msg;
    feedbackBox.className   = `adm-alert adm-alert--${kind} mt-4`;
  }

  function clearFeedback() {
    feedbackBox.textContent = '';
    feedbackBox.className   = 'adm-alert hidden mt-4';
  }

  function renderBaseline(b) {
    bundledBaseline = b;
    baselineSummary.textContent =
      `${b.provider_name} · ${b.category_label} · ${b.effective_period_label}`;
    const c = b.charges_and_taxes || {};
    baselineMeta.innerHTML = `
      <div class="adm-kpi">
        <div class="adm-kpi__label">Profile ID</div>
        <div class="adm-kpi__val" style="font-size:15px">${esc(b.profile_id)}</div>
        <div class="adm-kpi__sub">Bundled Official Baseline</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi__label">Official Dates</div>
        <div class="adm-kpi__val" style="font-size:15px">${esc(b.effective_from)} → ${esc(b.effective_to)}</div>
        <div class="adm-kpi__sub">Months: ${esc((b.supported_billing_months || []).join(', '))}</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi__label">QTA / FC-Surcharge</div>
        <div class="adm-kpi__val" style="font-size:15px">Rs. ${esc(c.qta_per_kwh)} / Rs. ${esc(c.fc_surcharge_unprotected_per_kwh)}</div>
        <div class="adm-kpi__sub">per kWh (ED ${esc(c.electricity_duty_percent)}% · GST ${esc(c.gst_percent)}%)</div>
      </div>
    `;
  }

  function populateFormFromBaseline(b) {
    if (!b) return;
    const c = b.charges_and_taxes || {};
    document.getElementById('qtaPerKwh').value    = c.qta_per_kwh ?? 0.5194;
    document.getElementById('fcSurcharge').value  = c.fc_surcharge_unprotected_per_kwh ?? 3.23;
    document.getElementById('edPercent').value    = c.electricity_duty_percent ?? 1.5;
    document.getElementById('gstPercent').value   = c.gst_percent ?? 18.0;
    document.getElementById('qtaSroLabel').value  = c.qta_sro || 'Operator-supplied QTA';

    const rows = [];
    (b.protected_slabs || []).forEach(s => {
      rows.push({ group: 'protected', cls: 'Protected', slab: s });
    });
    (b.unprotected_slabs || []).forEach(s => {
      rows.push({ group: 'unprotected', cls: 'Un-Protected', slab: s });
    });

    slabEditorBody.innerHTML = rows.map(r => `
      <tr data-slab-group="${esc(r.group)}" data-slab-id="${esc(r.slab.id)}">
        <td><span class="sa-badge ${r.group === 'protected' ? 'sa-badge-green' : 'sa-badge-blue'}">${esc(r.cls)}</span></td>
        <td>${esc(r.slab.label)}</td>
        <td>
          <input type="number" step="0.01" min="0.01" max="200"
                 class="adm-num-input slab-rate-input"
                 data-slab-id="${esc(r.slab.id)}"
                 value="${esc(r.slab.rate_per_kwh)}"
                 aria-label="Rate for ${esc(r.slab.label)}"/>
        </td>
        <td>
          <input type="number" step="1" min="0" max="10000"
                 class="adm-num-input slab-fixed-input"
                 data-slab-id="${esc(r.slab.id)}"
                 value="${esc(r.slab.fixed_per_kw_month)}"
                 aria-label="Fixed charge for ${esc(r.slab.label)}"/>
        </td>
      </tr>
    `).join('');
  }

  function collectDraftPayload() {
    const protected_slabs = [];
    const unprotected_slabs = [];

    slabEditorBody.querySelectorAll('tr').forEach(tr => {
      const group = tr.getAttribute('data-slab-group');
      const id    = tr.getAttribute('data-slab-id');
      const rate  = Number(tr.querySelector('.slab-rate-input')?.value);
      const fixed = Number(tr.querySelector('.slab-fixed-input')?.value);
      const entry = { id, rate_per_kwh: rate, fixed_per_kw_month: fixed };
      if (group === 'protected') protected_slabs.push(entry);
      else unprotected_slabs.push(entry);
    });

    const rawUrl = (document.getElementById('sourceUrl').value || '').trim();
    const effFrom = (document.getElementById('effFromMonth').value || '').trim();
    const effTo   = (document.getElementById('effToMonth').value || '').trim();
    const sampleMonth = (document.getElementById('sampleMonth').value || effFrom).trim();

    return {
      version_code:          (document.getElementById('versionCode').value || '').trim(),
      provider:              'LESCO',
      tariff_category:       'A-1(a)',
      effective_from_month:  effFrom,
      effective_to_month:    effTo,
      source_reference:      (document.getElementById('sourceReference').value || '').trim(),
      source_notes:          (document.getElementById('sourceNotes').value || '').trim() || null,
      source_urls:           rawUrl ? [rawUrl] : [],
      change_summary:        (document.getElementById('changeSummary').value || '').trim() || null,
      protected_slabs,
      unprotected_slabs,
      charges_and_taxes: {
        fc_surcharge_unprotected_per_kwh: Number(document.getElementById('fcSurcharge').value),
        qta_per_kwh:                      Number(document.getElementById('qtaPerKwh').value),
        qta_sro:                          (document.getElementById('qtaSroLabel').value || '').trim(),
        electricity_duty_percent:         Number(document.getElementById('edPercent').value),
        gst_percent:                      Number(document.getElementById('gstPercent').value),
      },
      supersede_overlapping: Boolean(document.getElementById('supersedeOverlapping').checked),
      sample_units:          Number(document.getElementById('sampleUnits').value || 450),
      sample_load_kw:        Number(document.getElementById('sampleLoadKw').value || 1),
      sample_billing_month:  sampleMonth || null,
      sample_protection:     document.getElementById('sampleProtection').value || 'unprotected',
    };
  }

  function renderPreview(data) {
    previewCard.classList.remove('hidden');

    const conflicts = data.conflicts || {};
    if (conflicts.has_conflict && Array.isArray(conflicts.messages) && conflicts.messages.length) {
      previewConflict.innerHTML = '<strong>Activation Conflict Check:</strong> ' +
        conflicts.messages.map(m => esc(m)).join(' ');
      previewConflict.classList.remove('hidden');
      previewBadge.textContent = 'Conflict Detected';
      previewBadge.className   = 'sa-badge sa-badge-solar';
    } else {
      previewConflict.classList.add('hidden');
      previewConflict.textContent = '';
      previewBadge.textContent = 'Ready to Activate';
      previewBadge.className   = 'sa-badge sa-badge-green';
    }

    const cur = data.current_bill;
    const prop = data.proposed_bill;
    const curVal = cur ? fmtRs(cur.total_bill) : 'Uncovered';
    const curSub = cur
      ? `${cur.effective_rate_formatted} · ${data.current_source_origin || 'baseline'} (${data.current_version_code || 'baseline'})`
      : `Month ${data.sample_billing_month} has no active schedule yet`;
    const deltaText = data.delta_pkr != null
      ? `${data.delta_pkr >= 0 ? '+' : ''}${fmtRs(data.delta_pkr)} (${data.delta_pct >= 0 ? '+' : ''}${Number(data.delta_pct || 0).toFixed(2)}%)`
      : 'New period coverage';

    previewKpis.innerHTML = `
      <div class="adm-kpi">
        <div class="adm-kpi__label">Current Active (${esc(data.sample_billing_month)})</div>
        <div class="adm-kpi__val" id="previewCurrentBill">${esc(curVal)}</div>
        <div class="adm-kpi__sub">${esc(curSub)}</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi__label">Proposed Draft (${esc(data.sample_units)} kWh)</div>
        <div class="adm-kpi__val" id="previewProposedBill">${esc(fmtRs(prop.total_bill))}</div>
        <div class="adm-kpi__sub">${esc(prop.effective_rate_formatted)} · Operator-Supplied</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi__label">Bill Difference</div>
        <div class="adm-kpi__val" id="previewDeltaBill">${esc(deltaText)}</div>
        <div class="adm-kpi__sub">Load ${esc(data.sample_load_kw)} kW · ${esc(data.sample_protection)}</div>
      </div>
    `;
  }

  function renderHistory(activeList, historyList) {
    const activeCount = Array.isArray(activeList) ? activeList.length : 0;
    activeCountEl.textContent = `${activeCount} Active`;
    activeCountEl.className   = activeCount > 0 ? 'sa-badge sa-badge-green' : 'sa-badge sa-badge-blue';

    if (!Array.isArray(historyList) || historyList.length === 0) {
      historyBody.innerHTML =
        '<tr><td colspan="6" class="text-center text-gray-400 py-4">No operator-supplied versions activated yet. Bundled official baseline applies for 2026-09..2026-11.</td></tr>';
      return;
    }

    historyBody.innerHTML = historyList.map(v => `
      <tr>
        <td class="font-mono text-xs font-semibold">${esc(v.version_code)}</td>
        <td>${esc(v.effective_from_month)} → ${esc(v.effective_to_month)}</td>
        <td>
          <span class="sa-badge ${v.status === 'active' ? 'sa-badge-green' : 'sa-badge-solar'}">
            ${esc(v.status === 'active' ? 'Active' : 'Superseded')}
          </span>
        </td>
        <td>
          <div>${esc(v.source_reference)}</div>
          ${v.change_summary ? `<div class="text-xs text-gray-400 mt-0.5">${esc(v.change_summary)}</div>` : ''}
        </td>
        <td class="text-xs">${esc(v.activated_by_email)}</td>
        <td class="text-xs font-mono">${esc((v.activated_at || '').replace('T', ' ').slice(0, 19))}</td>
      </tr>
    `).join('');
  }

  async function refreshOverview({ resetForm = false } = {}) {
    const overview = await SA.API.getAdminTariffs();
    renderBaseline(overview.bundled_baseline);
    if (resetForm) {
      populateFormFromBaseline(overview.bundled_baseline);
    }
    renderHistory(overview.active_operator_versions, overview.history);
  }

  /* ── Events ──────────────────────────────────────────────── */
  loadBaselineBtn.addEventListener('click', () => {
    clearFeedback();
    populateFormFromBaseline(bundledBaseline);
    previewCard.classList.add('hidden');
  });

  document.getElementById('effFromMonth').addEventListener('change', (e) => {
    const sm = document.getElementById('sampleMonth');
    if (sm && e.target.value) sm.value = e.target.value;
  });

  previewBtn.addEventListener('click', async () => {
    clearFeedback();
    previewBtn.disabled = true;
    const orig = previewBtn.textContent;
    previewBtn.textContent = 'Previewing…';
    try {
      const payload = collectDraftPayload();
      const res = await SA.API.previewAdminTariff(payload);
      renderPreview(res);
    } catch (err) {
      showFeedback(err.message || 'Preview validation failed.', 'error');
    } finally {
      previewBtn.disabled = false;
      previewBtn.textContent = orig;
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFeedback();
    activateBtn.disabled = true;
    const orig = activateBtn.textContent;
    activateBtn.textContent = 'Activating…';
    try {
      const payload = collectDraftPayload();
      const activated = await SA.API.activateAdminTariff(payload);
      showFeedback(
        `Activated operator-supplied tariff version '${activated.version_code}' ` +
        `for ${activated.effective_from_month}..${activated.effective_to_month}.`,
        'success'
      );
      previewCard.classList.add('hidden');
      await refreshOverview({ resetForm: false });
    } catch (err) {
      showFeedback(err.message || 'Activation failed.', 'error');
    } finally {
      activateBtn.disabled = false;
      activateBtn.textContent = orig;
    }
  });

  /* ── Bootstrap & Live Server Role Guard ──────────────────── */
  async function boot() {
    if (!SA.API.isLoggedIn()) {
      showGuard(
        'Sign In Required',
        'The Admin Panel is restricted to authenticated administrator accounts. Guest calculations remain available on the Bill Analyzer and Cost Estimate pages.',
        { showLogin: true, badge: 'Guest · Restricted' }
      );
      return;
    }

    try {
      const me = await SA.API.getUser();
      if (!me || me.role !== 'admin') {
        showGuard(
          'Admin Access Required (403)',
          'Your account has role "ordinary". Tariff management requires a server-side admin role assigned by a local operator.',
          { showLogin: false, badge: 'Role: ordinary' }
        );
        return;
      }

      await refreshOverview({ resetForm: true });
      guardSection.classList.add('hidden');
      workspace.classList.remove('hidden');
      roleBadge.textContent = `Admin · ${me.email}`;
      roleBadge.className   = 'sa-badge sa-badge-green';
    } catch (err) {
      if (err && err.status === 403) {
        showGuard(
          'Admin Access Required (403)',
          err.message || 'Admin privileges required.',
          { showLogin: false, badge: 'Forbidden (403)' }
        );
      } else if (err && err.status === 401) {
        showGuard(
          'Session Expired',
          'Please sign in again with an administrator account.',
          { showLogin: true, badge: 'Unauthenticated' }
        );
      } else {
        showGuard(
          'Unable to Load Admin Panel',
          err?.message || 'Backend API is unreachable.',
          { showLogin: false, badge: 'Unavailable' }
        );
      }
    }
  }

  boot();
})();
