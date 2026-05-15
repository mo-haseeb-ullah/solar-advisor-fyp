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
  const BASE = 'http://127.0.0.1:8001';   // ← change port if you restart on a different one
  const TOKEN_KEY = 'sa_token';
  const USER_KEY  = 'sa_user';


  /* ── Token helpers ───────────────────────────────────────── */
  function saveToken(token)  { localStorage.setItem(TOKEN_KEY, token); }
  function getToken()        { return localStorage.getItem(TOKEN_KEY); }
  function clearToken()      { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); }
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
      if (!token) throw new Error('Not authenticated');
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401) {
      clearToken();
      window.location.href = 'login.html';
      throw new Error('Session expired. Please log in again.');
    }

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      const msg = data?.detail || `Server error ${res.status}`;
      throw new Error(Array.isArray(msg) ? msg.map(e => e.msg).join(', ') : msg);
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

  /* ── Handle OAuth token from URL (call on dashboard.html load) */
  function handleOAuthCallback() {
    const params = new URLSearchParams(window.location.search);
    const token  = params.get('token');
    const error  = params.get('error');
    if (token) {
      saveToken(token);
      // strip token from URL bar (clean look)
      window.history.replaceState({}, document.title, window.location.pathname);
      // fetch + cache user async
      getUser().then(u => saveUser(u)).catch(() => {});
      return true;
    }
    if (error) {
      console.warn('[SA.API] OAuth error:', error);
    }
    return false;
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


  /* ═══════════════════════════════════════════════════════════
     CALCULATORS
     ═══════════════════════════════════════════════════════════ */

  async function calculateBill(monthly_kwh, include_tv_fee = true) {
    return request('POST', '/calculate/bill', { monthly_kwh, include_tv_fee });
  }

  async function calculateSolar(city, appliances = [], manual_monthly_kwh = null) {
    return request('POST', '/calculate/solar', { city, appliances, manual_monthly_kwh });
  }

  async function calculateCO2(monthly_kwh) {
    return request('POST', '/calculate/co2', { monthly_kwh });
  }

  async function calculateNetmeter(system_kw, city, monthly_kwh) {
    return request('POST', '/calculate/netmeter', { system_kw, city, monthly_kwh });
  }

  async function calculateFull(city, appliances = [], manual_monthly_kwh = null) {
    return request('POST', '/calculate/full-report', { city, appliances, manual_monthly_kwh });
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

  async function deleteReport(id) {
    return request('DELETE', `/users/me/reports/${id}`, null, true);
  }


  /* ═══════════════════════════════════════════════════════════
     APPLIANCES (saved to PostgreSQL)
     ═══════════════════════════════════════════════════════════ */

  async function getAppliances() {
    return request('GET', '/users/me/appliances', null, true);
  }

  async function addAppliance(data) {
    return request('POST', '/users/me/appliances', data, true);
  }

  async function deleteAppliance(id) {
    return request('DELETE', `/users/me/appliances/${id}`, null, true);
  }


  /* ── Public API ──────────────────────────────────────────── */
  return {
    /* auth */
    sendOTP, register, login, logout, getUser, updateProfile,
    getCachedUser, isLoggedIn, handleOAuthCallback,
    /* calculators */
    calculateBill, calculateSolar, calculateCO2,
    calculateNetmeter, calculateFull,
    /* data */
    saveReport, getReports, deleteReport,
    getAppliances, addAppliance, deleteAppliance,
    /* config */
    BASE,
  };

})();
