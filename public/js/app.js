// public/js/app.js - App bootstrap, auth, navigation, topbar (search / notifications / account)

let currentUser = null;
let currentPage = 'dashboard';
let currentParams = {};   // params of the page on screen - kept in step with the URL hash

// ── Boot ──────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  applyStoredTheme();
  initSidebar();

  // Invite acceptance link: /?invite=<token> - show the set-password view (pre-auth).
  const inviteToken = new URLSearchParams(location.search).get('invite');
  if (inviteToken) { return showInvite(inviteToken); }

  try {
    const { user } = await API.auth.me();
    if (user) {
      currentUser = user;
      showApp();
      // Deep link support: restore page from URL hash (e.g. #/tests)
      const { page, params } = parseHash();
      navigate(page, params, false);
      history.replaceState({ page, params }, '', hashFor(page, params));
      pollApprovalBadge();
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
});

function showLogin() {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
}

function showApp() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  // Update sidebar + topbar user info
  const name = currentUser.name || currentUser.username || '?';
  document.getElementById('user-name').textContent = name;
  document.getElementById('user-role').textContent = roleLabel(currentUser.role);
  document.getElementById('user-avatar').textContent = name[0].toUpperCase();
  const topAvatar = document.getElementById('topbar-avatar');
  if (topAvatar) topAvatar.textContent = name[0].toUpperCase();
  // The Admin page is admin-only - don't offer roles a nav item they can't use.
  const adminNav = document.querySelector('.nav-item[data-page="admin"]');
  if (adminNav) adminNav.classList.toggle('hidden', currentUser.role !== 'ADMIN');
}

// Called by api.js on any 401 outside /auth: the session died mid-use. Return
// the whole app to the login screen once, instead of every click failing with a
// toast forever.
window._onSessionExpired = () => {
  if (!currentUser) return;
  currentUser = null;
  closeModal();
  closePopovers();
  showLogin();
  toast('Your session has expired - please sign in again', 'error', 6000);
};

function roleLabel(role) {
  const labels = {
    ADMIN: 'Administrator', APPROVER: 'Approver', QA_ENGINEER: 'QA Engineer',
  };
  return labels[role] || role || '-';
}

