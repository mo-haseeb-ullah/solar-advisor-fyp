/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — API SERVICE  (Phase 3)
   Central layer between the frontend and FastAPI backend.

   Usage:
     SA.API.login(email, password)  → { access_token, ... }
     SA.API.calculateBill(500)      → BillBreakdown
     SA.API.calculateSolar({...})   → SolarResult
     SA.API.isLoggedIn()            → bool
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.API = (function () {

  /* ── Config ──────────────────────────────────────────────── */
  function resolveApiBase() {
    /* Single documented runtime override (optional):
       window.SA_API_BASE = '/api'  OR  <meta name="sa-api-base" content="/api"> */
    if (typeof window !== 'undefined' && typeof window.SA_API_BASE === 'string' && window.SA_API_BASE.trim()) {
      return window.SA_API_BASE.trim().replace(/\/+$/, '');
    }
    if (typeof document !== 'undefined') {
      const meta = document.querySelector('meta[name="sa-api-base"]');
      if (meta && meta.content && meta.content.trim()) {
        return meta.content.trim().replace(/\/+$/, '');
      }
    }
    const loc = typeof window !== 'undefined' ? window.location : null;
    if (!loc || loc.protocol === 'file:') {
      return 'http://127.0.0.1:8001';
    }
    const host = (loc.hostname || '').toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
    /* Preserve standard local dev workflow (http.server on :5500 -> Uvicorn on :8001) */
    if (loc.protocol === 'http:' && isLoopback && loc.port === '5500') {
      return 'http://127.0.0.1:8001';
    }
    /* HTTPS staging/production & local reverse-proxy default: same-origin /api */
    return '/api';
  }

  const BASE = resolveApiBase();
  const TOKEN_KEY = 'sa_token';
  const USER_KEY  = 'sa_user';


  /* ── Token helpers ───────────────────────────────────────── */
  function _clearAccountScopedStorage() {
    ['sa_solar_context_v1', 'sa_bill_history_handoff_v1'].forEach(key => {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const ctx = JSON.parse(raw);
          if (ctx && ctx.owner_scope && ctx.owner_scope !== 'guest') {
            localStorage.removeItem(key);
          }
        }
      } catch (_) { /* ignore */ }
    });
    if (window.SA && SA.ApplianceStore && typeof SA.ApplianceStore.resetMemory === 'function') {
      SA.ApplianceStore.resetMemory();
    }
  }

  function saveToken(token)  { _clearAccountScopedStorage(); localStorage.setItem(TOKEN_KEY, token); }
  function getToken()        { return localStorage.getItem(TOKEN_KEY); }
  function clearToken()      { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); _clearAccountScopedStorage(); }
  function isLoggedIn()      { return !!getToken(); }

  function saveUser(user)    { localStorage.setItem(USER_KEY, JSON.stringify(user)); }
  function getCachedUser()   {
    try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; }
  }


  /* ── Core fetch wrapper ──────────────────────────────────── */
  async function request(method, path, body = null, auth = false) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth) {
      const token = getToken();
      if (!token) {
        const err = new Error('Not authenticated');
        err.status = 401;
        throw err;
      }
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401 && auth) {
      clearToken();
      window.location.href = 'login.html';
      const err = new Error('Session expired. Please log in again.');
      err.status = 401;
      throw err;
    }

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      const msg = data?.detail || `Server error ${res.status}`;
      const err = new Error(Array.isArray(msg) ? msg.map(e => e.msg).join(', ') : msg);
      err.status = res.status;
      throw err;
    }

    return data;
  }


  /* ═══════════════════════════════════════════════════════════
     AUTH
     ═══════════════════════════════════════════════════════════ */

  /* ── Send OTP (call before register) ───────────────────── */
  async function sendOTP(email, name = 'User') {
    return request('POST', '/auth/send-otp', { email, name });
  }

  async function register(name, email, password, city = 'Karachi', otp = '') {
    const data = await request('POST', '/auth/register', { name, email, password, city, otp });
    saveToken(data.access_token);
    // fetch and cache user profile
    const user = await getUser();
    saveUser(user);
    return data;
  }

  /* ── OAuth single-use handoff code exchange & explicit account link ── */
  async function exchangeOAuthCode(code) {
    const data = await request('POST', '/auth/oauth/exchange', { code });
    saveToken(data.access_token);
    const user = await getUser();
    saveUser(user);
    return { token: data, user };
  }

  async function linkOAuthAccount(linkCode, password, replaceExisting = false) {
    const data = await request(
      'POST',
      '/auth/oauth/link',
      {
        link_code: linkCode,
        password: password,
        replace_existing: Boolean(replaceExisting),
      },
      true,
    );
    saveUser(data);
    return data;
  }

  /* ── Handle OAuth handoff code from URL (call on dashboard.html load) */
  async function handleOAuthCallback() {
    const params    = new URLSearchParams(window.location.search);
    const oauthCode = params.get('oauth_code');
    const error     = params.get('error');
    if (oauthCode) {
      // Immediately strip one-time code from address bar & history
      window.history.replaceState({}, document.title, window.location.pathname);
      try {
        const result = await exchangeOAuthCode(oauthCode);
        return { status: 'ok', user: result.user };
      } catch (err) {
        clearToken();
        return { status: 'error', error: err?.message || 'OAuth sign-in exchange failed.' };
      }
    }
    if (error) {
      console.warn('[SA.API] OAuth error:', error);
    }
    return { status: 'none' };
  }

  async function login(email, password) {
    const data = await request('POST', '/auth/login/json', { email, password });
    saveToken(data.access_token);
    const user = await getUser();
    saveUser(user);
    return data;
  }

  function logout() {
    clearToken();
    window.location.href = 'login.html';
  }

  async function getUser() {
    return request('GET', '/auth/me', null, true);
  }

  async function updateProfile(name, city) {
    const data = await request('PUT', '/auth/me', { name, city }, true);
    saveUser(data);
    return data;
  }

  /* ── Account Recovery / Password Reset ─────────────────── */
  async function requestPasswordReset(email) {
    return request('POST', '/auth/forgot-password/request', { email });
  }

  async function verifyPasswordResetCode(email, code) {
    return request('POST', '/auth/forgot-password/verify', { email, code });
  }

  async function confirmPasswordReset(resetToken, newPassword) {
    return request('POST', '/auth/forgot-password/confirm', {
      reset_token:  resetToken,
      new_password: newPassword,
    });
  }


  /* ═══════════════════════════════════════════════════════════
     CALCULATORS
     ═══════════════════════════════════════════════════════════ */

  async function calculateBill(units, options = {}) {
    /* Supports calculateBill(450, true) legacy bool OR calculateBill(450, { tariff_profile, provider, ... }) */
    const opts = typeof options === 'boolean' ? { include_tv_fee: options } : (options || {});
    const payload = {
      include_tv_fee: opts.include_tv_fee !== undefined ? Boolean(opts.include_tv_fee) : true,
    };
    if (units !== undefined && units !== null && units !== '') {
      payload.units = Number(units);
    }
    if (opts.fca_per_unit !== undefined && opts.fca_per_unit !== null && opts.fca_per_unit !== '') {
      payload.fca_per_unit = Number(opts.fca_per_unit);
    }
    if (opts.actual_bill_pkr !== undefined && opts.actual_bill_pkr !== null && opts.actual_bill_pkr !== '') {
      payload.actual_bill_pkr = Number(opts.actual_bill_pkr);
    }
    if (opts.tariff_profile) {
      payload.tariff_profile = String(opts.tariff_profile);
    }
    if (opts.provider) {
      payload.provider = String(opts.provider);
    }
    if (opts.tariff_category) {
      payload.tariff_category = String(opts.tariff_category);
    }
    if (opts.billing_month) {
      payload.billing_month = String(opts.billing_month);
    }
    if (opts.sanctioned_load_kw !== undefined && opts.sanctioned_load_kw !== null && opts.sanctioned_load_kw !== '') {
      payload.sanctioned_load_kw = Number(opts.sanctioned_load_kw);
    }
    if (opts.protection_status) {
      payload.protection_status = String(opts.protection_status);
    }
    if (opts.peak_units !== undefined && opts.peak_units !== null && opts.peak_units !== '') {
      payload.peak_units = Number(opts.peak_units);
    }
    if (opts.offpeak_units !== undefined && opts.offpeak_units !== null && opts.offpeak_units !== '') {
      payload.offpeak_units = Number(opts.offpeak_units);
    }
    if (opts.mdi_kw !== undefined && opts.mdi_kw !== null && opts.mdi_kw !== '') {
      payload.mdi_kw = Number(opts.mdi_kw);
    }
    if (opts.filer_status) {
      payload.filer_status = String(opts.filer_status);
    }
    return request('POST', '/calculate/bill', payload);
  }

  function _mapAppliancesForApi(appliances = []) {
    return (appliances || []).filter(a => !(a.watt === 0 && a.usage_profile?.family === 'Electric geyser')).map(a => ({
      name:      String(a.name || 'Appliance'),
      category:  String(a.category || a.cat || 'other'),
      qty:       Number(a.qty || 1),
      watt:      Number(a.watt || 0),
      hours_day: Number(a.hours_day !== undefined ? a.hours_day : (a.hours !== undefined ? a.hours : 0)),
      days_week: Number(a.days_week !== undefined ? a.days_week : (a.days !== undefined ? a.days : 7)),
      daily_kwh: a.daily_kwh ?? null,
    }));
  }

  async function calculateSolar(city, appliances = [], manual_monthly_kwh = null, options = {}) {
    const payload = {
      city:       String(city || 'Karachi'),
      appliances: _mapAppliancesForApi(appliances),
    };
    if (manual_monthly_kwh !== null && manual_monthly_kwh !== undefined && manual_monthly_kwh !== '') {
      payload.manual_monthly_kwh = Number(manual_monthly_kwh);
    }
    if (options && typeof options === 'object') {
      if (Array.isArray(options.bill_history) && options.bill_history.length > 0) {
        payload.bill_history = options.bill_history.map(item => ({
          month: String(item.month || '').trim(),
          units_kwh: Number(item.units_kwh),
        }));
      }
      if (options.sizing_target)                   payload.sizing_target     = String(options.sizing_target);
      if (options.performance_ratio !== undefined) payload.performance_ratio = Number(options.performance_ratio);
      if (options.efficiency !== undefined)        payload.efficiency        = Number(options.efficiency);
      if (options.safety_margin !== undefined)     payload.safety_margin     = Number(options.safety_margin);
      if (options.panel_watt !== undefined)        payload.panel_watt        = Number(options.panel_watt);
      if (options.cost_per_kw !== undefined)       payload.cost_per_kw       = Number(options.cost_per_kw);
      if (options.use_demo_fallback !== undefined) payload.use_demo_fallback = Boolean(options.use_demo_fallback);
      if (options.roof_area_sqft !== undefined && options.roof_area_sqft !== null) payload.roof_area_sqft = Number(options.roof_area_sqft);
      if (options.roof_length_ft !== undefined && options.roof_length_ft !== null) payload.roof_length_ft = Number(options.roof_length_ft);
      if (options.roof_width_ft !== undefined && options.roof_width_ft !== null)   payload.roof_width_ft  = Number(options.roof_width_ft);
      if (options.roof_type)         payload.roof_type         = String(options.roof_type);
      if (options.roof_orientation)  payload.roof_orientation  = String(options.roof_orientation);
      if (options.roof_shading)      payload.roof_shading      = String(options.roof_shading);
      if (options.usable_area_ratio !== undefined && options.usable_area_ratio !== null) payload.usable_area_ratio = Number(options.usable_area_ratio);
      if (options.panel_length_mm !== undefined && options.panel_length_mm !== null)     payload.panel_length_mm   = Number(options.panel_length_mm);
      if (options.panel_width_mm !== undefined && options.panel_width_mm !== null)       payload.panel_width_mm    = Number(options.panel_width_mm);
    }
    return request('POST', '/calculate/solar', payload);
  }

  async function calculateRoof(payload) {
    return request('POST', '/calculate/roof', payload);
  }

  async function calculateCO2(input) {
    const payload = typeof input === 'object' && input !== null
      ? input
      : { monthly_kwh: Number(input) };
    return request('POST', '/calculate/co2', payload);
  }

  async function calculateNetmeter(system_kw, city, monthly_kwh) {
    return request('POST', '/calculate/netmeter', { system_kw, city, monthly_kwh });
  }

  async function calculateCost(payload) {
    const body = { ...(payload || {}) };
    if (Array.isArray(body.appliances)) {
      body.appliances = _mapAppliancesForApi(body.appliances);
    }
    return request('POST', '/calculate/cost', body);
  }

  async function calculateBattery(payload) {
    return request('POST', '/calculate/battery', payload || {});
  }

  async function calculateComparison(payload) {
    return request('POST', '/calculate/compare', payload || {});
  }

  async function calculateFull(city, appliances = [], manual_monthly_kwh = null) {
    return request('POST', '/calculate/full-report', { city, appliances, manual_monthly_kwh });
  }


  /* ═══════════════════════════════════════════════════════════
     OPTIONAL AI BILL SCANNER (IMP-01 — Ephemeral Gemini Upload)
     ═══════════════════════════════════════════════════════════ */

  async function getBillScannerStatus() {
    return request('GET', '/ai/bill-scanner/status');
  }

  async function scanBill(file, demoConfirmed) {
    const formData = new FormData();
    formData.append('file', file, 'sample.' + file.type.split('/')[1]);
    formData.append('demo_confirmed', String(demoConfirmed === true));
    const res = await fetch(`${BASE}/ai/scan-bill`, {
      method: 'POST',
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.detail || `Bill scan error (${res.status})`;
      const err = new Error(Array.isArray(msg) ? msg.map(e => e.msg).join(', ') : msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }


  /* ═══════════════════════════════════════════════════════════
     REPORTS (saved to PostgreSQL)
     ═══════════════════════════════════════════════════════════ */

  async function saveReport(reportData) {
    return request('POST', '/users/me/reports', reportData, true);
  }

  async function getReports() {
    return request('GET', '/users/me/reports', null, true);
  }

  async function getReport(id) {
    return request('GET', `/users/me/reports/${id}`, null, true);
  }

  async function downloadReportPdf(id) {
    const token = getToken();
    if (!token) {
      const err = new Error('Not authenticated');
      err.status = 401;
      throw err;
    }
    const res = await fetch(`${BASE}/users/me/reports/${id}/pdf`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      clearToken();
      const err = new Error('Session expired. Please sign in again.');
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const msg = data?.detail || `PDF export failed (${res.status})`;
      const err = new Error(Array.isArray(msg) ? msg.map(e => e.msg).join(', ') : msg);
      err.status = res.status;
      throw err;
    }
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || '';
    const match = disp.match(/filename="?([^";]+)"?/i);
    const filename = match ? match[1] : `solar-advisor-report-${id}.pdf`;
    return { blob, filename };
  }

  async function deleteReport(id) {
    return request('DELETE', `/users/me/reports/${id}`, null, true);
  }


  /* ═══════════════════════════════════════════════════════════
     APPLIANCES (saved to backend DB when signed in)
     ═══════════════════════════════════════════════════════════ */

  async function getAppliances() {
    return request('GET', '/users/me/appliances', null, true);
  }

  async function addAppliance(data) {
    return request('POST', '/users/me/appliances', data, true);
  }

  async function updateAppliance(id, data) {
    return request('PUT', `/users/me/appliances/${id}`, data, true);
  }

  async function deleteAppliance(id) {
    return request('DELETE', `/users/me/appliances/${id}`, null, true);
  }

  async function clearAppliances() {
    return request('DELETE', '/users/me/appliances', null, true);
  }


  /* ═══════════════════════════════════════════════════════════
     ADMIN PANEL — LESCO A-1(a) TARIFF VERSIONING (IMP-02)
     Server enforces admin role (401/403).
     ═══════════════════════════════════════════════════════════ */

  async function getAdminTariffs() {
    return request('GET', '/admin/tariffs/lesco-a1a', null, true);
  }

  async function previewAdminTariff(draft) {
    return request('POST', '/admin/tariffs/lesco-a1a/preview', draft, true);
  }

  async function activateAdminTariff(draft) {
    return request('POST', '/admin/tariffs/lesco-a1a/activate', draft, true);
  }


  /* ── Public API ──────────────────────────────────────────── */
  return {
    /* auth */
    sendOTP, register, login, logout, getUser, updateProfile,
    requestPasswordReset, verifyPasswordResetCode, confirmPasswordReset,
    exchangeOAuthCode, linkOAuthAccount,
    getCachedUser, isLoggedIn, getToken, clearToken, handleOAuthCallback,
    /* calculators */
    calculateBaseCharges: payload => request('POST', '/calculate/bill/base-charges', payload),
    estimateBillUnits: data => request("POST", "/calculate/bill/estimate-units", data),
    calculateBill, calculateSolar, calculateRoof, calculateCO2,
    calculateNetmeter, calculateCost,
    installationPrice: payload => request('POST', '/calculate/cost/installation', payload),
    marketCatalogue: kind => request('GET', '/calculate/catalogue/' + encodeURIComponent(kind)),
    calculateBattery, calculateComparison, calculateFull,
    /* optional AI bill scanner */
    getBillScannerStatus, scanBill,
    /* data */
    saveReport, getReports, getReport, downloadReportPdf, deleteReport,
    getAppliances, addAppliance, updateAppliance, deleteAppliance, clearAppliances,
    /* admin */
    getAdminTariffs, previewAdminTariff, activateAdminTariff,
    /* config */
    BASE, resolveApiBase,
  };

})();


