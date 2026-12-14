/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — MODEL LAYER
   Single source of truth for data, constants, and calculations.
   Loaded on every page before any controller or component.
   ═══════════════════════════════════════════════════════════ */
'use strict';

window.SA = window.SA || {};

/* ════════════════════════════════════════════
   CONSTANTS
   ════════════════════════════════════════════ */
SA.CONSTANTS = Object.freeze({
  // Financial
  RATE:           50,       // Rs per kWh (WAPDA avg)
  COST_PER_KW:    185000,   // Rs per installed kW
  SOLAR_COVERAGE: 0.85,     // % of monthly bill offset by solar
  BUYBACK_RATE:   19.32,    // Rs per kWh — NEPRA DISCO buy-back rate 2024

  // Solar sizing defaults
  DEFAULT_EFFICIENCY: 0.85,
  DEFAULT_MARGIN:     1.25,
  DEFAULT_PANEL_W:    500,

  // Seasonal load variation (Jan–Dec multipliers)
  SEASONAL: [.75,.78,.88,.95,1.15,1.25,1.30,1.20,1.05,.90,.72,.68],
  MONTHS:   ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],

  // Category colours (used by charts and tables)
  CAT_COLORS: {
    cooling:       '#3b82f6',
    heating:       '#ef4444',
    kitchen:       '#22c55e',
    entertainment: '#f97316',
    lighting:      '#fbbf24',
    washing:       '#8b5cf6',
    pumping:       '#06b6d4',
    other:         '#64748b',
  },

  // Pakistani cities with Peak Sun Hours (PSH)
  CITIES: [
    { name:'Karachi',    psh:5.8, province:'Sindh'       },
    { name:'Lahore',     psh:4.6, province:'Punjab'      },
    { name:'Islamabad',  psh:4.4, province:'ICT'         },
    { name:'Rawalpindi', psh:4.4, province:'Punjab'      },
    { name:'Faisalabad', psh:4.9, province:'Punjab'      },
    { name:'Multan',     psh:5.5, province:'Punjab'      },
    { name:'Peshawar',   psh:4.8, province:'KPK'         },
    { name:'Quetta',     psh:6.1, province:'Balochistan' },
    { name:'Sukkur',     psh:6.0, province:'Sindh'       },
    { name:'Gwadar',     psh:5.9, province:'Balochistan' },
    { name:'Hyderabad',  psh:5.6, province:'Sindh'       },
    { name:'Bahawalpur',psh:5.8, province:'Punjab'      },
    { name:'Sialkot',    psh:4.5, province:'Punjab'      },
  ],

  // System size options (kW) shown in solar calculator
  SYSTEM_SIZES: [3, 5, 8, 10, 15],
});


/* ════════════════════════════════════════════
   APPLIANCE MODEL  — localStorage CRUD
   ════════════════════════════════════════════ */
SA.ApplianceModel = {
  _KEY:    'sa_appliances',
  _ID_KEY: 'sa_nextId',

  /** Load all appliances from localStorage */
  load() {
    try {
      return JSON.parse(localStorage.getItem(this._KEY) || '[]');
    } catch {
      return [];
    }
  },

  /** Persist appliances array */
  save(appliances) {
    localStorage.setItem(this._KEY, JSON.stringify(appliances));
  },

  /** Get and auto-increment next ID */
  nextId() {
    const id = parseInt(localStorage.getItem(this._ID_KEY) || '1', 10);
    localStorage.setItem(this._ID_KEY, String(id + 1));
    return id;
  },

  /** Add a new appliance; returns updated array */
  add(appliances, item) {
    const record = { id: this.nextId(), ...item };
    const updated = [...appliances, record];
    this.save(updated);
    return updated;
  },

  /** Update appliance by id; returns updated array */
  update(appliances, id, changes) {
    const updated = appliances.map(a =>
      a.id === id ? { ...a, ...changes } : a
    );
    this.save(updated);
    return updated;
  },

  /** Remove appliance by id; returns updated array */
  remove(appliances, id) {
    const updated = appliances.filter(a => a.id !== id);
    this.save(updated);
    return updated;
  },

  /** Wipe all appliances */
  clear() {
    localStorage.setItem(this._KEY, '[]');
  },
};


/* ════════════════════════════════════════════
   SOLAR MODEL  — calculation engine
   ════════════════════════════════════════════ */