// ── Auth handlers ─────────────────────────────────────────────────────────────
async function handleLogin(e) {
  e.preventDefault();
  const username = document.getElementById('login-username').value;
  const pw = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  try {
    errEl.classList.add('hidden');
    const { user } = await API.auth.login(username, pw);
    currentUser = user;
    showApp();
    navigate('dashboard');
    pollApprovalBadge();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

// ── Invite acceptance ───────────────────────────────────────────────────────
async function showInvite(token) {
  document.getElementById('app').classList.add('hidden');
  const loginScreen = document.getElementById('login-screen');
  loginScreen.classList.remove('hidden');
  document.getElementById('login-form').classList.add('hidden');
  const inviteForm = document.getElementById('invite-form');
  const errEl = document.getElementById('invite-error');
  try {
    const invite = await API.auth.getInvite(token);
    document.getElementById('invite-name').value = invite.name || '';
    document.getElementById('invite-username').value = invite.username || '';
    inviteForm.dataset.token = token;
    inviteForm.classList.remove('hidden');
  } catch (err) {
    // Dead link (revoked, already used, or expired): a disabled sign-up form is a
    // dead end - explain it on the normal sign-in screen, which is where someone
    // who already has an account needs to be anyway.
    document.getElementById('login-form').classList.remove('hidden');
    const loginErr = document.getElementById('login-error');
    loginErr.textContent = `${err.message}. Ask an administrator for a new invite link.`;
    loginErr.classList.remove('hidden');
    errEl.classList.add('hidden');
    history.replaceState({}, '', '/');
  }
}

async function handleAcceptInvite(e) {
  e.preventDefault();
  const token = document.getElementById('invite-form').dataset.token;
  const pw  = document.getElementById('invite-password').value;
  const pw2 = document.getElementById('invite-password2').value;
  const errEl = document.getElementById('invite-error');
  errEl.classList.add('hidden');
  if (pw !== pw2) {
    errEl.textContent = 'Passwords do not match';
    errEl.classList.remove('hidden');
    return;
  }
  try {
    const { user } = await API.auth.acceptInvite(token, pw);
    currentUser = user;
    // Drop the ?invite token from the URL, then enter the app.
    history.replaceState({}, '', '/');
    showApp();
    navigate('dashboard');
    pollApprovalBadge();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

async function logout() {
  await API.auth.logout();
  currentUser = null;
  closePopovers();
  showLogin();
}

// ── Navigation ────────────────────────────────────────────────────────────────
// All navigable pages. 'project-versions' renders into the projects page element.
const PAGES = new Set([
  'dashboard', 'projects', 'project-versions', 'tests', 'compare', 'trackers', 'import',
  'approvals', 'audit', 'verifications-archive', 'admin', 'version-detail', 'test-execute',
]);

// Per-screen browser-tab titles, so each page is distinguishable in the tab bar
// and browser history. Suffixed with the app name by setPageTitle().
const PAGE_TITLES = {
  dashboard:          'Dashboard',
  projects:           'Projects',
  'project-versions': 'Versions',
  tests:              'Verifications Library',
  compare:            'Compare',
  trackers:           'Setup Trackers',
  import:             'Import',
  approvals:          'Approvals',
  audit:              'Audit Trail',
  'verifications-archive': 'Verifications Archive',
  admin:              'Administration',
  'version-detail':   'Version',
  'test-execute':     'Execute Verification',
};

// The record a deep page is showing (e.g. "TC-014"), prefixed to the tab title
// so several open tabs / history entries are told apart by what they show, not
// just which screen they are. Pages that know it call setPageDetail() once their
// data has loaded; navigate() clears it on every page change.
let _pageDetail = '';

function setPageTitle(page, detail = _pageDetail) {
  const name = PAGE_TITLES[page];
  const screen = name ? `MagentiQA - ${name}` : 'MagentiQA - Verification Management';
  document.title = detail ? `MagentiQA - ${detail} · ${name || 'Verification Management'}` : screen;
}

function setPageDetail(detail) {
  _pageDetail = detail || '';
  setPageTitle(currentPage);
}

// ── The Compare tab's two screens ─────────────────────────────────────────────
// One route, two modes: verifications (pages/compare.js) and versions
// (pages/compareVersions.js). Which one is mounted decides where the unsaved-work
// guard and the Alt shortcuts should go, and the URL parameters below are what
// make "the same pair" mean the same thing for both.
const COMPARE_PAIR_KEYS = ['left', 'right', 'leftVersion', 'rightVersion'];

function mountedCompareScreen() {
  if (typeof cvIsMounted === 'function' && cvIsMounted()) {
    return { jump: cvJump, toggleDiffsOnly: cvToggleDiffsOnly, hasUnsavedWork: cvHasUnsavedWork,
             dirtySummary: cvDirtySummary, discard: cvDiscard };
  }
  if (typeof cmpHasUnsavedWork === 'function') {
    return { jump: cmpJump, toggleDiffsOnly: cmpToggleDiffsOnly, hasUnsavedWork: cmpHasUnsavedWork,
             dirtySummary: cmpDirtySummary, discard: cmpDiscard };
  }
  return null;
}

function navigate(page, params = {}, push = true) {
  if (!PAGES.has(page)) page = 'dashboard';
  closePopovers();

  // Leaving the execution screen (back link, popstate, any nav all route here):
  // bank the open on-screen segment and persist the draft so accrued time isn't
  // lost. Re-navigating within test-execute (e.g. setup deep-links) is not a leave.
  if (currentPage === 'test-execute' && page !== 'test-execute') {
    // Step marks / notes / time autosave - but attached evidence files exist only
    // in memory until Sign & Submit. Never discard them without asking.
    if (typeof execHasUnsentEvidence === 'function' && execHasUnsentEvidence()) {
      confirmDialog('Leave with unsent evidence?',
        'Attached evidence files are only uploaded when you Sign & Submit - leaving now discards them. Step marks, notes and time are autosaved and will be here when you return.',
        { confirmLabel: 'Leave & discard files' })
        .then(ok => {
          if (!ok) return;
          if (typeof clearAllExecEvidence === 'function') clearAllExecEvidence();
          navigate(page, params, push);
        });
      return;
    }
    if (typeof flushExecTiming === 'function') flushExecTiming();
    if (typeof saveDraftNow === 'function') saveDraftNow();
  }

  // Leaving either comparison screen - or swapping a side for a different
  // verification or version, which replaces both sets of editors - discards
  // unsaved edits. Unlike test-execute there is no autosave here (a save from
  // these screens can destroy recorded runs, so it is always deliberate), which
  // is exactly why leaving has to be confirmed.
  if (currentPage === 'compare' && (page !== 'compare' || COMPARE_PAIR_KEYS.some(k => params[k] !== currentParams[k]))) {
    const screen = mountedCompareScreen();
    if (screen && screen.hasUnsavedWork()) {
      confirmDialog('Leave with unsaved changes?',
        `${screen.dirtySummary()} Nothing on this screen is written until you press Save on that side.`,
        { confirmLabel: 'Leave & discard' })
        .then(ok => {
          if (!ok) return;
          screen.discard();
          navigate(page, params, push);
        });
      return;
    }
    if (screen) screen.discard();
  }

  // Hide all pages
  document.querySelectorAll('.page').forEach(p => {
    p.classList.remove('active');
    p.classList.add('hidden');
  });

  // Update nav active state ('project-versions' lives under Projects)
  const navPage = page === 'project-versions' ? 'projects' : page;
  document.querySelectorAll('.nav-item').forEach(n => {
    n.classList.toggle('active', n.dataset.page === navPage);
  });

  const pageEl = document.getElementById(`page-${page === 'project-versions' ? 'projects' : page}`);
  if (pageEl) {
    pageEl.classList.remove('hidden');
    pageEl.classList.add('active');
  }
  currentPage = page;
  currentParams = params;
  _pageDetail = '';          // the new page names its own record, if it has one
  setPageTitle(page);

  // Record history so the browser Back/Forward buttons work
  if (push) history.pushState({ page, params }, '', hashFor(page, params));

  // Render page content
  switch (page) {
    case 'dashboard':        renderDashboard(params); break;
    case 'projects':         renderProjects(params);  break;
    case 'project-versions': openProjectVersions(params.projectId); break;
    case 'tests':            renderTests(params);     break;
    case 'compare':          renderCompare(params);   break;
    case 'trackers':         renderTrackers(params);  break;
    case 'import':           renderImport(params);    break;
    case 'approvals':        renderApprovals(params); break;
    case 'audit':            renderAudit(params);     break;
    case 'verifications-archive': renderVerificationsArchive(params); break;
    case 'admin':            renderAdmin(params);     break;
    case 'version-detail':   renderVersionDetail(params); break;
    case 'test-execute':     renderTestExecute(params);   break;
  }
}

function hashFor(page, params = {}) {
  const q = new URLSearchParams(params).toString();
  return `#/${page}${q ? '?' + q : ''}`;
}

// ── Navigating controls are links ─────────────────────────────────────────────
/**
 * Everything in this app that points at another page is a real link, so the
 * browser's own ways of opening one all work: Ctrl/⌘-click, middle-click, "Open
 * link in new tab", copy address. The reason is that a page is often something you
 * want to read *beside* what you are already doing - a version's own page next to
 * the comparison you are editing - and a control that can only replace the screen
 * makes people wary of pressing it at all, which is how the drift got noticed.
 *
 * Three shapes, one behaviour:
 *
 *  - `<a href="${navHref(page, params)}" onclick="return navLink(event, page, params)">`
 *    is the normal one. The href is what the browser follows; navLink is what a
 *    plain click does instead, keeping it inside the app (and inside navigate()'s
 *    unsaved-work guards). A modified click is handed straight back to the browser -
 *    cancelling it is exactly what would break "open in a new tab".
 *  - A click REGION that cannot be an anchor - a card or a table row, which hold
 *    their own buttons - keeps its handler and uses navGo (plus navAux for the
 *    middle button), which opens the second tab itself.
 *  - Controls that only act on the screen in front of you stay buttons: Save, the
 *    filters, the modals, and the back/breadcrumb links that exist to *leave* a
 *    place rather than to point at one.
 */
function navHref(page, params = {}) { return esc(hashFor(page, params)); }

/** The same params as a JS literal for the handler beside that href. JSON, then
 *  HTML-escaped: the browser decodes the attribute before the JS engine sees it, so
 *  a quote in an id or a search term cannot break out of the call. */
function navParams(params = {}) { return esc(JSON.stringify(params)); }

function navLink(e, page, params = {}) {
  if (navBrowserClick(e)) return true;
  navigate(page, params);
  return false;
}

/** A click region's plain click behaves like the link it isn't; a modified one opens
 *  a tab, since there is no href here for the browser to follow. */
function navGo(e, page, params = {}) {
  if (navBrowserClick(e)) { window.open(hashFor(page, params), '_blank'); return; }
  navigate(page, params);
}

/** Middle-click on a click region. Only the middle button: the right one opens the
 *  context menu, and Chrome reports that as an auxclick too. */
function navAux(e, page, params = {}) {
  if (!e || e.button !== 1) return;
  e.preventDefault();
  window.open(hashFor(page, params), '_blank');
}

/** A click aimed at the browser rather than at the app. */
function navBrowserClick(e) {
  return !!e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0);
}

function parseHash() {
  const m = location.hash.match(/^#\/([\w-]+)(?:\?(.*))?$/);
  if (!m || !PAGES.has(m[1])) return { page: 'dashboard', params: {} };
  return { page: m[1], params: Object.fromEntries(new URLSearchParams(m[2] || '')) };
}

// Reflect a page's own view state (filters, sort) in the address bar without
// adding a history entry, so reload, bookmark and link-sharing reproduce the
// view - but Back still means "previous page", not "previous keystroke".
function syncUrlParams(params = {}) {
  if (!currentUser) return;
  currentParams = params;
  history.replaceState({ page: currentPage, params }, '', hashFor(currentPage, params));
}

// Closing the tab or reloading bypasses navigate() entirely. The execution
// screen doesn't need this because it autosaves its draft; the comparison screen
// has no autosave, so unsaved edits there would simply be gone.
window.addEventListener('beforeunload', (e) => {
  if (currentPage !== 'compare') return;
  if (mountedCompareScreen()?.hasUnsavedWork()) { e.preventDefault(); e.returnValue = ''; }
});

// Browser Back/Forward → re-render the recorded page without pushing again
window.addEventListener('popstate', (e) => {
  if (!currentUser) return;
  closeModal();
  const target = (e.state && e.state.page) ? e.state : parseHash();
  navigate(target.page, target.params || {}, false);
});

// A hash typed, pasted or edited in the address bar navigates, like any other
// site. The guard skips the hash changes the app makes itself (push/replaceState
// above), which would otherwise re-render the page a second time.
window.addEventListener('hashchange', () => {
  if (!currentUser) return;
  if (location.hash === hashFor(currentPage, currentParams)) return;
  const { page, params } = parseHash();
  closeModal();
  navigate(page, params, false);
});

// ── Popovers (notifications / user menu) ──────────────────────────────────────
function closePopovers() {
  document.querySelectorAll('.popover').forEach(p => p.classList.add('hidden'));
  const sr = document.getElementById('search-results');
  if (sr) sr.classList.add('hidden');
}

// Close any open popover when clicking elsewhere
document.addEventListener('click', (e) => {
  if (!e.target.closest('.notif-wrap, .usermenu-wrap, .topbar-search')) closePopovers();
});

// ── Notifications ─────────────────────────────────────────────────────────────
let _pendingApprovals = [];

function toggleNotifications(e) {
  e.stopPropagation();
  const pop = document.getElementById('notif-popover');
  const wasHidden = pop.classList.contains('hidden');
  closePopovers();
  if (!wasHidden) return;

  pop.innerHTML = `
    <div class="popover-header">Notifications
      ${_pendingApprovals.length ? `<span class="badge badge-pending no-dot">${_pendingApprovals.length} pending</span>` : ''}
    </div>
    <div class="popover-body">
      ${_pendingApprovals.length === 0
        ? '<div class="popover-empty">You’re all caught up.<br>No pending approvals.</div>'
        : _pendingApprovals.slice(0, 6).map(a => `
          <a class="popover-item" href="${navHref('approvals')}" onclick="return navLink(event,'approvals')">
            <div class="pi-icon" style="background:var(--warn-dim);color:var(--warn)">${ICONS.clock}</div>
            <div style="flex:1;min-width:0">
              <div style="font-size:12.5px;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.label || a.testTitle || 'Approval request')}</div>
              <div class="t-meta">Awaiting approval · ${relTime(a.createdAt)}</div>
            </div>
          </a>`).join('')}
    </div>
    ${_pendingApprovals.length ? `
    <div class="popover-footer">
      <a class="btn-ghost btn-sm" href="${navHref('approvals')}" onclick="return navLink(event,'approvals')"
        >View all approvals ${ICONS.arrowR}</a>
    </div>` : ''}`;
  pop.classList.remove('hidden');
}

// ── User menu ─────────────────────────────────────────────────────────────────
function toggleUserMenu(e) {
  e.stopPropagation();
  const pop = document.getElementById('user-popover');
  const wasHidden = pop.classList.contains('hidden');
  closePopovers();
  if (!wasHidden) return;

  const name = currentUser?.name || currentUser?.username || '?';
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  pop.innerHTML = `
    <div class="user-menu-head">
      <div class="user-avatar">${esc(name[0].toUpperCase())}</div>
      <div style="min-width:0">
        <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(name)}</div>
        <div class="t-meta">${esc(roleLabel(currentUser?.role))}</div>
      </div>
    </div>
    <div style="padding:5px">
      <button class="menu-item" onclick="toggleTheme();toggleUserMenu(event)">
        ${isDark
          ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg> Switch to light theme'
          : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg> Switch to dark theme'}
      </button>
      ${currentUser?.role === 'ADMIN' ? `
      <a class="menu-item" href="${navHref('admin')}" onclick="return navLink(event,'admin')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M6 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/></svg>
        Admin &amp; settings
      </a>` : ''}
      <button class="menu-item" onclick="toggleUserMenu(event);openChangePasswordModal()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        Change password
      </button>
      <button class="menu-item" onclick="toggleUserMenu(event);openShortcutsModal()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="2"/><line x1="6" y1="10" x2="6" y2="10"/><line x1="10" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="14" y2="10"/><line x1="18" y1="10" x2="18" y2="10"/><line x1="8" y1="14" x2="16" y2="14"/></svg>
        Keyboard shortcuts
      </button>
      <div class="menu-sep"></div>
      <button class="menu-item danger" onclick="logout()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
        Sign out
      </button>
    </div>`;
  pop.classList.remove('hidden');
}

function openChangePasswordModal() {
  openModal('Change password', `
    <div class="field-group">
      <label for="cp-current">Current password</label>
      <input type="password" id="cp-current" autocomplete="current-password">
    </div>
    <div class="field-group">
      <label for="cp-new">New password</label>
      <input type="password" id="cp-new" autocomplete="new-password" placeholder="Minimum 8 characters">
    </div>
    <div class="field-group">
      <label for="cp-new2">Confirm new password</label>
      <input type="password" id="cp-new2" autocomplete="new-password">
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="submitChangePassword()">Update password</button>
    </div>`);
}

async function submitChangePassword() {
  const current = document.getElementById('cp-current').value;
  const next  = document.getElementById('cp-new').value;
  const next2 = document.getElementById('cp-new2').value;
  if (next.length < 8) return toast('New password must be at least 8 characters', 'error');
  if (next !== next2)   return toast('Passwords do not match', 'error');
  try {
    await API.auth.changePassword(current, next);
    closeModal();
    toast('Password updated', 'success');
  } catch (err) { toast(err.message, 'error'); }
}

// ── Global search ─────────────────────────────────────────────────────────────
const SEARCH_PAGES = [
  { label: 'Dashboard', page: 'dashboard' },
  { label: 'Projects', page: 'projects' },
  { label: 'Verifications Library', page: 'tests' },
  { label: 'Setup Trackers', page: 'trackers' },
  { label: 'Import Verifications', page: 'import' },
  { label: 'Approvals', page: 'approvals' },
  { label: 'Audit Trail', page: 'audit' },
  { label: 'Verifications Archive', page: 'verifications-archive' },
  { label: 'Admin', page: 'admin' },
];

let _searchTimer = null;

function onGlobalSearch() {
  clearTimeout(_searchTimer);
  _searchTimer = setTimeout(runGlobalSearch, 220);
}

let _searchGen = 0;
let _searchSel = -1;   // index of the keyboard-highlighted result, -1 = none

async function runGlobalSearch() {
  const input = document.getElementById('global-search');
  const box = document.getElementById('search-results');
  const q = input.value.trim();

  // Empty box, focused: offer the verifications this browser opened most
  // recently - the fastest way back into work in progress.
  if (!q) return showRecentSearchResults(box);

  const ql = q.toLowerCase();
  const pageHits = SEARCH_PAGES
    .filter(p => p.page !== 'admin' || currentUser?.role === 'ADMIN')
    .filter(p => p.label.toLowerCase().includes(ql));

  // Generation token: a slow response for an older query must never overwrite
  // the results of the query the user actually typed last.
  const gen = ++_searchGen;
  let testHits = [];
  try {
    testHits = (await API.tests.list({ search: q })).slice(0, 8);
  } catch {}
  if (gen !== _searchGen) return;

  if (!pageHits.length && !testHits.length) {
    box.innerHTML = `<div class="search-empty">No results for “${esc(q)}”</div>`;
    showSearchResults(box);
    return;
  }

  let i = -1;
  box.innerHTML = `
    ${pageHits.length ? `
      <div class="search-result-group">Pages</div>
      ${pageHits.map(p => `
        <a class="search-result" data-idx="${++i}" onmouseenter="searchHover(this)"
           href="${navHref(p.page)}" onclick="return searchGo(event,'${p.page}')">
          ${ICONS.arrowR}<span class="sr-title">${esc(p.label)}</span>
        </a>`).join('')}` : ''}
    ${testHits.length ? `
      <div class="search-result-group">Verifications</div>
      ${testHits.map(t => {
        // The hit's own Test ID where it has one, else what was typed - decided here
        // so the link and the plain click cannot open different searches.
        const search = t.testId || q;
        return `
        <a class="search-result" data-idx="${++i}" onmouseenter="searchHover(this)"
           href="${navHref('tests', { search })}" onclick="return searchGo(event,'tests',${navParams({ search })})">
          ${ICONS.doc}
          <span class="sr-title">${esc(t.title)}</span>
          <span class="sr-meta">${esc(t.testId || '')}</span>
        </a>`; }).join('')}` : ''}`;
  showSearchResults(box);
}

// Recently opened verifications (tracked per browser by recordRecentVerification)
function showRecentSearchResults(box) {
  const recents = getRecentVerifications().slice(0, 5);
  if (!recents.length) { box.classList.add('hidden'); return; }
  box.innerHTML = `
    <div class="search-result-group">Recent</div>
    ${recents.map((r, i) => {
      const params = { versionTestId: r.versionTestId, versionId: r.versionId, projectId: r.projectId };
      return `
      <a class="search-result" data-idx="${i}" onmouseenter="searchHover(this)"
         href="${navHref('test-execute', params)}"
         onclick="return searchGo(event,'test-execute',${navParams(params)})">
        ${ICONS.clock}
        <span class="sr-title">${esc(r.title || r.testId || 'Verification')}</span>
        <span class="sr-meta">${esc(relTime(r.at))}</span>
      </a>`; }).join('')}`;
  showSearchResults(box);
}

// Reveal the dropdown and reset the keyboard highlight to "nothing selected",
// so ↓ always starts at the first result of whatever is now on screen.
function showSearchResults(box) {
  _searchSel = -1;
  box.classList.remove('hidden');
}

// Keyboard control of the result list: ↑/↓ highlight, Enter opens, Esc clears.
function searchKey(e) {
  const box = document.getElementById('search-results');
  const items = [...box.querySelectorAll('.search-result')];

  if (e.key === 'Escape') { e.preventDefault(); clearGlobalSearch(); return; }
  if (e.key === 'Enter') {
    if (!items.length) return;
    e.preventDefault();
    (items[_searchSel] || items[0]).click();
    return;
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (box.classList.contains('hidden')) { onGlobalSearch(); return; }
  if (!items.length) return;
  e.preventDefault();
  let next = _searchSel + (e.key === 'ArrowDown' ? 1 : -1);
  if (next < 0) next = items.length - 1;      // ↑ from nothing selected wraps to the end
  if (next >= items.length) next = 0;
  _searchSel = next;
  items.forEach((el, i) => el.classList.toggle('selected', i === _searchSel));
  items[_searchSel].scrollIntoView({ block: 'nearest' });
}

// Mouse and keyboard share one highlight, so hovering moves it rather than
// showing two "current" rows at once.
function searchHover(el) {
  _searchSel = Number(el.dataset.idx);
  el.parentElement.querySelectorAll('.search-result')
    .forEach(r => r.classList.toggle('selected', r === el));
}

function searchGo(page) {
  clearGlobalSearch();
  navigate(page);
}

function searchGoTest(testId) {
  const q = document.getElementById('global-search').value.trim();
  clearGlobalSearch();
  navigate('tests', { search: testId || q });
}

function searchGoRecent(versionTestId) {
  const r = getRecentVerifications().find(x => x.versionTestId === versionTestId);
  clearGlobalSearch();
  if (!r) return;
  navigate('test-execute', { versionTestId: r.versionTestId, versionId: r.versionId, projectId: r.projectId });
}

function clearGlobalSearch() {
  const input = document.getElementById('global-search');
  input.value = '';
  document.getElementById('search-results').classList.add('hidden');
  _searchSel = -1;
  input.blur();
}

// Global keys: "/" or ⌘/Ctrl+K focus the search, "?" shows the shortcut list.
// All are suppressed while typing in a field, so they never eat real input.
document.addEventListener('keydown', (e) => {
  if (!currentUser) return;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');

  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    const input = document.getElementById('global-search');
    if (!input) return;
    e.preventDefault();
    input.focus();
    input.select();     // ⌘K on a filled box replaces the old query, as elsewhere
    onGlobalSearch();
    return;
  }
  // Compare screen: Alt+↑/↓ walk the differences and Alt+D filters to them.
  // These stay live while typing on purpose - the whole screen is textareas, so
  // a shortcut that only worked outside a field would never be usable there.
  if (e.altKey && !e.ctrlKey && !e.metaKey && currentPage === 'compare') {
    const screen = mountedCompareScreen();
    if (screen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      screen.jump(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (screen && e.key.toLowerCase() === 'd') {
      const cb = document.getElementById('cmp-diffs-only');
      if (cb) { e.preventDefault(); cb.checked = !cb.checked; screen.toggleDiffsOnly(cb); }
      return;
    }
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === '/') {
    const input = document.getElementById('global-search');
    if (input) { e.preventDefault(); input.focus(); }
  } else if (e.key === '?') {
    e.preventDefault();
    openShortcutsModal();
  }
});

// ── Approval badge polling ────────────────────────────────────────────────────
// Only roles that can actually resolve approvals get the badge and the polling -
// a QA engineer can't act on the queue, so a permanent red dot would just nag.
async function pollApprovalBadge() {
  if (!currentUser) return; // stop polling after logout
  if (!['ADMIN', 'APPROVER'].includes(currentUser.role)) {
    _pendingApprovals = [];
    document.getElementById('approval-badge')?.classList.add('hidden');
    document.getElementById('notif-dot')?.classList.add('hidden');
    return;
  }
  try {
    const approvals = await API.approvals({ status: 'PENDING' });
    _pendingApprovals = approvals;
    const badge = document.getElementById('approval-badge');
    const dot = document.getElementById('notif-dot');
    if (approvals.length > 0) {
      badge.textContent = approvals.length;
      badge.classList.remove('hidden');
      if (dot) { dot.textContent = approvals.length > 9 ? '9+' : approvals.length; dot.classList.remove('hidden'); }
    } else {
      badge.classList.add('hidden');
      if (dot) dot.classList.add('hidden');
    }
  } catch {}
  clearTimeout(window._approvalTimer);
  window._approvalTimer = setTimeout(pollApprovalBadge, 30000);
}