/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SHARED APPLIANCE STORE (FR_02 / UC-03)
   Single source of truth for resolving appliances across
   Appliances, Dashboard, Solar Calculator, Battery Planner,
   and Cost Estimate:
     - Signed-in users: server /users/me/appliances only (never
       silently merged with or fallen back to guest localStorage)
     - Guests: browser-local SA.ApplianceModel (sa_appliances)
   Protects against stale async responses and cross-account
   list reuse on sign-out or account switch.
   ═══════════════════════════════════════════════════════════ */
SA.ApplianceStore = (function () {
  const HANDOFF_KEY = 'sa_solar_context_v1';
  let _loadSeq = 0;

  function isSignedIn() {
    return Boolean(window.SA && SA.API && SA.API.isLoggedIn());
  }

  function getSessionKey() {
    if (!isSignedIn()) return 'guest';
    return `token:${SA.API.getToken() || ''}`;
  }

  function getOwnerScope() {
    if (!isSignedIn()) return 'guest';
    const u = SA.API.getCachedUser();
    if (u && u.id !== undefined && u.id !== null) return `user:${u.id}`;
    if (u && u.email) return `user:${String(u.email).toLowerCase()}`;
    return 'user:signed_in';
  }

  function resetMemory() {
    _loadSeq += 1;
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cat = String(raw.category !== undefined ? raw.category : (raw.cat !== undefined ? raw.cat : 'other'))
      .trim().toLowerCase() || 'other';
    const qtyNum = parseInt(raw.qty, 10);
    const qty = Number.isFinite(qtyNum) && qtyNum >= 1 ? qtyNum : 1;
    const wattNum = Number(raw.watt);
    const watt = Number.isFinite(wattNum) && wattNum > 0 ? wattNum : 0;
    const hoursRaw = raw.hours_day !== undefined ? raw.hours_day : (raw.hours !== undefined ? raw.hours : 0);
    const hoursNum = Number(hoursRaw);
    const hours = Number.isFinite(hoursNum) && hoursNum > 0 ? hoursNum : 0;
    const daysRaw = raw.days_week !== undefined ? raw.days_week : (raw.days !== undefined ? raw.days : 7);
    const daysNum = Number(daysRaw);
    const days = Number.isFinite(daysNum) && daysNum > 0 && daysNum <= 7 ? daysNum : 7;
    const name = String(raw.name || 'Appliance').trim() || 'Appliance';
    return {
      id: raw.id,
      name,
      cat,
      category: cat,
      qty,
      watt,
      hours,
      hours_day: hours,
      days,
      days_week: days,
      created_at: raw.created_at || null,
      usage_profile: raw.usage_profile || null,
      daily_kwh: raw.usage_profile ? (raw.usage_profile.daily_plan ?? (raw.usage_profile.daily_low + raw.usage_profile.daily_high) / 2) : (raw.daily_kwh ?? null),
    };
  }

  function toApiPayload(item) {
    const n = normalize(item);
    return {
      name: n.name,
      category: n.category,
      qty: n.qty,
      watt: n.watt,
      hours_day: n.hours_day,
      days_week: n.days_week,
      usage_profile: n.usage_profile,
      daily_kwh: n.daily_kwh,
    };
  }

  function _loadGuestList() {
    const raw = (window.SA && SA.ApplianceModel) ? SA.ApplianceModel.load() : [];
    return (Array.isArray(raw) ? raw : []).map(normalize).filter(Boolean);
  }

  async function load() {
    const seq = ++_loadSeq;
    const scope = getSessionKey();
    if (scope === 'guest') {
      return {
        mode: 'guest',
        appliances: _loadGuestList(),
        error: null,
        status: null,
        stale: false,
      };
    }

    try {
      const serverList = await SA.API.getAppliances();
      if (seq !== _loadSeq || scope !== getSessionKey()) {
        return { mode: 'account', appliances: [], error: null, status: null, stale: true };
      }
      const normalized = (Array.isArray(serverList) ? serverList : []).map(normalize).filter(Boolean);
      return {
        mode: 'account',
        appliances: normalized,
        error: null,
        status: 200,
        stale: false,
      };
    } catch (err) {
      if (seq !== _loadSeq || scope !== getSessionKey()) {
        return { mode: 'account', appliances: [], error: null, status: null, stale: true };
      }
      return {
        mode: 'account',
        appliances: [],
        error: err?.message || 'Unable to load your saved appliances from the server.',
        status: err?.status || 0,
        stale: false,
      };
    }
  }

  async function add(item) {
    const scope = getSessionKey();
    if (scope === 'guest') {
      const n = normalize(item);
      const record = normalize({
        id: SA.ApplianceModel.nextId(),
        name: n.name,
        cat: n.category,
        qty: n.qty,
        watt: n.watt,
        hours: n.hours_day,
        days: n.days_week,
        usage_profile: n.usage_profile,
      });
      const current = _loadGuestList();
      SA.ApplianceModel.save([...current, record]);
      return { mode: 'guest', item: record, stale: false };
    }

    const created = await SA.API.addAppliance(toApiPayload(item));
    if (scope !== getSessionKey()) {
      return { mode: 'account', item: null, stale: true };
    }
    return { mode: 'account', item: normalize(created), stale: false };
  }

  async function update(id, item) {
    const scope = getSessionKey();
    if (scope === 'guest') {
      const n = normalize(item);
      const current = _loadGuestList();
      let updatedItem = null;
      const next = current.map(a => {
        if (String(a.id) === String(id)) {
          updatedItem = normalize({ ...a, ...n, id: a.id });
          return updatedItem;
        }
        return a;
      });
      SA.ApplianceModel.save(next);
      return { mode: 'guest', item: updatedItem, stale: false };
    }

    const updated = await SA.API.updateAppliance(id, toApiPayload(item));
    if (scope !== getSessionKey()) {
      return { mode: 'account', item: null, stale: true };
    }
    return { mode: 'account', item: normalize(updated), stale: false };
  }

  async function remove(id) {
    const scope = getSessionKey();
    if (scope === 'guest') {
      const current = _loadGuestList();
      SA.ApplianceModel.save(current.filter(a => String(a.id) !== String(id)));
      return { mode: 'guest', stale: false };
    }

    await SA.API.deleteAppliance(id);
    if (scope !== getSessionKey()) {
      return { mode: 'account', stale: true };
    }
    return { mode: 'account', stale: false };
  }

  async function clearAll() {
    const scope = getSessionKey();
    if (scope === 'guest') {
      SA.ApplianceModel.clear();
      return { mode: 'guest', stale: false };
    }

    await SA.API.clearAppliances();
    if (scope !== getSessionKey()) {
      return { mode: 'account', stale: true };
    }
    return { mode: 'account', stale: false };
  }

  function buildSolarPlan(result, inputs, history, usingBills) {
    const roof = result.roof_feasibility;
    return {
      ...inputs,
      market_panel: inputs.panel_dimensions?.panel_length_mm ? inputs.market_panel : result.reference_panel_price || null,
      appliances: inputs.appliances.map(toApiPayload),
      monthly_kwh: result.monthly_kwh,
      manual_monthly_kwh: usingBills ? result.monthly_kwh : inputs.manual_monthly_kwh,
      source_history_saved_at: history?.saved_at ?? null,
      bill_history_saved_at: usingBills ? history.saved_at : null,
      feasible_panels: roof?.feasible_panels ?? result.panel_count,
      annual_generation_kwh: roof?.feasible_annual_yield_kwh ?? result.annual_yield_kwh,
      required_panels: result.panel_count,
      max_panels_fit: roof?.max_panels_fit ?? null,
      installed_dc_kwp: roof?.feasible_dc_kwp ?? result.installed_dc_kwp,
      is_roof_constrained: Boolean(roof?.is_roof_constrained),
      saved_at: new Date().toISOString(),
    };
  }

  async function sizeUsagePlanWithResult(source, settings, bills, appliances) {
    const usingBills = source === 'bills';
    const city = usingBills && bills.saved_at !== settings?.source_history_saved_at ?
      bills.city || settings?.city || SA.UserModel.getCity() :
      settings?.city || bills?.city || SA.UserModel.getCity();
    const site = settings?.city === city ? settings : null;
    const inputs = {
      city, usage_source: source, panel_watt: settings?.panel_watt || 585,
      performance_ratio: settings?.performance_ratio || 0.76, safety_margin: settings?.safety_margin || 1,
      panel_dimensions: settings?.panel_dimensions || {}, roof_options: site?.roof_options || {},
      market_panel: settings?.market_panel || null,
      roof_input_mode: site?.roof_input_mode,
      sizing_target: usingBills ? bills.sizing_target : 'annual_average',
      appliances: usingBills ? [] : appliances, manual_monthly_kwh: null,
      trial_usage: false, use_demo_fallback: false,
    };
    const solar = await SA.API.calculateSolar(city, inputs.appliances, null, {
      panel_watt: inputs.panel_watt, performance_ratio: inputs.performance_ratio, safety_margin: inputs.safety_margin,
      bill_history: usingBills ? bills.entries : null, sizing_target: inputs.sizing_target,
      ...inputs.panel_dimensions, ...inputs.roof_options,
    });
    const plan = buildSolarPlan(solar, inputs, bills, usingBills);
    if (usingBills) plan.bill_history = bills.entries;
    return {plan, solar};
  }

  async function sizeUsagePlan(source, settings, bills, appliances) {
    return (await sizeUsagePlanWithResult(source, settings, bills, appliances)).plan;
  }

  function saveSolarHandoff(ctx) {
    try {
      localStorage.setItem(HANDOFF_KEY, JSON.stringify({
        ...(ctx || {}),
        owner_scope: getOwnerScope(),
      }));
    } catch (_) { /* ignore storage quota errors */ }
  }

  function loadSolarSettings() {
    try {
      const raw = localStorage.getItem(HANDOFF_KEY);
      if (!raw) return null;
      const ctx = JSON.parse(raw);
      if (!ctx || typeof ctx !== 'object') return null;
      const expected = getOwnerScope();
      if (ctx.owner_scope) {
        return ctx.owner_scope === expected ? ctx : null;
      }
      // Legacy untagged handoff only applies in guest mode
      return expected === 'guest' ? ctx : null;
    } catch (_) {
      return null;
    }
  }

  function loadSolarHandoff() {
    const plan = loadSolarSettings();
    if (plan?.bill_history_saved_at) {
      const history = SA.BillHistoryStore.load();
      if (history?.saved_at !== plan.bill_history_saved_at) return null;
      plan.bill_history = history.entries;
    }
    return plan;
  }

  return {
    isSignedIn,
    getSessionKey,
    getOwnerScope,
    getPlanningGoal() {
      return localStorage.getItem('sa_planning_goal:' + getOwnerScope()) || '';
    },
    setPlanningGoal(goal) {
      if (['on-grid', 'hybrid', 'off-grid'].includes(goal)) {
        localStorage.setItem('sa_planning_goal:' + getOwnerScope(), goal);
        document.documentElement.dataset.planningGoal = goal;
      }
    },
    resetMemory,
    normalize,
    toApiPayload,
    load,
    add,
    update,
    remove,
    clearAll,
    clearSolarHandoff() { localStorage.removeItem(HANDOFF_KEY); },
    mountingForRoof(roofType) {
      return ({
        terrace_rows: 'basic',
        raised_canopy: 'premium',
        flush_slope: 'anodized',
      })[roofType] || null;
    },
    saveBillAmountTrial(estimate) {
      sessionStorage.setItem('sa_bill_amount_trial:' + getOwnerScope(), JSON.stringify(estimate));
    },
    loadBillAmountTrial() {
      try {
        const estimate = JSON.parse(sessionStorage.getItem('sa_bill_amount_trial:' + getOwnerScope()));
        if (estimate && Number.isInteger(estimate.low_kwh) && Number.isInteger(estimate.high_kwh) &&
            estimate.low_kwh > 0 && estimate.high_kwh >= estimate.low_kwh) return estimate;
      } catch {}
      return null;
    },
    buildSolarPlan,
    sizeUsagePlan,
    sizeUsagePlanWithResult,
    loadSolarSettings,
    saveSolarHandoff,
    loadSolarHandoff,
    sizingContext() {
      const bills = SA.BillHistoryStore.load();
      const last = loadSolarSettings();
      let previous = last;
      if (last && bills && (last.source_history_saved_at || last.bill_history_saved_at) !== bills.saved_at) {
        const city = bills.city || last.city;
        previous = {city, panel_watt: last.panel_watt, panel_dimensions: last.panel_dimensions,
          market_panel: last.market_panel, performance_ratio: last.performance_ratio, safety_margin: last.safety_margin,
          roof_options: city === last.city ? last.roof_options : {}, roof_input_mode: city === last.city ? last.roof_input_mode : null};
      }
      return { bills, previous, city: previous?.city || bills?.city || SA.UserModel.getCity() };
    },
  };
})();


