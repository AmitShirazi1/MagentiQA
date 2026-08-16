// public/js/pages/admin.js - User management & system info

async function renderAdmin(params = {}) {
  const el = document.getElementById('page-admin');
  el.innerHTML = skeletonPage();
  try {
    const isAdmin = currentUser?.role === 'ADMIN';
    // The nav item is hidden for non-admins (app.js); guard direct navigation too.
    if (!isAdmin) {
      el.innerHTML = `<div class="page-body">${emptyState('Admin access required',
        'This page is available to administrators only.')}</div>`;
      return;
    }
    const [users, backups, invites] = await Promise.all([
      API.users(),
      API.backups().catch(() => []),
      API.listInvites().catch(() => []),
    ]);
    el.innerHTML = `
      <div class="page-header">
        <div><h1>Admin</h1><p class="subtitle">User management, data export &amp; integrations</p></div>
      </div>
      <div class="page-body">
        <div class="card flush mb-16">
          <div class="card-header">
            <span class="card-title">Users</span>
            <div style="display:flex;align-items:center;gap:12px">
              <span class="t-meta">${users.length} user${users.length === 1 ? '' : 's'}</span>
              ${isAdmin ? `<button class="btn-primary btn-sm" onclick="openInviteUserModal()">${ICONS.plus || ''} Invite user</button>` : ''}
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr>
                ${sortableTH('Name')}
                ${sortableTH('Username')}
                ${sortableTH('Role')}
                ${sortableTH('Status')}
                ${sortableTH('Joined')}
                <th style="width:160px">Actions</th>
              </tr></thead>
              <tbody>
                ${users.map(u => {
                  const active = u.active !== false;
                  const isSelf = u.id === currentUser?.id;
                  return `
                  <tr${active ? '' : ' class="row-muted"'}>
                    <td>
                      <div style="display:flex;align-items:center;gap:10px">
                        <div class="user-avatar neutral" style="width:26px;height:26px;font-size:10.5px">${esc((u.name || u.username || '?')[0].toUpperCase())}</div>
                        <span class="bold">${esc(u.name || '-')}</span>
                      </div>
                    </td>
                    <td class="mono">${esc(u.username)}</td>
                    <td data-sort="${esc(u.role)}">${badge(u.role)}</td>
                    <td data-sort="${active ? 'active' : 'inactive'}">${badge(active ? 'active' : 'inactive')}</td>
                    <td class="t-meta" data-sort="${u.createdAt || ''}">${relTimeTitled(u.createdAt)}</td>
                    <td>
                      ${currentUser?.role === 'ADMIN' ? `
                        <div class="btn-row" style="gap:4px">
                          <button class="btn-ghost btn-sm" onclick="openEditUserModal('${u.id}','${escJs(u.name || '')}','${u.role}')">${ICONS.edit} Role</button>
                          <button class="btn-ghost btn-sm" onclick="openResetPasswordModal('${u.id}','${escJs(u.name || u.username)}')">Reset password</button>
                          ${isSelf ? '' : (active
                            ? `<button class="btn-ghost btn-sm danger" onclick="setUserActive('${u.id}', false)">Deactivate</button>`
                            : `<button class="btn-ghost btn-sm" onclick="setUserActive('${u.id}', true)">Reactivate</button>`)}
                        </div>`
                        : '<span class="text-muted text-sm">-</span>'}
                    </td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        ${isAdmin && invites.length ? `
        <div class="card flush mb-16">
          <div class="card-header">
            <span class="card-title">Pending invites</span>
            <span class="t-meta">${invites.length} pending</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr>
                <th>Name</th><th>Username</th><th>Role</th><th>Expires</th>
                <th style="width:270px">Actions</th>
              </tr></thead>
              <tbody>
                ${invites.map(i => `
                  <tr>
                    <td class="bold">${esc(i.name || '-')}</td>
                    <td class="mono">${esc(i.username)}</td>
                    <td>${badge(i.role)}</td>
                    <td class="t-meta">${relTimeTitled(i.expiresAt)}</td>
                    <td>
                      <div class="btn-row" style="gap:4px">
                        <button class="btn-ghost btn-sm" onclick="copyInviteLink('${escJs(i.url)}','${escJs(i.username)}')">${ICONS.copy || ''} Copy link</button>
                        <button class="btn-ghost btn-sm" onclick="openInviteLinkModal('${escJs(i.url)}','${escJs(i.username)}')">${ICONS.link || ''} Show link</button>
                        <button class="btn-ghost btn-sm danger" onclick="revokeInvite('${i.id}')">Revoke</button>
                      </div>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>` : ''}

        ${isAdmin ? `
        <div class="card flush mb-16">
          <div class="card-header">
            <span class="card-title">Backup &amp; Restore</span>
          </div>
          <div style="padding:14px 16px">
            <p class="text-sm text-secondary mb-16">
              Saves a complete, timestamped snapshot (a <em>.zip</em> image) of the database,
              all uploaded files and the full application code into the
              <span class="mono">backups/</span> folder. Use it before risky changes, or to
              recover an old version of the code or data after a mistake. To restore: unzip,
              run <span class="mono">npm install</span>, then <span class="mono">npm start</span>.
            </p>
            <div style="display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap" class="mb-16">
              <div class="field-group" style="margin:0;flex:1;min-width:220px">
                <label for="backup-label">Optional label</label>
                <input type="text" id="backup-label"
                  maxlength="60" autocomplete="off"
                  oninput="onBackupLabelInput()">
                <span class="text-sm text-muted" id="backup-name-preview"></span>
              </div>
              <button class="btn-primary" id="backup-btn" onclick="runBackup()">${ICONS.download} Create Backup</button>
            </div>
            <div id="backup-list">${backupListHtml(backups)}</div>
          </div>
        </div>` : ''}

        <div class="grid-2">
          <div class="card">
            <div class="card-title" style="margin-bottom:6px">Data Export</div>
            <p class="text-sm text-secondary mb-16">Download the full verification library for backup or external processing.</p>
            <div class="btn-row">
              <a href="${API.exportTests()}" class="btn-secondary" download>${ICONS.download} Export All Verifications (JSON)</a>
            </div>
          </div>

          <div class="card">
            <div class="card-title" style="margin-bottom:6px">CI/CD Integration</div>
            <p class="text-sm text-secondary mb-16">Send automated test results from Jenkins/CI via webhook.
              The webhook is disabled until <span class="mono">MAGENTIQA_CI_API_KEY</span> is set in
              <span class="mono">.env</span>; runs are recorded under the “CI Service” account.</p>
            <div class="code-block">POST /api/executions/ci<br>
Authorization: Bearer &lt;MAGENTIQA_CI_API_KEY from .env&gt;<br><br>
{<br>
&nbsp;&nbsp;"versionTestId": "...",<br>
&nbsp;&nbsp;"result": "PASSED" | "FAILED" | "BLOCKED",<br>
&nbsp;&nbsp;"swVersion": "v2.4.1",<br>
&nbsp;&nbsp;"buildNumber": "204",<br>
&nbsp;&nbsp;"ciJobUrl": "...",<br>
&nbsp;&nbsp;"logs": "optional log output"<br>
}</div>
          </div>
        </div>
      </div>`;
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

function openEditUserModal(id, name, role) {
  openModal('Edit User Role', `
    <div class="field-group">
      <label for="eu-name">User</label>
      <input type="text" id="eu-name" value="${esc(name)}" disabled>
    </div>
    <div class="field-group">
      <label for="eu-role">Role</label>
      <select id="eu-role">
        ${['ADMIN', 'APPROVER', 'QA_ENGINEER'].map(r =>
          `<option value="${r}" ${r === role ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}
      </select>
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="saveUserRole('${id}')">Save</button>
    </div>`);
}

async function saveUserRole(id) {
  const role = document.getElementById('eu-role').value;
  try {
    await API.updateUser(id, { role });
    closeModal();
    toast('Role updated', 'success');
    renderAdmin();
  } catch (err) { toast(err.message, 'error'); }
}

// ── Invites ───────────────────────────────────────────────────────────────────

function openInviteUserModal() {
  openModal('Invite user', `
    <p class="text-sm text-secondary mb-16">Create an account and share the generated link.
      The invitee opens it once to set their own password.</p>
    <div class="field-group">
      <label for="inv-name">Full name</label>
      <input type="text" id="inv-name" placeholder="Jane Smith" autocomplete="off">
    </div>
    <div class="field-group">
      <label for="inv-username">Username</label>
      <input type="text" id="inv-username" placeholder="jsmith" autocomplete="off">
    </div>
    <div class="field-group">
      <label for="inv-role">Role</label>
      <select id="inv-role">
        ${['QA_ENGINEER', 'APPROVER', 'ADMIN'].map(r => `<option value="${r}">${roleLabel(r)}</option>`).join('')}
      </select>
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="submitInvite()">Create invite</button>
    </div>`);
}

async function submitInvite() {
  const name = document.getElementById('inv-name').value.trim();
  const username = document.getElementById('inv-username').value.trim();
  const role = document.getElementById('inv-role').value;
  if (!username) return toast('Username is required', 'error');
  try {
    const { url } = await API.inviteUser({ name, username, role });
    openInviteLinkModal(url, username, { created: true });
  } catch (err) { toast(err.message, 'error'); }
}

// The invite link, always shown as selectable text: copying can be refused by
// the browser, and a link the admin can't read is a dead end for the invitee.
function openInviteLinkModal(url, username, { created = false } = {}) {
  const fullUrl = inviteFullUrl(url);
  const altUrl = inviteAltUrl(fullUrl);
  openModal(created ? 'Invite created' : 'Invite link', `
    <p class="text-sm text-secondary mb-16">Share this single-use link with <b>${esc(username || 'the invitee')}</b>.
      Opening it once lets them set a password; it expires 7 days after it was created.</p>
    <div class="field-group">
      <label for="inv-link">Invite link</label>
      <input type="text" id="inv-link" value="${esc(fullUrl)}" readonly onclick="this.select()">
    </div>
    ${altUrl ? `
    <div class="field-group">
      <label for="inv-link-alt">Alternative - use this if <span class="mono">${esc(inviteLinkHost(fullUrl))}</span> doesn't resolve on their machine</label>
      <input type="text" id="inv-link-alt" value="${esc(altUrl)}" readonly onclick="this.select()">
      <button class="btn-ghost btn-sm mt-8" onclick="copyInviteField('inv-link-alt')">${ICONS.copy || ''} Copy alternative link</button>
    </div>` : ''}
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal();renderAdmin()">Done</button>
      <button class="btn-primary" onclick="copyInviteField('inv-link')">${ICONS.copy || ''} Copy link</button>
    </div>`);
}

// The server sends an absolute URL when PUBLIC_URL is configured; otherwise it
// sends a site-relative path we resolve against the current origin.
function inviteFullUrl(url) {
  return /^https?:\/\//i.test(url) ? url : location.origin + url;
}

function inviteLinkHost(url) {
  try { return new URL(url).host; } catch { return url; }
}

// PUBLIC_URL is usually the mDNS name (magentiqa.local), which machines without
// mDNS can't resolve - the invitee then gets "site can't be reached" instead of
// the sign-up screen. When the admin reached this server under some other
// address, offer that as a second form of the same link.
function inviteAltUrl(fullUrl) {
  try {
    const link = new URL(fullUrl);
    const here = new URL(location.href);
    if (link.origin === here.origin) return '';
    // The admin's own loopback address is no use to anybody else.
    if (['localhost', '127.0.0.1', '::1'].includes(here.hostname.replace(/^\[|\]$/g, ''))) return '';
    return here.origin + link.pathname + link.search;
  } catch { return ''; }
}

// Copy a link straight from its field, so a refused copy leaves the text
// selected and ready for Ctrl+C rather than silently doing nothing.
async function copyInviteField(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.select();
  if (await copyText(el.value)) toast('Invite link copied', 'success');
  else toast('Copy blocked by the browser - press Ctrl+C to copy the selected link', 'info', 6000);
}

async function copyInviteLink(url, username) {
  if (await copyText(inviteFullUrl(url))) toast('Invite link copied', 'success');
  else openInviteLinkModal(url, username);   // show it instead of failing silently
}

async function revokeInvite(id) {
  const ok = await confirmDialog('Revoke invite?',
    'The invite link will stop working immediately.', { confirmLabel: 'Revoke' });
  if (!ok) return;
  try {
    await API.revokeInvite(id);
    toast('Invite revoked', 'success');
    renderAdmin();
  } catch (err) { toast(err.message, 'error'); }
}

// ── User lifecycle ──────────────────────────────────────────────────────────

async function setUserActive(id, active) {
  if (!active) {
    const ok = await confirmDialog('Deactivate user?',
      'They will no longer be able to sign in. Their signatures and history are preserved.',
      { confirmLabel: 'Deactivate' });
    if (!ok) return;
  }
  try {
    await (active ? API.reactivateUser(id) : API.deactivateUser(id));
    toast(`User ${active ? 'reactivated' : 'deactivated'}`, 'success');
    renderAdmin();
  } catch (err) { toast(err.message, 'error'); }
}

function openResetPasswordModal(id, label) {
  openModal('Reset password', `
    <p class="text-sm text-secondary mb-16">Set a new password for <b>${esc(label)}</b>.
      Share it with them securely; they can change it after signing in.</p>
    <div class="field-group">
      <label for="rp-new">New password</label>
      <input type="password" id="rp-new" autocomplete="new-password" placeholder="Minimum 8 characters">
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="submitResetPassword('${id}')">Set password</button>
    </div>`);
}

async function submitResetPassword(id) {
  const pw = document.getElementById('rp-new').value;
  if (pw.length < 8) return toast('Password must be at least 8 characters', 'error');
  try {
    await API.adminResetPassword(id, pw);
    closeModal();
    toast('Password reset', 'success');
  } catch (err) { toast(err.message, 'error'); }
}

// ── Backup ──────────────────────────────────────────────────────────────────

function fmtBytes(n) {
  if (!n && n !== 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

function backupListHtml(backups) {
  if (!backups || !backups.length) {
    return '<p class="text-sm text-muted">No backups yet.</p>';
  }
  return `
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Backup</th>
          <th style="width:110px">Size</th>
          <th style="width:170px">Created</th>
          <th style="width:120px">Actions</th>
        </tr></thead>
        <tbody>
          ${backups.map(b => `
            <tr>
              <td class="mono text-sm">${esc(b.filename)}</td>
              <td class="text-sm">${fmtBytes(b.sizeBytes)}</td>
              <td class="t-meta">${relTimeTitled(b.createdAt)}</td>
              <td>
                <a class="btn-ghost btn-sm" href="${API.downloadBackup(b.filename)}" download>${ICONS.download} Download</a>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// Live-sanitize the label to the allowed set (lowercase letters, digits, - and _)
// and preview the resulting filename so the rules are obvious as the user types.
function onBackupLabelInput() {
  const input = document.getElementById('backup-label');
  if (!input) return;
  const cleaned = input.value.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (cleaned !== input.value) input.value = cleaned;
  const preview = document.getElementById('backup-name-preview');
  if (preview) {
    preview.textContent = `Filename: magentiqa-backup${cleaned ? '-' + cleaned : ''}_YYYY-MM-dd_HH-mm.zip`;
  }
}

async function runBackup() {
  const btn = document.getElementById('backup-btn');
  if (!btn || btn.disabled) return;
  const labelEl = document.getElementById('backup-label');
  const label = labelEl ? labelEl.value.trim() : '';
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `${ICONS.clock} Creating backup…`;
  try {
    const res = await API.createBackup(label);
    toast(`Backup created: ${res.filename} (${fmtBytes(res.sizeBytes)})`, 'success');
    if (labelEl) labelEl.value = '';
    onBackupLabelInput();
    const list = document.getElementById('backup-list');
    if (list) {
      const backups = await API.backups().catch(() => []);
      list.innerHTML = backupListHtml(backups);
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}
