/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — BILL ANALYZER & BILL-HISTORY-TO-SOLAR CONTROLLER
   Simplified LESCO Residential (Sep–Nov 2026) bill verification
   with progressive disclosure (ToU >= 5 kW, Protection <= 200 kWh),
   accessible charge/source disclosures, optional Gemini scanner
   review, and session-scoped 1..12 month bill history handoff to
   Solar Calculator.

   Dependencies (load order):
     js/model.js → js/app.js → js/components/sidebar.js → js/api.js
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Sidebar.mount('#sa-sidebar-root');

(function initBillAmountEstimate() {
  const form = document.getElementById('billAmountForm');
  if (location.hash === '#billAmountEstimate') form.closest('details').open = true;
  const status = document.getElementById('amountStatus');
  const useEstimate = document.getElementById('useBillAmount');
  const submit = form.querySelector('[type="submit"]');
  const fields = ['amountProvider', 'amountMonth', 'amountPkr'].map(id => document.getElementById(id));
  let estimate;
  let revision = 0;

  form.addEventListener('input', () => {
    revision++;
    estimate = null;
    useEstimate.hidden = true;
    status.textContent = '';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const requestRevision = ++revision;
    const [provider, month, amount] = fields;
    estimate = null;
    useEstimate.hidden = true;
    submit.disabled = true;
    status.textContent = 'Estimating monthly units…';
    try {
      const result = await SA.API.estimateBillUnits({
        provider: provider.value, billing_month: month.value, amount_pkr: amount.valueAsNumber,
      });
      if (requestRevision !== revision) return;
      estimate = result;
      status.textContent = 'Estimated ' + result.low_kwh + '–' + result.high_kwh +
        ' units for this month. Fuel adjustments and arrears can shift the estimate.';
      useEstimate.hidden = false;
    } catch (error) {
      if (requestRevision === revision) status.textContent = error.message || 'Use your billed units or estimate from appliances.';
    } finally {
      submit.disabled = false;
    }
  });
  useEstimate.onclick = () => {
    if (!estimate) return;
    try {
      SA.ApplianceStore.saveBillAmountTrial(estimate);
      location.href = 'solar-calculator.html?source=bills&billAmount=1';
    } catch {
      status.textContent = 'This browser could not transfer your estimate. Try entering the estimated units in Solar Calculator.';
    }
  };
})();