/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SESSION-SCOPED BILL HISTORY HANDOFF STORE
   Transfers dated monthly kWh history + city from Bill Analyzer
   to Solar Calculator, strictly scoped to the active guest or
   signed-in session so account/guest switches never leak stale
   entries.
   ═══════════════════════════════════════════════════════════ */
SA.BillHistoryStore = (function () {
  const KEY = 'sa_bill_history_handoff_v1';

  function _scope() {
    return {
      owner_scope: SA.ApplianceStore.getOwnerScope(),
      session_key: SA.ApplianceStore.getSessionKey(),
    };
  }

  function save(payload) {
    try {
      const sc = _scope();
      const entries = Array.isArray(payload?.entries)
        ? payload.entries
            .map(e => ({
              month: String(e.month || '').trim(),
              units_kwh: Number(e.units_kwh),
            }))
            .filter(e => /^\d{4}-\d{2}$/.test(e.month) && Number.isFinite(e.units_kwh) && e.units_kwh >= 0)
        : [];
      localStorage.setItem(KEY, JSON.stringify({
        entries,
        bill_details: payload?.bill_details || null,
        city: payload?.city ? String(payload.city) : null,
        sizing_target: payload?.sizing_target === 'peak_month' ? 'peak_month' : 'annual_average',
        saved_at: new Date().toISOString(),
        owner_scope: sc.owner_scope,
        session_key: sc.session_key,
      }));
    } catch (_) { /* ignore storage quota errors */ }
  }

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const ctx = JSON.parse(raw);
      if (!ctx || typeof ctx !== 'object') return null;
      const sc = _scope();
      if (ctx.owner_scope !== sc.owner_scope || ctx.session_key !== sc.session_key) {
        return null;
      }
      if (!Array.isArray(ctx.entries) || ctx.entries.length === 0) {
        return null;
      }
      return ctx;
    } catch (_) {
      return null;
    }
  }

  function clear() {
    try {
      localStorage.removeItem(KEY);
    } catch (_) { /* ignore */ }
  }

  return { save, load, clear };
})();
