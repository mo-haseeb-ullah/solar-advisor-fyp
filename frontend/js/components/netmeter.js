/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — NET METERING COMPONENT
   SA.NetMeter.render()        → 12-month breakdown table
   SA.NetMeter.renderSummary() → 4 stat cards (summary bar)

   Dependencies: js/model.js must be loaded first.
   ═══════════════════════════════════════════════════════════ */
'use strict';

window.SA = window.SA || {};

SA.NetMeter = {

  /* ──────────────────────────────────────────────────────────
     renderSummary(selector, data)
     Renders 4 stat cards: export kWh, income Rs, total
     benefit Rs/yr, and payback years (with net metering).

     data = SA.SolarModel.netMetering(systemKw, city, monthly)
  ────────────────────────────────────────────────────────── */
  renderSummary(selector, data) {
    const el = document.querySelector(selector);
    if (!el) return;

    const paybackLabel = data.simplePayback !== null
      ? `${data.simplePayback} yrs`
      : 'N/A';

    el.innerHTML = `
    <div class="sa-nm-summary">

      <!-- Annual export kWh — blue -->
      <div class="sa-nm-stat sa-nm-stat--blue">
        <p class="sa-nm-stat__label">
          <svg class="sa-nm-stat__icon" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4"/>
          </svg>
          Annual Export
        </p>
        <p class="sa-nm-stat__value">
          ${data.annualExportKwh.toLocaleString()}
          <span>kWh</span>
        </p>
        <p class="sa-nm-stat__sub">Sold back @ Rs.${SA.CONSTANTS.BUYBACK_RATE}/kWh</p>
      </div>

      <!-- Export income Rs — green -->
      <div class="sa-nm-stat sa-nm-stat--green">
        <p class="sa-nm-stat__label">
          <svg class="sa-nm-stat__icon" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2
                     m0-8V7m0 9v1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          Export Income
        </p>
        <p class="sa-nm-stat__value">
          Rs.${Math.round(data.annualIncomeRs / 1000)}K
          <span>/year</span>
        </p>
        <p class="sa-nm-stat__sub">NEPRA 2024 buy-back rate</p>
      </div>

      <!-- Total benefit Rs — solar yellow -->
      <div class="sa-nm-stat sa-nm-stat--solar">
        <p class="sa-nm-stat__label">
          <svg class="sa-nm-stat__icon" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0
                     014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42
                     3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806
                     1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42
                     3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0
                     01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438
                     3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z"/>
          </svg>
          Total Benefit
        </p>
        <p class="sa-nm-stat__value">
          Rs.${Math.round(data.totalAnnualBenefit / 1000)}K
          <span>/year</span>
        </p>
        <p class="sa-nm-stat__sub">Savings + export income</p>
      </div>

      <!-- Payback period — purple -->
      <div class="sa-nm-stat sa-nm-stat--purple">
        <p class="sa-nm-stat__label">
          <svg class="sa-nm-stat__icon" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          Payback Period
        </p>
        <p class="sa-nm-stat__value">
          ${paybackLabel}
        </p>
        <p class="sa-nm-stat__sub">With net metering</p>
      </div>

    </div>`;
  },


  /* ──────────────────────────────────────────────────────────
     render(selector, systemKw, city, monthlyKwh)
     Renders the 12-month breakdown table inside selector.
     Surplus months highlighted green, deficit amber.
     Annual totals shown in a footer row.
  ────────────────────────────────────────────────────────── */
  render(selector, systemKw, city, monthlyKwh) {
    const el = document.querySelector(selector);
    if (!el) return;

    const data   = SA.SolarModel.netMetering(systemKw, city, monthlyKwh);
    const months = SA.CONSTANTS.MONTHS;

    const totalGen  = data.monthlyGeneration.reduce((s, v) => s + v, 0);
    const totalCons = data.monthlyConsumption.reduce((s, v) => s + v, 0);

    el.innerHTML = `
    <div class="sa-nm-table-wrap">
      <table class="sa-nm-table">
        <thead>
          <tr>
            <th>Month</th>
            <th>Generated (kWh)</th>
            <th>Consumed (kWh)</th>
            <th>Exported (kWh)</th>
            <th>Income (Rs)</th>
          </tr>
        </thead>
        <tbody>
          ${months.map((m, i) => {
            const gen    = data.monthlyGeneration[i];
            const cons   = data.monthlyConsumption[i];
            const exp    = data.monthlyExport[i];
            const inc    = data.monthlyIncome[i];
            const surplus = exp > 0;
            const deficit = gen < cons;
            const rowCls  = surplus ? ' sa-nm-row-surplus' : deficit ? ' sa-nm-row-deficit' : '';
            return `
            <tr class="sa-nm-row${rowCls}">
              <td class="sa-nm-month">${m}</td>
              <td>${gen.toLocaleString()}</td>
              <td>${cons.toLocaleString()}</td>
              <td class="sa-nm-export">${surplus ? '+' + exp.toLocaleString() : '<span style="color:#475569">—</span>'}</td>
              <td class="sa-nm-income">${inc > 0 ? 'Rs.' + inc.toLocaleString() : '<span style="color:#475569">—</span>'}</td>
            </tr>`;
          }).join('')}

          <!-- Annual totals row -->
          <tr class="sa-nm-row sa-nm-row-total">
            <td class="sa-nm-month">Annual</td>
            <td>${totalGen.toLocaleString()}</td>
            <td>${totalCons.toLocaleString()}</td>
            <td class="sa-nm-export">+${data.annualExportKwh.toLocaleString()}</td>
            <td class="sa-nm-income">Rs.${data.annualIncomeRs.toLocaleString()}</td>
          </tr>
        </tbody>
      </table>
    </div>`;
  },
};