(function initBillAnalyzer() {
  /* Bill Verification Form Elements */
  const form            = document.getElementById('billAnalyzerForm');
  const monthInput      = document.getElementById('billingMonthInput');
  const loadInput       = document.getElementById('sanctionedLoadInput');
  const unitsWrap       = document.getElementById('billUnitsWrap');
  const unitsInput      = document.getElementById('billUnits');
  const protWrap        = document.getElementById('protectionStatusWrap');
  const protSelect      = document.getElementById('protectionStatusSelect');
  const touFields       = document.getElementById('touScopeFields');
  const peakInput       = document.getElementById('peakUnitsInput');
  const offpeakInput    = document.getElementById('offpeakUnitsInput');
  const mdiInput        = document.getElementById('mdiKwInput');
  const filerSelect     = document.getElementById('filerStatusSelect');
  const touTotalPreview = document.getElementById('touTotalPreview');
  const actualInput     = document.getElementById('actualBillAmount');
  const providerSelect  = document.getElementById('billProvider');
  const billPanel       = document.getElementById('billEstimatePanel');
  const submitBtn       = document.getElementById('analyzeBillBtn');
  const errorBox        = document.getElementById('billFormError');

  /* Bill Result Elements */
  const emptyState      = document.getElementById('billEmptyState');
  const refusedBox      = document.getElementById('billRefusedBox');
  const resultsWrap     = document.getElementById('billResultsContainer');
  const subheading      = document.getElementById('resultSubheading');
  const slabBadge       = document.getElementById('slabBadge');
  const periodBadge     = document.getElementById('tariffPeriodBadge');
  const estEyebrowEl    = document.getElementById('estKpiEyebrow');
  const estTotalEl      = document.getElementById('estTotalDisplay');
  const estRateEl       = document.getElementById('estRateDisplay');
  const actTotalEl      = document.getElementById('actualTotalDisplay');
  const actRateEl       = document.getElementById('actualRateDisplay');
  const varianceBox     = document.getElementById('varianceCallout');
  const rowsBody        = document.getElementById('billBreakdownRows');
  const disclosureBox   = document.getElementById('tariffDisclosure');

  /* Optional Scanner Elements */
  const scanBadge       = document.getElementById('scannerStatusBadge');
  const scanConfBody    = document.getElementById('scannerConfiguredBody');
  const manualMode      = document.getElementById('manualMode');
  const scanner         = document.getElementById('billScannerSection');
  const pickers = [...document.querySelectorAll('#billScannerSection [data-picker]')];
  const scanBtn         = document.getElementById('scanBillBtn');
  const scanReview      = document.getElementById('scanReviewBanner');
  const scanNotice      = document.getElementById('scanNoticeBox');

  /* Bill History -> Solar Planning Elements */
  const historyMonthIn  = document.getElementById('historyMonthInput');
  const historyUnitsIn  = document.getElementById('historyUnitsInput');
  const addHistoryBtn   = document.getElementById('addHistoryRowBtn');
  const historyErrorBox = document.getElementById('historyErrorBox');
  const historyEmpty    = document.getElementById('historyEmptyState');
  const historyTableW   = document.getElementById('historyTableWrap');
  const historyRowsBody = document.getElementById('historyRowsBody');
  const historyBadge    = document.getElementById('historyCoverageBadge');
  const historySumBox   = document.getElementById('historySummaryBox');
  const histMeanEl      = document.getElementById('histMeanVal');
  const histPeakEl      = document.getElementById('histPeakVal');
  const histAnnualLbl   = document.getElementById('histAnnualLabel');
  const histAnnualEl    = document.getElementById('histAnnualVal');
  const histSummerWarn  = document.getElementById('histSummerWarning');
  const handoffCitySel  = document.getElementById('handoffCitySelect');
  const continueBtn     = document.getElementById('continueToSolarBtn');

  const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTH_TEXT_MAP = {
    JAN: '01', JANUARY: '01', FEB: '02', FEBRUARY: '02', MAR: '03', MARCH: '03',
    APR: '04', APRIL: '04', MAY: '05', JUN: '06', JUNE: '06',
    JUL: '07', JULY: '07', AUG: '08', AUGUST: '08', SEP: '09', SEPT: '09', SEPTEMBER: '09',
    OCT: '10', OCTOBER: '10', NOV: '11', NOVEMBER: '11', DEC: '12', DECEMBER: '12',
  };

  /* State */
  let billRevision = 0;
  let confirmedBill = null;
  let historyEntries = [];           // [{ month: 'YYYY-MM', units_kwh: number, source: 'manual'|'prefilled'|'scanned' }]
  let prefilledCurrentMonth = false; // Ensures current bill month is prefilled at most once

  function esc(val) {
    return SAApp.escHtml(val == null ? '' : String(val));
  }

  function fmtPkr(val) {
    return 'Rs. ' + Number(val).toLocaleString('en-PK', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function fmtMonthLabel(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return String(ym || '');
    const idx = parseInt(m[2], 10) - 1;
    return `${MONTH_SHORT[idx] || m[2]} ${m[1]}`;
  }

  function parseScannedMonthToYm(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const t = raw.trim().toUpperCase();
    const iso = /^(\d{4})[-/](\d{1,2})$/.exec(t);
    if (iso) {
      const y = parseInt(iso[1], 10);
      const mo = parseInt(iso[2], 10);
      if (y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12) {
        return `${y}-${String(mo).padStart(2, '0')}`;
      }
    }
    const txt = /^([A-Z]{3,9})[\s\-/]+(\d{2,4})$/.exec(t);
    if (txt && MONTH_TEXT_MAP[txt[1]]) {
      const yrRaw = parseInt(txt[2], 10);
      const y = yrRaw < 100 ? 2000 + yrRaw : yrRaw;
      if (y >= 2000 && y <= 2100) {
        return `${y}-${MONTH_TEXT_MAP[txt[1]]}`;
      }
    }
    return null;
  }

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
  }

  function showRefused(msg) {
    emptyState.classList.add('hidden');
    resultsWrap.classList.add('hidden');
    slabBadge.classList.add('hidden');
    refusedBox.innerHTML = msg;
    refusedBox.classList.remove('hidden');
  }

  function clearRefused() {
    refusedBox.innerHTML = '';
    refusedBox.classList.add('hidden');
  }

  function getParsedSanLoad() {
    const raw = (loadInput.value || '').trim();
    if (raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  }

  function isTouMode() {
    const load = getParsedSanLoad();
    return load !== null && Number.isFinite(load) && load >= 5;
  }

  function getCurrentEnteredUnits() {
    if (isTouMode()) {
      const rp = (peakInput.value || '').trim();
      const ro = (offpeakInput.value || '').trim();
      if (rp === '' && ro === '') return null;
      const p = rp === '' ? 0 : Number(rp);
      const o = ro === '' ? 0 : Number(ro);
      if (!Number.isFinite(p) || !Number.isFinite(o) || p < 0 || o < 0) return null;
      return Number((p + o).toFixed(2));
    }
    const ru = (unitsInput.value || '').trim();
    if (ru === '') return null;
    const u = Number(ru);
    return Number.isFinite(u) && u >= 0 ? Number(u.toFixed(2)) : null;
  }

  /* Progressive disclosure: show Peak/Off-Peak only when SAN LOAD >= 5 kW;
     show Protection Status only when non-ToU and units <= 200 kWh. */
  function syncConditionalFields() {
    const tou = isTouMode();
    touFields.classList.toggle('hidden', !tou);
    unitsWrap.classList.toggle('hidden', tou);

    if (tou) {
      protWrap.classList.add('hidden');
      periodBadge.textContent = providerSelect.selectedOptions[0].textContent;
      periodBadge.className = 'sa-badge sa-badge-green';
      const p = Number(peakInput.value || 0);
      const o = Number(offpeakInput.value || 0);
      if ((peakInput.value || '').trim() !== '' || (offpeakInput.value || '').trim() !== '') {
        const sum = (Number.isFinite(p) ? p : 0) + (Number.isFinite(o) ? o : 0);
        touTotalPreview.textContent = `Total monthly units: ${sum.toFixed(2).replace(/\.00$/, '')} kWh (Peak + Off-Peak).`;
      } else {
        touTotalPreview.textContent = 'Enter both Peak and Off-Peak units (enter 0 and 0 for zero-import fixed floor).';
      }
    } else {
      periodBadge.textContent = providerSelect.selectedOptions[0].textContent;
      periodBadge.className = 'sa-badge sa-badge-green';

      const u = getCurrentEnteredUnits();
      const needsProtection = u !== null && u <= 200;
      protWrap.classList.toggle('hidden', !needsProtection);
    }
  }

  loadInput.addEventListener('input', syncConditionalFields);
  unitsInput.addEventListener('input', syncConditionalFields);
  unitsInput.addEventListener('change', () => {
    const ym = (monthInput.value || '').trim();
    const u = getCurrentEnteredUnits();
    if (ym && u !== null && !isTouMode()) {
      maybePrefillCurrentMonthOnce(ym, u);
    }
  });
  peakInput.addEventListener('input', syncConditionalFields);
  offpeakInput.addEventListener('input', syncConditionalFields);
  function resetBillResult() {
    billRevision += 1;
    confirmedBill = null;
    clearError();
    clearRefused();
    resultsWrap.classList.add('hidden');
    emptyState.classList.remove('hidden');
    slabBadge.classList.add('hidden');
    subheading.textContent = '';
    const provider = providerSelect.value;
    const covered = Boolean(provider) && provider !== 'other';
    const partial = provider !== 'LESCO';
    document.getElementById('providerBillFields').classList.toggle('hidden', !covered);
    document.getElementById('otherUtilitySolarLink').classList.toggle('hidden', provider !== 'other');
    document.getElementById('billEstimateResult').classList.toggle('hidden', !manualMode.checked || !covered);
    document.getElementById('mdiRequirement').textContent = partial ? '(required)' : '(optional)';
    mdiInput.placeholder = partial ? 'Copy MDI from your bill' : 'Leave blank if at or below half your approved load';
    actualInput.parentElement.classList.toggle('hidden', partial);
    filerSelect.parentElement.classList.toggle('hidden', partial);
    document.getElementById('actualKpiCard').classList.toggle('hidden', partial);
    document.getElementById('providerCoverage').textContent = !provider ? '' : provider === 'other'
      ? 'Solar planning is available for this company.'
      : partial ? 'Energy and fixed charges only. Taxes, surcharges and adjustments are excluded.'
                : 'Bill estimate before fuel adjustment.';
    syncConditionalFields();
  }

  form.addEventListener('input', resetBillResult);
  providerSelect.addEventListener('change', resetBillResult);
  document.getElementById('billEntryMode').addEventListener('change', () => {
    scanner.classList.toggle('hidden', manualMode.checked);
    billPanel.classList.toggle('hidden', !manualMode.checked);
    document.getElementById('billEstimateResult').classList.toggle('hidden',
      !manualMode.checked || !providerSelect.value || providerSelect.value === 'other');
  });

  function renderBaseCharges(data) {
    clearRefused();
    emptyState.classList.add('hidden');
    resultsWrap.classList.remove('hidden');
    subheading.textContent = data.provider + ' · ' + fmtMonthLabel(data.billing_month);
    estEyebrowEl.textContent = 'Energy and fixed charges only';
    estTotalEl.textContent = fmtPkr(data.base_subtotal_pkr);
    estRateEl.textContent = 'Before taxes, surcharges and adjustments.';
    varianceBox.classList.add('hidden');
    rowsBody.innerHTML = data.line_items.map(item =>
      `<tr><td>${esc(item.label)}</td><td>${esc(item.basis)}</td><td>${esc(fmtPkr(item.amount))}</td></tr>`
    ).join('');
    disclosureBox.innerHTML = `<a href="${esc(data.source_url)}" target="_blank" rel="noopener noreferrer">${esc(data.provider)} residential tariff schedule</a>`;
  }

  /* Clickable named primary sources (no raw URLs shown as link text) */
  function labelForSourceUrl(url) {
    const u = String(url || '');
    if (u.includes('279')) return 'GoP S.R.O. 279(I)/2026 — Notified Applicable Uniform Tariff (Feb 2026)';
    if (u.includes('46(') || u.includes('46%20')) return 'LESCO S.R.O. 46(I)/2026 — Residential Tariff Terms & Conditions (Jan 2026)';
    if (u.includes('1501')) return 'NEPRA S.R.O. 1501(I)/2026 — Q2 CY 2026 Quarterly Tariff Adjustment (Sep 2026)';
    if (u.includes('TRF-100')) return 'NEPRA Decision TRF-100 — Tariff Rationalization (Feb 2026)';
    if (u.includes('lesco.gov.pk')) return 'LESCO Official Bill Estimator';
    return 'Official Primary Tariff Document';
  }

  function getTotalRowLabel(meta) {
    if (!meta) return 'Estimated Total';
    if (meta.coverage_status === 'operator_activated_schedule') {
      return 'Payable Within Due Date (Operator-Supplied Tariff)';
    }
    if (meta.coverage_status === 'operator_activated_subtotal') {
      return 'Operator-Supplied Protected Subtotal';
    }
    if (meta.coverage_status === 'verified_official_subtotal') {
      return 'Verified Protected Subtotal (Ex-Fuel Adjustment)';
    }
    return 'Payable Within Due Date (Ex-Fuel Adjustment)';
  }

  function renderResult(data) {
    clearRefused();
    emptyState.classList.add('hidden');
    resultsWrap.classList.remove('hidden');

    const meta      = data.tariff_meta || {};
    const isTouResp = meta.tariff_profile === 'lesco_a1b_tou_sro279_2026';
    const slabLabel = data.slab?.label || data.slab?.slab_id || 'Tariff';
    const slabRate  = Number(data.slab?.rate_per_kwh || 0).toFixed(2);
    slabBadge.textContent = isTouResp ? slabLabel : `${slabLabel} · Rs. ${slabRate}/kWh`;
    slabBadge.classList.remove('hidden');

    const unitsTxt = Number(data.units).toFixed(2).replace(/\.00$/, '');
    if (isTouResp) {
      const pTxt = Number(data.peak_units || 0).toFixed(2).replace(/\.00$/, '');
      const opTxt = Number(data.offpeak_units || 0).toFixed(2).replace(/\.00$/, '');
      subheading.textContent = `${meta.tariff_category || 'LESCO A-1(b) ToU'} · ${pTxt} Peak + ${opTxt} Off-Peak = ${unitsTxt} kWh/month.`;
    } else {
      subheading.textContent = `${meta.tariff_category || 'LESCO Residential'} · ${unitsTxt} kWh/month.`;
    }

    if (meta.effective_period) {
      periodBadge.textContent = meta.effective_period;
    }

    /* Preserve admin-supplied schedule labeling distinctly from bundled official schedule */
    if (meta.coverage_status === 'operator_activated_schedule') {
      estEyebrowEl.textContent = 'Operator-Supplied Tariff Bill';
      estRateEl.textContent    = `${data.effective_rate_formatted} · Admin-activated version ${meta.tariff_version_code || ''}`;
      periodBadge.className    = 'sa-badge sa-badge-solar';
    } else if (meta.coverage_status === 'operator_activated_subtotal') {
      estEyebrowEl.textContent = 'Operator-Supplied Protected Subtotal';
      estRateEl.textContent    = `${data.effective_rate_formatted} · Admin-activated (Protected FC-Surcharge omitted)`;
      periodBadge.className    = 'sa-badge sa-badge-solar';
    } else if (meta.coverage_status === 'verified_official_subtotal') {
      estEyebrowEl.textContent = 'Verified Protected Subtotal (Ex-Fuel Adjustment)';
      estRateEl.textContent    = `${data.effective_rate_formatted} · Protected FC-Surcharge omitted`;
      periodBadge.className    = 'sa-badge sa-badge-green';
    } else {
      estEyebrowEl.textContent = 'Estimated Bill (Ex-Fuel Adjustment)';
      estRateEl.textContent    = `${data.effective_rate_formatted} · Official LESCO notified schedule`;
      periodBadge.className    = 'sa-badge sa-badge-green';
    }
    estTotalEl.textContent = fmtPkr(data.total_bill);

    /* Optional actual bill comparison */
    if (data.actual_comparison) {
      const cmp = data.actual_comparison;
      actTotalEl.textContent = fmtPkr(cmp.actual_bill_pkr);
      actRateEl.textContent  = `${cmp.actual_rate_formatted} (from your bill)`;

      const sign = cmp.variance_pkr >= 0 ? '+' : '';
      varianceBox.innerHTML = `
        <strong>Difference vs. Your Bill:</strong>
        ${esc(sign + fmtPkr(cmp.variance_pkr))} (${esc(sign + cmp.variance_pct.toFixed(2) + '%')}).
        Differences typically come from monthly Fuel Cost Adjustment (FPA/FCA), meter rent, arrears,
        or Non-Filer Section 235 tax (on bills &ge; Rs. 25,000).
      `;
      varianceBox.classList.remove('hidden');
    } else {
      actTotalEl.textContent = 'Not entered';
      actRateEl.textContent  = 'Enter optional PKR total to compare';
      varianceBox.classList.add('hidden');
      varianceBox.innerHTML = '';
    }

    /* Itemized charge rows inside accessible disclosure */
    const items = Array.isArray(data.line_items) ? data.line_items : [];
    const itemRowsHtml = items.map(item => `
      <tr class="${item.is_subtotal ? 'ba-table__sub' : ''}">
        <td>${esc(item.label)}</td>
        <td>${esc(item.basis)}</td>
        <td>${esc(fmtPkr(item.amount))}</td>
      </tr>
    `).join('');

    const totalRowHtml = `
      <tr class="ba-table__total">
        <td>${esc(getTotalRowLabel(meta))}</td>
        <td>${esc('All-in ' + data.effective_rate_formatted)}</td>
        <td>${esc(fmtPkr(data.total_bill))}</td>
      </tr>
    `;
    rowsBody.innerHTML = itemRowsHtml + totalRowHtml;

    /* Limitations, assumptions & clickable named primary sources inside accessible disclosure */
    const assumptionsHtml = (meta.assumptions || []).map(a => `<li>${esc(a)}</li>`).join('');
    const missingHtml     = (meta.missing_adjustments || []).map(m => `<li>${esc(m)}</li>`).join('');
    const sourcesHtml     = (meta.source_urls || []).map(u => (
      `<li><a href="${esc(u)}" target="_blank" rel="noopener noreferrer" class="underline text-amber-400">${esc(labelForSourceUrl(u))}</a></li>`
    )).join('');

    disclosureBox.innerHTML = `
      <p><strong>Schedule:</strong> ${esc(meta.provider_scope || 'LESCO')} · ${esc(meta.tariff_category || 'Residential')}</p>
      ${meta.effective_interval ? `<p class="mt-1"><strong>Effective Interval:</strong> ${esc(meta.effective_interval)}</p>` : ''}
      <p class="mt-2"><strong>Not Included / Limitations:</strong></p>
      <ul>${missingHtml}</ul>
      <p class="mt-2"><strong>Calculation Assumptions:</strong></p>
      <ul>${assumptionsHtml}</ul>
      ${sourcesHtml ? `<p class="mt-2"><strong>Primary Sources:</strong></p><ul>${sourcesHtml}</ul>` : ''}
    `;
  }

  /* Prefill the current bill month into the solar history list ONCE */
  function maybePrefillCurrentMonthOnce(ym, units) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return;
    if (units === null || !Number.isFinite(units) || units < 0) return;
    const existing = historyEntries.find(entry => entry.month === ym);
    if (existing) {
      if (['prefilled', 'confirmed'].includes(existing.source) && existing.units_kwh !== units) {
        existing.source = 'prefilled';
        existing.units_kwh = Number(units.toFixed(2));
        renderHistory();
      }
      prefilledCurrentMonth = true;
      return;
    }
    if (prefilledCurrentMonth || historyEntries.length >= 12) return;
    historyEntries.push({ month: ym, units_kwh: Number(units.toFixed(2)), source: 'prefilled' });
    prefilledCurrentMonth = true;
    renderHistory();
  }

  async function runAnalysis() {
    clearError();
    clearRefused();

    const ym = (monthInput.value || '').trim();
    const currentUnits = getCurrentEnteredUnits();

    /* Prefill current month into solar planning history once if units are valid */
    if (ym && currentUnits !== null) {
      maybePrefillCurrentMonthOnce(ym, currentUnits);
    }

    /* Unsupported provider check: refuse bill estimate cleanly while permitting solar planning */
    const provider = providerSelect.value;
    const partial = provider !== 'LESCO';
    if (provider === 'other') {
      showRefused('Bill charges are available for LESCO, IESCO and K-Electric. Use your monthly units below to plan solar.');
      return;
    }

    const loadVal = getParsedSanLoad();
    if (loadVal === null) {
      showRefused(
        '<strong>Enter the approved load (kW) to check bill charges.</strong> '
        + 'Copy SAN LOAD from the top of your bill. '
        + 'If you do not have it handy, you can skip the bill check and continue to <strong>Solar Sizing</strong> below using only your monthly units and city.'
      );
      return;
    }
    if (!Number.isFinite(loadVal) || loadVal <= 0) {
      showError('Enter a valid positive SAN LOAD (kW).');
      return;
    }

    const rawActual = (actualInput.value || '').trim();
    let actualBillPkr = null;
    if (!partial && rawActual !== '') {
      actualBillPkr = Number(rawActual);
      if (!Number.isFinite(actualBillPkr) || actualBillPkr <= 0) {
        showError('Optional Payable Within Due Date must be a positive PKR amount.');
        return;
      }
    }

    const tou = loadVal >= 5;
    let units = null;
    const opts = {
      provider,
      billing_month: ym,
      sanctioned_load_kw: loadVal,
      actual_bill_pkr: actualBillPkr,
    };

    if (tou) {
      const rp = (peakInput.value || '').trim();
      const ro = (offpeakInput.value || '').trim();
      if (rp === '' || ro === '') {
        showError('Enter both Peak and Off-Peak units (enter 0 and 0 for the zero-import fixed floor).');
        return;
      }
      const pVal = Number(rp);
      const oVal = Number(ro);
      if (!Number.isFinite(pVal) || pVal < 0 || !Number.isFinite(oVal) || oVal < 0) {
        showError('Peak and Off-Peak units must be 0 or greater.');
        return;
      }
      const rm = (mdiInput.value || '').trim();
      if (partial && rm === '') {
        showError('Enter the measured demand (MDI) printed on your bill.');
        return;
      }
      const mdiVal = rm === '' ? 0 : Number(rm);
      if (!Number.isFinite(mdiVal) || mdiVal < 0) {
        showError('Measured MDI (kW) must be 0 or greater.');
        return;
      }
      units = Number((pVal + oVal).toFixed(2));
      opts.tariff_profile  = 'lesco_a1b_tou_sro279_2026';
      opts.tariff_category = 'A-1b';
      opts.peak_units      = pVal;
      opts.offpeak_units   = oVal;
      opts.mdi_kw          = mdiVal;
      opts.filer_status    = filerSelect.value;
      maybePrefillCurrentMonthOnce(ym, units);
    } else {
      const ru = (unitsInput.value || '').trim();
      if (ru === '') {
        showError('Enter your monthly units (kWh).');
        return;
      }
      units = Number(ru);
      if (!Number.isFinite(units) || units <= 0) {
        if (units === 0) {
          showRefused(
            '<strong>0 kWh single-meter bill estimate is not supported here:</strong> '
            + 'You can still record this 0 kWh month in your usage history below so solar planning reflects vacant or zero-import months accurately.'
          );
          return;
        }
        showError('Enter a valid monthly consumption greater than 0 kWh.');
        return;
      }
      opts.tariff_profile  = 'lesco_a1a_sro279_2026';
      opts.tariff_category = 'A-1a';
      opts.protection_status = units <= 200 ? protSelect.value : 'unknown';

      /* Safe handling for Lifeline or unconfirmed <= 200 kWh before backend call */
      if (units <= 200 && opts.protection_status === 'lifeline') {
        showRefused(
          '<strong>Lifeline connections are not modeled in this bill estimator:</strong> '
          + 'Lifeline residential sub-categories (&le; 100 kWh for 12 months, &le; 1 kW) have separate exemptions. '
          + 'You can still plan solar sizing below using your recorded monthly units.'
        );
        return;
      }
      if (units <= 200 && opts.protection_status === 'unknown') {
        showRefused(
          '<strong>Confirm 6-month Protection Status for &le; 200 kWh:</strong> '
          + 'Protected eligibility requires &le; 200 kWh in all of the past 6 consecutive months and cannot be guessed from one bill. '
          + 'Select <em>Protected</em> or <em>Un-Protected</em> above to estimate your bill, or continue directly to <strong>Solar Sizing</strong> below.'
        );
        return;
      }
    }

    const revision = ++billRevision;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Estimating…';
    try {
      let energyCharge;
      if (partial) {
        const base = await SA.API.calculateBaseCharges({
          provider, billing_month: ym, sanctioned_load_kw: loadVal, units,
          protection_status: opts.protection_status, peak_units: opts.peak_units,
          offpeak_units: opts.offpeak_units, mdi_kw: opts.mdi_kw,
        });
        if (revision !== billRevision) return;
        renderBaseCharges(base);
        energyCharge = base.line_items
          .filter(item => ['previous', 'energy', 'peak', 'offpeak'].includes(item.key))
          .reduce((sum, item) => sum + item.amount, 0);
      } else {
        const breakdown = await SA.API.calculateBill(units, opts);
        if (revision !== billRevision) return;
        renderResult(breakdown);
        energyCharge = breakdown.energy_charge;
      }
      confirmedBill = { provider, billing_month: ym, sanctioned_load_kw: loadVal, protection_status: opts.protection_status || 'unknown' };
      if (units > 0 && Number.isFinite(energyCharge) && energyCharge > 0) {
        confirmedBill.units_kwh = units;
        confirmedBill.energy_rate_per_unit = energyCharge / units;
      }
      const recorded = historyEntries.find(row => row.month === ym);
      if (recorded && recorded.units_kwh === units && recorded.source !== 'manual') recorded.source = 'confirmed';
      saveReviewedHistory();
    } catch (err) {
      if (revision !== billRevision) return;
      const detail = err?.message || 'Unable to estimate bill.';
      showRefused(
        `<strong>Bill estimate unavailable:</strong> ${esc(detail)} `
        + '<br/>You can still use your monthly units and city for <strong>Solar Sizing</strong> below.'
      );
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Estimate Bill';
    }
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    runAnalysis();
  });

  /* ═══════════════════════════════════════════════════════════
     OPTIONAL AI BILL SCANNER (IMP-01)
     ═══════════════════════════════════════════════════════════ */
  function showScanNotice(msg) {
    if (!scanNotice) return;
    scanNotice.textContent = msg;
    scanNotice.classList.remove('hidden');
  }

  function clearScanFeedback() {
    if (scanNotice) {
      scanNotice.textContent = '';
      scanNotice.classList.add('hidden');
    }
    if (scanReview) {
      scanReview.innerHTML = '';
      scanReview.classList.add('hidden');
    }
  }

  let billPhotoUrl;
  function clearBillPhoto() {
    const preview = document.getElementById('billPhotoPreview');
    preview.classList.add('hidden');
    preview.removeAttribute('src');
    if (billPhotoUrl) URL.revokeObjectURL(billPhotoUrl);
    billPhotoUrl = null;
  }

  const sampleBox = document.getElementById('selectedSample');
  const confirmSample = document.getElementById('confirmSample');
  const clearSample = document.getElementById('clearSample');
  let selectedFile = null;

  function resetSample() {
    selectedFile = null;
    confirmSample.checked = false;
    scanBtn.disabled = true;
    sampleBox.hidden = true;
    document.getElementById('sampleName').textContent = '';
    clearBillPhoto();
    clearScanFeedback();
  }

  clearSample.addEventListener('click', resetSample);
  confirmSample.addEventListener('change', () => {
    scanBtn.disabled = !selectedFile || !confirmSample.checked;
  });
  for (const button of pickers) {
    const input = document.getElementById(button.dataset.picker);
    button.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files[0];
      if (!file) return;
      input.value = '';
      resetSample();
      if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) {
        return showScanNotice('Choose a JPEG, PNG or PDF. Save other photo formats as JPEG first.');
      }
      if (!file.size || file.size > 5 * 1024 * 1024) {
        return showScanNotice('Choose a non-empty file up to 5 MB.');
      }
      selectedFile = file;
      sampleBox.hidden = false;
      document.getElementById('sampleName').textContent = file.name;
      if (file.type !== 'application/pdf') {
        billPhotoUrl = URL.createObjectURL(file);
        const preview = document.getElementById('billPhotoPreview');
        preview.src = billPhotoUrl;
        preview.classList.remove('hidden');
      }
    });
  }

  async function refreshScannerStatus() {
    let configured = false;
    try {
      configured = (await SA.API.getBillScannerStatus()).configured === true;
    } catch {
      // Manual entry remains available if the backend cannot be reached.
    }
    scanBadge.textContent = configured ? 'Ready' : 'Scan unavailable';
    scanBadge.className = configured ? 'sa-badge sa-badge-green' : 'sa-badge sa-badge-solar';
    scanConfBody.classList.toggle('hidden', !configured);
    if (!configured) showScanNotice('Bill scanning is unavailable. Choose Enter manually or add monthly units for solar planning.');
  }

  async function handleBillScan() {
    clearScanFeedback();
    const file = selectedFile;
    if (!file || !confirmSample.checked || scanBtn.disabled) return;
    const controls = [...pickers, confirmSample, clearSample, scanBtn];
    controls.forEach(control => { control.disabled = true; });
    const progress = document.getElementById('geminiScanProgress');
    progress.hidden = false;
    scanBtn.textContent = 'Scanning…';
    try {
      const res = await SA.API.scanBill(file, confirmSample.checked);

      const parsedYm = parseScannedMonthToYm(res.billing_month);
      const readings = new Map();
      for (const reading of res.billing_history || []) {
        const month = parseScannedMonthToYm(reading.month);
        const units = reading.units_kwh;
        if (!month || !Number.isFinite(units) || units < 0 || units > 100000) continue;
        readings.set(month, units);
      }
      if (parsedYm && Number.isFinite(res.units_kwh) && res.units_kwh >= 0 && res.units_kwh <= 100000) {
        readings.set(parsedYm, res.units_kwh);
      }
      // Preserve existing entries and fill free slots with the newest scanned months.
      for (const entry of historyEntries) readings.delete(entry.month);
      const months = [...readings.keys()].sort().reverse();
      const available = 12 - historyEntries.length;
      for (const month of months.slice(0, available)) {
        const units = readings.get(month);
        historyEntries.push({month, units_kwh: Number(units.toFixed(2)), source: 'scanned'});
      }
      if (available && months.length) renderHistory();
      const detail = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
      const chargeRows = (res.printed_charges || []).map(row => detail(row.label, fmtPkr(row.amount_pkr))).join('');
      const usageNote = months.length > available
        ? 'Some readings were skipped because the plan holds up to 12 months.'
        : '';
      scanReview.innerHTML = `<div class="ba-printed-bill">
        <h3 class="ba-panel__title">On your bill</h3>
        <p class="ba-panel__sub">${esc([res.provider, parsedYm && fmtMonthLabel(parsedYm)].filter(Boolean).join(' · '))}</p>
        <dl>
          ${detail('Payable within due date', res.actual_bill_pkr == null ? 'Could not read' : fmtPkr(res.actual_bill_pkr))}
          ${detail('Units consumed', res.units_kwh == null ? 'Could not read' : res.units_kwh + ' kWh')}
          ${res.sanctioned_load_kw == null ? '' : detail('Sanctioned load', res.sanctioned_load_kw + ' kW')}
        </dl>
        ${chargeRows ? `<details class="ba-disclosure-details"><summary class="ba-disclosure-summary">Charges printed on your bill</summary><dl class="ba-disclosure-content">${chargeRows}</dl></details>` : ''}
        <p class="ba-hint">Check the values against your bill. ${esc(usageNote)}</p>
      </div>`;
      scanReview.classList.remove('hidden');
    } catch (err) {
      showScanNotice(err instanceof TypeError ? 'Could not reach the scanner. Check your connection and try again.' : err?.message || 'The scan failed. Try again or choose Enter manually.');
    } finally {
      controls.forEach(control => { control.disabled = false; });
      scanBtn.textContent = 'Scan';
      progress.hidden = true;

    }
  }

  if (scanBtn) {
    scanBtn.addEventListener('click', handleBillScan);
  }

  /* ═══════════════════════════════════════════════════════════
     BILL HISTORY BUILDER & SOLAR PLANNING HANDOFF
     ═══════════════════════════════════════════════════════════ */
  function showHistoryError(msg) {
    historyErrorBox.textContent = msg;
    historyErrorBox.classList.remove('hidden');
  }

  function clearHistoryError() {
    historyErrorBox.textContent = '';
    historyErrorBox.classList.add('hidden');
  }

  function computeHistoryStats(entries) {
    if (!entries.length) return null;
    const sorted = [...entries].sort((a, b) => a.month.localeCompare(b.month));
    const count = sorted.length;
    const total = sorted.reduce((acc, e) => acc + Number(e.units_kwh), 0);
    const mean = total / count;
    const zeroCount = sorted.filter(e => Number(e.units_kwh) === 0).length;

    /* Check strict 12 consecutive calendar months */
    let isFullConsecutive = false;
    if (count === 12) {
      isFullConsecutive = true;
      for (let i = 1; i < 12; i++) {
        const [y1, m1] = sorted[i - 1].month.split('-').map(Number);
        const [y2, m2] = sorted[i].month.split('-').map(Number);
        if ((y2 * 12 + m2) - (y1 * 12 + m1) !== 1) {
          isFullConsecutive = false;
          break;
        }
      }
    }

    const highest = sorted.reduce((best, cur) => {
      if (!best) return cur;
      if (cur.units_kwh > best.units_kwh) return cur;
      if (cur.units_kwh === best.units_kwh && cur.month > best.month) return cur;
      return best;
    }, null);

    /* Missing Pakistan summer cooling months: May (5), Jun (6), Jul (7), Aug (8) */
    const observedCalMonths = new Set(sorted.map(e => Number(e.month.split('-')[1])));
    const summerNums = [5, 6, 7, 8];
    const missingSummer = summerNums
      .filter(m => !observedCalMonths.has(m))
      .map(m => MONTH_SHORT[m - 1]);

    return {
      sorted,
      count,
      total,
      mean,
      zeroCount,
      isFullConsecutive,
      highest,
      missingSummer,
      annualTotal: isFullConsecutive ? total : mean * 12,
    };
  }

  function renderHistory() {
    clearHistoryError();
    historyEntries.sort((a, b) => a.month.localeCompare(b.month));

    const stats = computeHistoryStats(historyEntries);
    if (!stats) {
      historyBadge.textContent = '0 of 12 months';
      historyBadge.className = 'sa-badge sa-badge-blue';
      historyEmpty.classList.remove('hidden');
      historyTableW.classList.add('hidden');
      historySumBox.classList.add('hidden');
      continueBtn.disabled = true;
      return;
    }

    historyEmpty.classList.add('hidden');
    historyTableW.classList.remove('hidden');
    historySumBox.classList.remove('hidden');

    if (stats.isFullConsecutive) {
      historyBadge.textContent = '12 of 12 consecutive months (Full Year)';
      historyBadge.className = 'sa-badge sa-badge-green';
    } else {
      historyBadge.textContent = `${stats.count} of 12 months recorded`;
      historyBadge.className = 'sa-badge sa-badge-solar';
    }

    historyRowsBody.innerHTML = stats.sorted.map(entry => {
      const sourceLabel = entry.source === 'scanned'
        ? 'Scanned (review)'
        : entry.source === 'reviewed' ? 'Reviewed scan' : (['confirmed', 'prefilled'].includes(entry.source) ? 'Current bill' : 'Manual');
      const zeroBadge = Number(entry.units_kwh) === 0
        ? ' <span class="text-xs text-amber-400">(recorded 0)</span>'
        : '';
      return `
        <tr data-month="${esc(entry.month)}">
          <td class="font-medium">${esc(fmtMonthLabel(entry.month))} <span class="text-xs text-gray-500">(${esc(entry.month)})</span></td>
          <td>
            <div class="flex items-center gap-1.5">
              <input type="number" min="0" step="0.01" value="${esc(entry.units_kwh)}"
                     class="sa-field ba-hist-edit-input" data-edit-month="${esc(entry.month)}"
                     aria-label="Units for ${esc(entry.month)}"/>
              <span class="text-xs text-gray-400">kWh</span>${zeroBadge}
            </div>
          </td>
          <td class="text-xs text-gray-400">${esc(sourceLabel)}</td>
          <td>
            <button type="button" class="ba-remove-btn" data-remove-month="${esc(entry.month)}">Remove</button>
          </td>
        </tr>
      `;
    }).join('');

    histMeanEl.textContent = `${stats.mean.toFixed(1)} kWh/mo`;
    histPeakEl.textContent = `${fmtMonthLabel(stats.highest.month)} · ${Number(stats.highest.units_kwh).toLocaleString()} kWh`;

    if (stats.isFullConsecutive) {
      histAnnualLbl.textContent = 'Measured 12-Month Annual Total';
      histAnnualEl.textContent  = `${Math.round(stats.annualTotal).toLocaleString()} kWh/yr`;
    } else {
      histAnnualLbl.textContent = `Annualized Preliminary Estimate (${stats.count} mo)`;
      histAnnualEl.textContent  = `~${Math.round(stats.annualTotal).toLocaleString()} kWh/yr`;
    }

    if (!stats.isFullConsecutive && stats.missingSummer.length > 0) {
      histSummerWarn.innerHTML =
        `<strong>Missing summer months (${esc(stats.missingSummer.join(', '))}):</strong> `
        + 'Cooling load in May–Aug is often higher than other months. Add a summer bill if available, or use the '
        + '<a href="appliances.html" class="underline font-semibold">Appliance Manager</a> if you are adding a new AC (avoid double-counting existing appliances).';
      histSummerWarn.classList.remove('hidden');
    } else {
      histSummerWarn.innerHTML = '';
      histSummerWarn.classList.add('hidden');
    }

    /* Require at least one positive month to proceed to solar sizing */
    continueBtn.disabled = stats.total <= 0;
    if (stats.total <= 0) {
      showHistoryError('All recorded months are 0 kWh. Add at least one positive usage month, or use the Appliance Manager to size a new home.');
    }
  }

  function saveReviewedHistory() {
    const entries = historyEntries.filter(row => ['manual', 'confirmed', 'reviewed'].includes(row.source));
    if (!entries.length) {
      SA.BillHistoryStore.clear();
      return;
    }
    SA.BillHistoryStore.save({
      entries, city: handoffCitySel.value, bill_details: confirmedBill,
      sizing_target: SA.BillHistoryStore.load()?.sizing_target || 'annual_average',
    });
  }

  handoffCitySel.addEventListener('change', saveReviewedHistory);

  function addHistoryRow() {
    clearHistoryError();
    const ym = (historyMonthIn.value || '').trim();
    const rawU = (historyUnitsIn.value || '').trim();

    if (!/^\d{4}-\d{2}$/.test(ym)) {
      showHistoryError('Select a valid billing month (YYYY-MM).');
      return;
    }
    if (rawU === '') {
      showHistoryError('Enter units (kWh) for this month (0 is allowed for a recorded zero-usage month).');
      return;
    }
    const u = Number(rawU);
    if (!Number.isFinite(u) || u < 0 || u > 100000) {
      showHistoryError('Units must be 0 or a positive number (up to 100,000 kWh).');
      return;
    }
    if (historyEntries.some(e => e.month === ym)) {
      showHistoryError(`${fmtMonthLabel(ym)} (${ym}) is already in your history. Edit or remove the existing row instead of adding a duplicate.`);
      return;
    }
    if (historyEntries.length >= 12) {
      showHistoryError('You can record up to 12 months. Remove an older month to add a new one.');
      return;
    }

    historyEntries.push({ month: ym, units_kwh: Number(u.toFixed(2)), source: 'manual' });
    historyUnitsIn.value = '';

    /* Step month picker back by 1 month for fast multi-month entry */
    const [yr, mo] = ym.split('-').map(Number);
    const prevMo = mo === 1 ? 12 : mo - 1;
    const prevYr = mo === 1 ? yr - 1 : yr;
    historyMonthIn.value = `${prevYr}-${String(prevMo).padStart(2, '0')}`;
    saveReviewedHistory();

    renderHistory();
  }

  addHistoryBtn.addEventListener('click', addHistoryRow);

  historyRowsBody.addEventListener('click', e => {
    const btn = e.target.closest('[data-remove-month]');
    if (!btn) return;
    const ym = btn.getAttribute('data-remove-month');
    historyEntries = historyEntries.filter(item => item.month !== ym);
    saveReviewedHistory();
    renderHistory();
  });

  historyRowsBody.addEventListener('change', e => {
    const inp = e.target.closest('[data-edit-month]');
    if (!inp) return;
    const ym = inp.getAttribute('data-edit-month');
    const val = Number(inp.value);
    if (!Number.isFinite(val) || val < 0 || val > 100000) {
      showHistoryError(`Invalid units for ${ym}. Enter 0 or a positive kWh value.`);
      renderHistory();
      return;
    }
    historyEntries = historyEntries.map(item => (
      item.month === ym ? { ...item, units_kwh: Number(val.toFixed(2)), source: 'manual' } : item
    ));
    saveReviewedHistory();
    renderHistory();
  });

  continueBtn.addEventListener('click', () => {
    clearHistoryError();
    const stats = computeHistoryStats(historyEntries);
    if (!stats || stats.total <= 0) {
      showHistoryError('Add at least one month with positive kWh units before continuing to Solar Sizing.');
      return;
    }
    const city = handoffCitySel.value || 'Lahore';
    SA.UserModel.setCity(city);
    SA.BillHistoryStore.save({
      bill_details: confirmedBill,
      entries: stats.sorted.map(e => ({ month: e.month, units_kwh: e.units_kwh })),
      city,
      sizing_target: 'annual_average',
    });
    window.location.href = 'solar-calculator.html?from=bills';
  });

  /* Reset history if signed-in/guest session changes in another tab */
  window.addEventListener('storage', e => {
    if (e.key === 'sa_token' || e.key === 'sa_user') {
      billRevision += 1;
      confirmedBill = null;
      historyEntries = [];
      prefilledCurrentMonth = false;
      renderHistory();
    }
  });

  /* Hydrate session-scoped history if user returns to edit their bills */
  (function initPage() {
    const savedCity = SA.UserModel.getCity();
    if (savedCity && Array.from(handoffCitySel.options).some(o => o.value === savedCity)) {
      handoffCitySel.value = savedCity;
    }

    const existing = SA.BillHistoryStore?.load();
    if (existing && Array.isArray(existing.entries) && existing.entries.length > 0) {
      historyEntries = existing.entries.map(e => ({
        month: e.month,
        units_kwh: Number(e.units_kwh),
        source: 'manual',
      }));
      prefilledCurrentMonth = true;
      if (existing.city && Array.from(handoffCitySel.options).some(o => o.value === existing.city)) {
        handoffCitySel.value = existing.city;
      }
    }

    resetBillResult();
    confirmedBill = existing?.bill_details || null;
    renderHistory();
    refreshScannerStatus();
  }());
}());
