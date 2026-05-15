/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — SETTINGS CONTROLLER
   Handles profile editing, theme preference, data overview,
   and account management via SA.API.

   Dependencies (load order):
     js/model.js → js/app.js → js/components/sidebar.js → js/api.js
   ═══════════════════════════════════════════════════════════ */
'use strict';

/* ── Auth guard ──────────────────────────────────────────────── */
(function authGuard() {
  if (typeof SA !== 'undefined' && SA.API && !SA.API.isLoggedIn()) {
    window.location.href = 'login.html';
  }
}());

/* ── Mount sidebar ───────────────────────────────────────────── */
SA.Sidebar.mount('#sa-sidebar-root');

/* ── Toast helper ────────────────────────────────────────────── */
function showToast(msg, type = 'success') {
  const t = document.getElementById('settings-toast');
  if (!t) return;
  t.textContent   = msg;
  t.className     = `show ${type}`;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = ''; }, 3200);
}

/* ── City dropdown ───────────────────────────────────────────── */
function populateCityDropdown(selectedCity) {
  const sel = document.getElementById('fieldCity');
  if (!sel) return;
  const cities = SA.CONSTANTS.CITIES;
  sel.innerHTML = cities.map(c =>
    `<option value="${c.name}"${c.name === selectedCity ? ' selected' : ''}>${c.name} (${c.province} · ${c.psh} PSH)</option>`
  ).join('');
}

/* ── Populate form from cached/live user data ─────────────────── */
async function populateForm() {
  /* Start with cached data so the form loads instantly */
  let user = SA.API.getCachedUser();

  /* Then refresh from the server in the background */
  try {
    user = await SA.API.getUser();
  } catch {
    /* Use cache if offline / request fails */
  }

  if (!user) return;

  /* Avatar + name row */
  const name     = user.name  || 'User';
  const city     = user.city  || 'Karachi';
  const email    = user.email || '—';
  const initials = name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'U';

  const avatarEl = document.getElementById('settingsAvatar');
  const nameEl   = document.getElementById('avatarName');
  const emailEl  = document.getElementById('avatarEmail');
  if (avatarEl) avatarEl.textContent = initials;
  if (nameEl)   nameEl.textContent   = name;
  if (emailEl)  emailEl.textContent  = email;

  /* Inputs */
  const fieldName  = document.getElementById('fieldName');
  const fieldEmail = document.getElementById('fieldEmail');
  if (fieldName)  fieldName.value  = name;
  if (fieldEmail) fieldEmail.value = email;

  /* City select */
  populateCityDropdown(city);

  /* Default city label in Preferences */
  const cityLabel = document.getElementById('defaultCityLabel');
  if (cityLabel) cityLabel.textContent = city;

  /* Account section */
  const memberSince = document.getElementById('memberSince');
  const userIdEl    = document.getElementById('userId');
  if (memberSince && user.created_at) {
    memberSince.textContent = new Date(user.created_at).toLocaleDateString('en-PK', {
      year: 'numeric', month: 'short', day: 'numeric'
    });
  }
  if (userIdEl && user.id) {
    userIdEl.textContent = `#${user.id}`;
  }
}

/* Update default city label live as the select changes */
function onCityChange() {
  const sel      = document.getElementById('fieldCity');
  const cityLabel = document.getElementById('defaultCityLabel');
  if (sel && cityLabel) cityLabel.textContent = sel.value;
}

/* ── Theme toggle ─────────────────────────────────────────────── */
function syncThemeToggle() {
  const isDark = document.documentElement.classList.contains('dark');
  const tgl    = document.getElementById('themeTgl');
  if (tgl) tgl.checked = isDark;
}

function handleThemeToggle(checked) {
  /* Reuse the existing SAApp theme logic */
  if (checked) {
    document.documentElement.classList.add('dark');
    localStorage.setItem('sa_theme', 'dark');
  } else {
    document.documentElement.classList.remove('dark');
    localStorage.setItem('sa_theme', 'light');
  }
  SAApp._syncThemeIcons();
}

