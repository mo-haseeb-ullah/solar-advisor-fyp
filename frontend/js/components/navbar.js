/* ═══════════════════════════════════════════════════════════
   SOLAR ADVISOR — UNIVERSAL NAVBAR COMPONENT  (View)
   Renders the SAME top navbar on every page of the site.
   Mount by placing <div id="sa-navbar-root"></div> in <body>
   and calling SA.Navbar.mount() after DOM ready.
   ═══════════════════════════════════════════════════════════ */
'use strict';

SA.Navbar = {

  /* Navigation links shown in the centre of the navbar.
     `key` is matched against the current page filename
     to highlight the active link.                         */
  LINKS: [
    { label: 'Home',      href: 'index.html',          key: 'index'    },
    { label: 'Features',  href: 'index.html#features', key: '_features'},
    { label: 'Dashboard', href: 'dashboard.html',      key: 'dashboard'},
  ],

  /* True when a JWT token is stored — no api.js dependency needed */
  _isLoggedIn() { return !!localStorage.getItem('sa_token'); },

  /* Derive page key from the filename (without .html) */
  _currentPage() {
    const filename = window.location.pathname.split('/').pop() || 'index.html';
    return filename.replace('.html', '') || 'index';
  },

  /* Build the full navbar HTML string */
  _html() {
    const page      = this._currentPage();
    const loggedIn  = this._isLoggedIn();

    const links = this.LINKS.map(l => {
      const active = l.key === page;
      return `<a href="${l.href}"
                 class="sa-nav-link${active ? ' active' : ''}"
                 ${active ? 'aria-current="page"' : ''}>${l.label}</a>`;
    }).join('');

    /* Right-side CTA changes based on auth state */
    const rightActions = loggedIn
      ? `<a href="dashboard.html" class="sa-btn-primary sa-btn-sm">Dashboard</a>
         <a href="#" onclick="localStorage.removeItem('sa_token');localStorage.removeItem('sa_user');window.location.href='login.html';return false;"
            class="sa-btn-ghost sa-btn-sm">Sign Out</a>`
      : `<a href="login.html"    class="sa-btn-ghost sa-btn-sm">Sign In</a>
         <a href="register.html" class="sa-btn-primary sa-btn-sm">Get Started</a>`;

    return /* html */`
<nav class="sa-navbar" id="sa-navbar" role="navigation" aria-label="Main navigation">
  <div class="sa-navbar__inner">

    <!-- ── Logo ── -->
    <a href="index.html" class="sa-navbar__logo" aria-label="Solar Advisor home">
      <div class="sa-logo-icon">
        <svg class="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle cx="12" cy="12" r="4"/>
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41
                   M17.66 17.66l1.41 1.41M2 12h2M20 12h2
                   M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
        </svg>
      </div>
      <span class="sa-navbar__brand font-display">Solar<span class="gradient-text">Advisor</span></span>
    </a>

    <!-- ── Desktop centre links ── -->
    <div class="sa-navbar__links" role="list">
      ${links}
    </div>

    <!-- ── Right actions ── -->
    <div class="sa-navbar__actions">
      <!-- Theme toggle -->
      <button class="sa-theme-btn"
              onclick="SAApp.toggleTheme()"
              aria-label="Toggle light / dark mode">
        <!-- Moon (shown in dark mode) -->
        <svg class="sa-moon-icon w-4 h-4" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                d="M20.354 15.354A9 9 0 018.646 3.646
                   9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/>
        </svg>
        <!-- Sun (shown in light mode) -->
        <svg class="sa-sun-icon w-4 h-4 hidden" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" aria-hidden="true">
          <circle cx="12" cy="12" r="4"/>
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41
                   M17.66 17.66l1.41 1.41M2 12h2M20 12h2
                   M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
        </svg>
      </button>
      ${rightActions}
    </div>

    <!-- ── Mobile hamburger ── -->
    <button class="sa-hamburger" id="sa-hamburger" aria-label="Toggle mobile menu"
            aria-expanded="false" aria-controls="sa-mobile-menu">
      <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path id="sa-ham-open" stroke-linecap="round" stroke-linejoin="round"
              stroke-width="2" d="M4 6h16M4 12h16M4 18h16"/>
        <path id="sa-ham-close" class="hidden" stroke-linecap="round" stroke-linejoin="round"
              stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
      </svg>
    </button>

  </div><!-- /.sa-navbar__inner -->

  <!-- ── Mobile dropdown menu ── -->
  <div class="sa-mobile-menu" id="sa-mobile-menu" aria-hidden="true">
    <div class="sa-mobile-menu__inner">
      ${this.LINKS.map(l =>
        `<a href="${l.href}" class="sa-mobile-link">${l.label}</a>`
      ).join('')}
      <div class="sa-mobile-menu__cta">
        ${loggedIn
          ? `<a href="dashboard.html" class="sa-btn-primary sa-btn-sm" style="width:100%;justify-content:center">Go to Dashboard</a>
             <a href="#" onclick="localStorage.removeItem('sa_token');localStorage.removeItem('sa_user');window.location.href='login.html';return false;"
                class="sa-btn-ghost sa-btn-sm" style="width:100%;justify-content:center;margin-top:8px">Sign Out</a>`
          : `<a href="login.html"    class="sa-btn-ghost sa-btn-sm" style="width:100%;justify-content:center">Sign In</a>
             <a href="register.html" class="sa-btn-primary sa-btn-sm" style="width:100%;justify-content:center;margin-top:8px">Get Started Free</a>`
        }
      </div>
    </div>
  </div>

</nav>`;
  },

  /* Inject navbar into the root placeholder and wire events */
  mount(selector = '#sa-navbar-root') {
    const root = document.querySelector(selector);
    if (!root) {
      console.warn('[SA.Navbar] mount target not found:', selector);
      return;
    }

    // Replace placeholder with real navbar
    const tmp = document.createElement('div');
    tmp.innerHTML = this._html();
    root.replaceWith(tmp.firstElementChild);

    this._bindMobileMenu();
    this._bindScrollEffect();
    SAApp._syncThemeIcons();
  },

  /* ── Private: mobile menu toggle ────────────────────────── */
  _bindMobileMenu() {
    const ham   = document.getElementById('sa-hamburger');
    const menu  = document.getElementById('sa-mobile-menu');
    const open  = document.getElementById('sa-ham-open');
    const close = document.getElementById('sa-ham-close');
    if (!ham || !menu) return;

    const toggle = () => {
      const isOpen = menu.classList.toggle('open');
      ham.setAttribute('aria-expanded', String(isOpen));
      menu.setAttribute('aria-hidden', String(!isOpen));
      open.classList.toggle('hidden', isOpen);
      close.classList.toggle('hidden', !isOpen);
    };

    ham.addEventListener('click', toggle);

    // Close on any link inside the mobile menu
    menu.querySelectorAll('a').forEach(a =>
      a.addEventListener('click', () => {
        menu.classList.remove('open');
        open.classList.remove('hidden');
        close.classList.add('hidden');
        ham.setAttribute('aria-expanded', 'false');
        menu.setAttribute('aria-hidden', 'true');
      })
    );

    // Close on outside click
    document.addEventListener('click', e => {
      if (!ham.contains(e.target) && !menu.contains(e.target)) {
        menu.classList.remove('open');
        open.classList.remove('hidden');
        close.classList.add('hidden');
      }
    });
  },

  /* ── Private: solid background on scroll ────────────────── */
  _bindScrollEffect() {
    const nav = document.getElementById('sa-navbar');
    if (!nav) return;
    const update = () => nav.classList.toggle('scrolled', window.scrollY > 24);
    window.addEventListener('scroll', update, { passive: true });
    update(); // run once on load
  },
};