SA.SolarModel = {
  /** Daily kWh for one appliance */
  applianceDaily(a) {
    return a.daily_kwh ?? ((a.qty * a.watt * a.hours) / 1000);
  },

  /** Monthly kWh for one appliance (adjusted for days/week) */
  applianceMonthly(a) {
    if (a.daily_kwh != null) return a.daily_kwh * 365 / 12;
    return this.applianceDaily(a) * (a.days / 7) * 30;
  },

  /** Sum of daily kWh across all appliances */
  dailyKwh(appliances) {
    return appliances.reduce((s, a) => s + this.applianceDaily(a), 0);
  },

  /** Sum of monthly kWh across all appliances */
  monthlyKwh(appliances) {
    return appliances.reduce((s, a) => s + this.applianceMonthly(a), 0);
  },

  /** Annual kWh estimate */
  annualKwh(appliances) {
    return this.monthlyKwh(appliances) * 12;
  },

  /**
   * Recommended system size (kW).
   * Formula: (dailyKwh × margin) / (PSH × efficiency)
   */
  systemSize(dailyKwh, psh, margin, efficiency) {
    const C = SA.CONSTANTS;
    psh        = psh        || C.DEFAULT_CITY_PSH || 5.8;
    margin     = margin     || C.DEFAULT_MARGIN;
    efficiency = efficiency || C.DEFAULT_EFFICIENCY;
    const raw  = (dailyKwh * margin) / (psh * efficiency);
    return Math.ceil(raw * 2) / 2; // round up to nearest 0.5 kW
  },

  /** Number of panels needed */
  panelCount(systemKw, panelW) {
    return Math.ceil((systemKw * 1000) / (panelW || SA.CONSTANTS.DEFAULT_PANEL_W));
  },

  /** Total system installation cost */
  systemCost(systemKw) {
    return systemKw * SA.CONSTANTS.COST_PER_KW;
  },

  /** Monthly WAPDA grid bill */
  monthlyBill(monthlyKwh) {
    return monthlyKwh * SA.CONSTANTS.RATE;
  },

  /** Monthly bill saving from solar */
  monthlySaving(monthlyKwh) {
    return this.monthlyBill(monthlyKwh) * SA.CONSTANTS.SOLAR_COVERAGE;
  },

  /** Payback period in years */
  paybackYears(systemKw, monthlyKwh) {
    const cost   = this.systemCost(systemKw);
    const saving = this.monthlySaving(monthlyKwh);
    if (!saving) return Infinity;
    return cost / (saving * 12);
  },

  /** 12-month seasonal kWh estimates */
  seasonalMonthly(dailyKwh) {
    return SA.CONSTANTS.SEASONAL.map(m => +(dailyKwh * 30 * m).toFixed(2));
  },

  /** Category → total monthly kWh breakdown */
  categoryBreakdown(appliances) {
    const cats = {};
    appliances.forEach(a => {
      const kwh = this.applianceMonthly(a);
      cats[a.cat] = (cats[a.cat] || 0) + kwh;
    });
    return cats;
  },

  /** Lookup city object by name */
  cityByName(name) {
    return SA.CONSTANTS.CITIES.find(c => c.name === name)
      || { name, psh: 5.0 };
  },

  /**
   * 12-month solar generation profile for a given system + city.
   * Also estimates consumption from seasonal load variation.
   *
   * @param {number} systemKw  - Installed system size in kW
   * @param {string|Object} city - City name string or { psh } object
   * @returns {{ generation: number[], consumption: number[], surplusMonths: boolean[] }}
   */
  monthlyGeneration(systemKw, city) {
    // Pakistan solar irradiance seasonal profile — Jan to Dec (relative to annual avg)
    // Solar peaks May–Jun (long days, clear skies), dips Dec–Jan
    const SOLAR_PROFILE = [.80, .87, .96, 1.04, 1.14, 1.18, 1.12, 1.06, .99, .90, .80, .74];

    const cityObj = typeof city === 'string'
      ? this.cityByName(city)
      : (city || { psh: 5.0 });
    const psh = cityObj.psh || 5.0;

    // Base monthly generation at average irradiance (kWh)
    const baseMon = systemKw * psh * (SA.CONSTANTS.DEFAULT_EFFICIENCY || 0.85) * 30;

    const generation  = SOLAR_PROFILE.map(m => Math.round(baseMon * m));
    // Consumption follows SEASONAL (AC-driven summer peaks mirror solar output)
    const consumption = SA.CONSTANTS.SEASONAL.map(m => Math.round(baseMon * m));
    const surplusMonths = generation.map((g, i) => g >= consumption[i]);

    return { generation, consumption, surplusMonths };
  },

  /**
   * Full net-metering financial model.
   * Compares monthly solar generation against actual household consumption,
   * calculates NEPRA buy-back income on surplus, and returns a complete
   * annual benefit + payback summary.
   *
   * @param {number} systemKw    - Installed system size in kW
   * @param {string|Object} city - City name or { psh } object
   * @param {number} monthlyKwh  - Household average monthly consumption (kWh)
   * @returns {{
   *   monthlyExport:    number[],  // Surplus kWh exported each month
   *   monthlyIncome:    number[],  // Rs earned from export each month
   *   monthlyGeneration:number[],  // kWh generated by solar each month
   *   monthlyConsumption:number[], // kWh consumed (seasonal) each month
   *   annualExportKwh:  number,
   *   annualIncomeRs:   number,
   *   annualSavingRs:   number,    // Value of self-consumed solar (avoided WAPDA bill)
   *   totalAnnualBenefit: number,  // annualIncomeRs + annualSavingRs
   *   simplePayback:    number     // Years to recover system cost with net metering
   * }}
   */
  netMetering(systemKw, city, monthlyKwh) {
    const C       = SA.CONSTANTS;
    const cityObj = typeof city === 'string' ? this.cityByName(city) : (city || { psh: 5.0 });

    // Get monthly generation profile (12 values)
    const { generation } = this.monthlyGeneration(systemKw, cityObj);

    // Scale household consumption with seasonal load variation
    const consumption = C.SEASONAL.map(m => Math.round(monthlyKwh * m));

    const monthlyExport     = [];
    const monthlyIncome     = [];
    let   annualExportKwh   = 0;
    let   annualIncomeRs    = 0;
    let   annualSelfKwh     = 0; // solar kWh consumed on-site (not exported)

    generation.forEach((gen, i) => {
      const cons        = consumption[i];
      const surplus     = Math.max(0, gen - cons);
      const selfConsumed = Math.min(gen, cons);
      const income      = surplus * C.BUYBACK_RATE;

      monthlyExport.push(Math.round(surplus));
      monthlyIncome.push(Math.round(income));
      annualExportKwh  += surplus;
      annualIncomeRs   += income;
      annualSelfKwh    += selfConsumed;
    });

    const annualSavingRs      = Math.round(annualSelfKwh    * C.RATE);
    const annualIncomeRsRound = Math.round(annualIncomeRs);
    const totalAnnualBenefit  = annualSavingRs + annualIncomeRsRound;
    const systemCost          = this.systemCost(systemKw);
    const simplePayback       = totalAnnualBenefit > 0
      ? +(systemCost / totalAnnualBenefit).toFixed(1)
      : null;

    return {
      monthlyExport,
      monthlyIncome,
      monthlyGeneration:  generation,
      monthlyConsumption: consumption,
      annualExportKwh:    Math.round(annualExportKwh),
      annualIncomeRs:     annualIncomeRsRound,
      annualSavingRs,
      totalAnnualBenefit,
      simplePayback,
    };
  },

  /** Full financial summary object */
  summary(appliances, psh, panelW) {
    const daily     = this.dailyKwh(appliances);
    const monthly   = this.monthlyKwh(appliances);
    const sysKw     = this.systemSize(daily, psh);
    const panels    = this.panelCount(sysKw, panelW);
    const cost      = this.systemCost(sysKw);
    const bill      = this.monthlyBill(monthly);
    const saving    = this.monthlySaving(monthly);
    const payback   = this.paybackYears(sysKw, monthly);
    return { daily, monthly, sysKw, panels, cost, bill, saving, payback };
  },
};


/* ════════════════════════════════════════════
   USER MODEL  — preferences (theme, city)
   ════════════════════════════════════════════ */
SA.UserModel = {
  getTheme()  { return localStorage.getItem('sa_theme')  || 'dark'; },
  setTheme(t) { localStorage.setItem('sa_theme', t); },

  getCity()   { return localStorage.getItem('sa_city')   || 'Karachi'; },
  setCity(c)  { localStorage.setItem('sa_city', c); },
};