/* ── Save profile ─────────────────────────────────────────────── */
async function saveProfile() {
  const btn   = document.getElementById('saveProfileBtn');
  const name  = document.getElementById('fieldName')?.value.trim();
  const city  = document.getElementById('fieldCity')?.value;

  if (!name) { showToast('❌ Name cannot be empty', 'error'); return; }
  if (!city) { showToast('❌ Please select a city',  'error'); return; }

  /* Button loading state */
  const original = btn.innerHTML;
  btn.disabled   = true;
  btn.textContent = 'Saving…';

  try {
    await SA.API.updateProfile(name, city);

    /* Refresh avatar and city label */
    const initials = name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'U';
    const avatarEl  = document.getElementById('settingsAvatar');
    const nameEl    = document.getElementById('avatarName');
    const cityLabel = document.getElementById('defaultCityLabel');
    if (avatarEl) avatarEl.textContent  = initials;
    if (nameEl)   nameEl.textContent    = name;
    if (cityLabel) cityLabel.textContent = city;

    showToast('✅ Profile saved successfully!', 'success');
  } catch (err) {
    showToast('❌ ' + (err.message || 'Failed to save profile'), 'error');
  } finally {
    btn.disabled  = false;
    btn.innerHTML = original;
  }
}
window.saveProfile = saveProfile;

/* ── Load data stats ─────────────────────────────────────────── */
async function loadDataStats() {
  const container = document.getElementById('dataStats');
  if (!container) return;

  /* Local appliances — from localStorage */
  const localAppliances = SA.ApplianceModel.load();

  /* Saved reports — from the API */
  let reports   = [];
  let reportsOk = true;
  try {
    reports = await SA.API.getReports();
  } catch {
    reportsOk = false;
  }

  const reportCount = Array.isArray(reports) ? reports.length : 0;
  const lastReport  = reportCount > 0 ? reports[0] : null;

  container.innerHTML = `
    <div class="stat-row">
      <span class="text-xs text-gray-400">Appliances (local)</span>
      <span class="text-xs font-semibold text-white">${localAppliances.length}</span>
    </div>
    <div class="stat-row">
      <span class="text-xs text-gray-400">Saved reports</span>
      <span class="text-xs font-semibold ${reportsOk ? 'text-solar-400' : 'text-gray-500'}">${reportsOk ? reportCount : 'Unavailable'}</span>
    </div>
    ${lastReport ? `
    <div class="stat-row">
      <span class="text-xs text-gray-400">Last report</span>
      <span class="text-xs text-white">${new Date(lastReport.created_at).toLocaleDateString('en-PK', { month:'short', day:'numeric', year:'numeric' })}</span>
    </div>` : ''}
    <div class="stat-row">
      <span class="text-xs text-gray-400">Storage</span>
      <span class="text-xs text-green-400">Local + Cloud</span>
    </div>`;
}

/* ── Clear local data ─────────────────────────────────────────── */
function clearLocalData() {
  const count = SA.ApplianceModel.load().length;
  if (count === 0) { showToast('No local appliance data to clear', 'success'); return; }

  if (!confirm(`Remove all ${count} appliance(s) from this device? Cloud reports are NOT affected.`)) return;

  SA.ApplianceModel.save([]);
  localStorage.removeItem('sa_nextId');
  showToast(`✅ Cleared ${count} appliance(s) from local storage`, 'success');
  loadDataStats(); /* refresh counts */
}
window.clearLocalData = clearLocalData;

/* ── Init ─────────────────────────────────────────────────────── */
(async function init() {
  /* Wire city change event */
  const citySelect = document.getElementById('fieldCity');
  if (citySelect) citySelect.addEventListener('change', onCityChange);

  /* Seed city dropdown first (before API call returns) */
  const cached = SA.API.getCachedUser();
  populateCityDropdown(cached?.city || 'Karachi');

  /* Sync theme toggle */
  syncThemeToggle();

  /* Populate form (may update city dropdown again after API returns) */
  await populateForm();

  /* Load data stats */
  loadDataStats();
}());
