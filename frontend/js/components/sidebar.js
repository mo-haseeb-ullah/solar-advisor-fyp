/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — DASHBOARD SIDEBAR COMPONENT  (View)
   Used only on dashboard pages. There is NO top navbar on
   these pages — the sidebar IS the primary navigation.
   It runs full height (top: 0, height: 100vh).

   Usage:
     1. Place <div id="sa-sidebar-root"></div> in <body>
     2. Call SA.Sidebar.mount() after scripts load
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Sidebar = {

  /* Navigation definition — same structure on all dashboard pages */
  NAV: [
    {
      section: 'Planning',
      items: [
        { label: 'Dashboard',        href: 'dashboard.html',        key: 'dashboard',        icon: 'grid'     },
        { label: 'Bill Analyzer',    href: 'bill-analyzer.html',    key: 'bill-analyzer',    icon: 'receipt'  },
        { label: 'Appliances',       href: 'appliances.html',       key: 'appliances',       icon: 'list'     },
        { label: 'Solar Calculator', href: 'solar-calculator.html', key: 'solar-calculator', icon: 'sun'      },
        { label: 'Cost Estimate',    href: 'cost-estimate.html',    key: 'cost',             icon: 'currency' },
        { label: 'Battery Backup',    href: 'battery-backup.html',    key: 'battery-backup',    icon: 'battery'  },
        { label: 'System Comparison', href: 'system-comparison.html', key: 'system-comparison', icon: 'compare'  },
        { label: 'Reports',           href: 'reports.html',           key: 'reports',           icon: 'chart'    },
      ],
    },
    {
      section: 'Account',
      items: [
        { label: 'Sign In',  href: 'login.html', key: 'login',    icon: 'login'    },
        { label: 'Settings', href: 'settings.html', key: 'settings', icon: 'settings' },
      ],
    },
  ],

  /* SVG icon paths — keeps HTML generation clean */
  ICONS: {
    grid:     `<rect x="3" y="3" width="7" height="7" rx="1"/>
               <rect x="14" y="3" width="7" height="7" rx="1"/>
               <rect x="3" y="14" width="7" height="7" rx="1"/>
               <rect x="14" y="14" width="7" height="7" rx="1"/>`,
    receipt:  `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16
                        l3.5-2 3.5 2 3.5-2 3.5 2z"/>`,
    list:     `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2
                        M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/>`,
    sun:      `<circle cx="12" cy="12" r="4"/>
               <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41
                        M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>`,
    currency: `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2
                        m0-8V7m0 9v1"/>`,
    battery:  `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7"/>`,
    compare:  `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M9 19V6l-6 6m12-7v13l6-6M12 4v16"/>`,
    chart:    `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586
                        l5.414 5.414V19a2 2 0 01-2 2z"/>`,
    login:    `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7
                        a3 3 0 013-3h7a3 3 0 013 3v1"/>`,
    settings: `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0
                        002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0
                        001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0
                        00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0
                        00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0
                        00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0
                        00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0
                        001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07
                        2.572-1.065z"/>
               <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>`,
    shield:   `<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M12 3l7 4v5c0 5-3.5 8.5-7 9-3.5-.5-7-4-7-9V7l7-4z"/>
               <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                     d="M9 12l2 2 4-4"/>`,
  },

  _currentPage() {
    const filename = window.location.pathname.split('/').pop() || 'dashboard.html';
    return filename.replace('.html', '') || 'dashboard';
  },

  /* Safely read the cached user from SA.API (may not be loaded yet) */
  _cachedUser() {
    try { return (typeof SA !== 'undefined' && SA.API) ? SA.API.getCachedUser() : null; }
    catch { return null; }
  },
  _isLoggedIn() {
    try { return (typeof SA !== 'undefined' && SA.API) ? SA.API.isLoggedIn() : false; }
    catch { return false; }
  },

  _icon(name) {
    return `<svg class="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24"
                 stroke="currentColor" aria-hidden="true">
              ${this.ICONS[name] || ''}
            </svg>`;
  },

  /* Build the sidebar HTML */
  _html() {
    const page      = this._currentPage();
    const loggedIn  = this._isLoggedIn();
    const user      = this._cachedUser();
    const isAdmin   = loggedIn && user?.role === 'admin';
    const userName  = user?.name  || 'Guest';
    const userCity  = user?.city  || 'Pakistan';
    const initials  = userName.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'GU';

    const navHTML = this.NAV.map(section => {
      const items = [...section.items];
      if (section.section === 'Account' && isAdmin) {
        items.push({ label: 'Admin Panel', href: 'admin.html', key: 'admin', icon: 'shield' });
      }
      return `
      <p class="sa-sidebar__section-label">${section.section}</p>
      ${items.map(item => {
        /* Replace "Sign In" with "Sign Out" when the user is authenticated */
        if (item.key === 'login' && loggedIn) {
          return `<button onclick="SA.API.logout()"
                     class="sa-sidebar__item w-full text-left"
                     title="Sign out of your account">
                    ${this._icon('login')}
                    <span>Sign Out</span>
                  </button>`;
        }
        const active = item.key === page;
        return `<a href="${item.href}"
                   class="sa-sidebar__item${active ? ' active' : ''}"
                   ${active ? 'aria-current="page"' : ''}
                   title="${item.label}">
                  ${this._icon(item.icon)}
                  <span>${item.label}</span>
                </a>`;
      }).join('')}
    `;
    }).join('');

    return /* html */`
<aside class="sa-sidebar" id="sa-sidebar" aria-label="Dashboard sidebar">

  <!-- ── Brand strip — identical design to top navbar ── -->
  <div class="sa-sidebar__brand">
    <a href="index.html" class="sa-navbar__logo" aria-label="Solar Advisor home">
      <div class="sa-logo-icon" style="width:30px;height:30px;border-radius:8px">
        <svg class="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle cx="12" cy="12" r="4"/>
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41
                   M17.66 17.66l1.41 1.41M2 12h2M20 12h2
                   M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
        </svg>
      </div>
      <span class="sa-navbar__brand font-display" style="font-size:15px">
        Solar<span class="gradient-text">Advisor</span>
      </span>
    </a>
  </div>

  <!-- ── Navigation ── -->
  <nav class="sa-sidebar__nav" role="navigation" aria-label="Dashboard navigation">
    ${navHTML}
  </nav>

  <!-- ── Footer: user card + theme toggle ── -->
  <div class="sa-sidebar__footer">
    <!-- Theme toggle — sidebar is the only nav, so theme btn lives here -->
    <button class="sa-sidebar__theme-btn"
            onclick="SAApp.toggleTheme()"
            aria-label="Toggle light / dark mode"
            title="Toggle theme">
      <svg class="sa-moon-icon w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/>
      </svg>
      <svg class="sa-sun-icon w-4 h-4 hidden" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
        <circle cx="12" cy="12" r="4"/>
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
      </svg>
      <span>Toggle Theme</span>
    </button>

    <!-- Signed-in user (name/city pulled from SA.API cache) -->
    <div class="sa-user-card">
      <div class="sa-user-avatar" aria-hidden="true">${initials}</div>
      <div class="sa-user-info">
        <p class="sa-user-name">${userName}</p>
        <p class="sa-user-meta">${userCity} · ${loggedIn ? 'Free Plan' : 'Not signed in'}</p>
      </div>
    </div>
  </div>

</aside>

<!-- Mobile backdrop — clicking it closes the sidebar -->
<div class="sa-mob-overlay" id="sa-mob-overlay" aria-hidden="true"></div>`;
  },

  /* Inject the sidebar and wire all events */
  mount(selector = '#sa-sidebar-root') {
    const initialGoal = SA.ApplianceStore?.getPlanningGoal() || '';
    document.documentElement.dataset.planningGoal = initialGoal;
    const refreshGoal = () => {
      if (SA.ApplianceStore && SA.ApplianceStore.getPlanningGoal() !== document.documentElement.dataset.planningGoal)
        location.reload();
    };
    window.addEventListener('pageshow', refreshGoal);
    window.addEventListener('storage', event => {
      if (!event.key || event.key.startsWith('sa_planning_goal:')) refreshGoal();
    });
    const root = document.querySelector(selector);
    if (!root) {
      console.warn('[SA.Sidebar] mount target not found:', selector);
      return;
    }
    const tmp = document.createElement('div');
    tmp.innerHTML = this._html();
    // replaceWith handles multiple nodes (aside + overlay)
    root.replaceWith(...tmp.childNodes);

    this._bindBackdrop();
    SAApp._syncThemeIcons(); /* sync moon/sun icons with current theme */
  },

  /* ── Public: open / close (called by topbar hamburger) ───── */
  open() {
    document.getElementById('sa-sidebar')?.classList.add('open');
    const ov = document.getElementById('sa-mob-overlay');
    if (ov) { ov.classList.add('visible'); ov.setAttribute('aria-hidden', 'false'); }
    document.body.style.overflow = 'hidden';
  },

  close() {
    document.getElementById('sa-sidebar')?.classList.remove('open');
    const ov = document.getElementById('sa-mob-overlay');
    if (ov) { ov.classList.remove('visible'); ov.setAttribute('aria-hidden', 'true'); }
    document.body.style.overflow = '';
  },

  /* ── Private: close sidebar when backdrop is tapped ──────── */
  _bindBackdrop() {
    document.getElementById('sa-mob-overlay')?.addEventListener('click', () => this.close());
  },
};

/* Global aliases used by onclick="" in topbar buttons */
window.openSidebar  = () => SA.Sidebar.open();
window.closeSidebar = () => SA.Sidebar.close();
