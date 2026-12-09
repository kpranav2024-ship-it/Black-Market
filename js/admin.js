/* ============================================================
   BLACK MARKET GAME — Admin Portal Logic (Supabase Integrated)
   Full CRUD, Oral Auction Settlement, Score Entry & Realtime Sync.
   ============================================================ */

let currentAdminUser = null;

document.addEventListener('DOMContentLoaded', async () => {
  Utils.setupSidebar();
  Utils.setupNavigation(renderSection);
  Utils.setupModals();

  // Listen to live realtime data changes from Supabase
  Store.on(() => {
    if (!currentAdminUser) return;
    renderSection(Utils.getCurrentSection());
  });

  // Verify Admin Session
  await checkAdminAuth();
});

/* ================================================================
   ADMIN AUTHENTICATION & SESSION MANAGEMENT
   ================================================================ */
function _getClient() {
  if (typeof getSupabaseClient === 'function') return getSupabaseClient();
  if (window.supabaseClient) return window.supabaseClient;
  if (typeof supabaseClient !== 'undefined' && supabaseClient) return supabaseClient;
  return null;
}

async function checkAdminAuth() {
  const client = _getClient();
  if (!client) {
    showLoginOverlay('Database client unavailable. Please check configuration.');
    return;
  }

  try {
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) {
      showLoginOverlay();
      return;
    }

    // Verify user is in admin_users whitelist table
    const { data: adminRecord, error: adminErr } = await client
      .from('admin_users')
      .select('user_id, email')
      .eq('user_id', user.id)
      .maybeSingle();

    if (adminErr) {
      Store.clearPrivateData();
      await client.auth.signOut();
      showLoginOverlay(`Administrator verification failed: ${adminErr.message}`);
      return;
    }

    if (!adminRecord) {
      Store.clearPrivateData();
      await client.auth.signOut();
      showLoginOverlay('Access Denied: Your account is not on the administrator whitelist.');
      return;
    }

    currentAdminUser = adminRecord;

    // Initialize Store from live Supabase database before revealing the dashboard
    const ok = await Store.init({ isAdmin: true });
    hideLoginOverlay();
    if (ok) {
      renderSection(Utils.getCurrentSection());
    }
  } catch (err) {
    console.error('[checkAdminAuth]', err);
    showLoginOverlay('Authentication check failed. Please log in.');
  }
}

function showLoginOverlay(errorMsg) {
  const modal = document.getElementById('admin-login-modal');
  if (modal) modal.classList.add('open');
  const errEl = document.getElementById('login-error-msg');
  if (errEl) errEl.textContent = errorMsg || '';
  const display = document.getElementById('admin-user-display');
  if (display) display.textContent = 'Not Logged In';
}

function hideLoginOverlay() {
  const modal = document.getElementById('admin-login-modal');
  if (modal) modal.classList.remove('open');
  const errEl = document.getElementById('login-error-msg');
  if (errEl) errEl.textContent = '';
  const display = document.getElementById('admin-user-display');
  if (display && currentAdminUser) {
    display.textContent = currentAdminUser.email.split('@')[0];
  }
}

async function handleAdminLogin(e) {
  if (e) e.preventDefault();
  const email = document.getElementById('admin-email').value.trim();
  const password = document.getElementById('admin-password').value;
  const btn = document.getElementById('admin-login-btn');
  const errEl = document.getElementById('login-error-msg');

  if (!email || !password) {
    errEl.textContent = 'Please enter both email and password.';
    return;
  }

  const client = _getClient();
  if (!client) {
    errEl.textContent = 'Database client unavailable.';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Verifying credentials…';
  errEl.textContent = '';

  try {
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;

    // Check admin whitelist
    const { data: adminRecord, error: adminErr } = await client
      .from('admin_users')
      .select('user_id, email')
      .eq('user_id', data.user.id)
      .maybeSingle();

    if (adminErr) {
      Store.clearPrivateData();
      await client.auth.signOut();
      throw new Error(`Administrator verification failed: ${adminErr.message}`);
    }

    if (!adminRecord) {
      Store.clearPrivateData();
      await client.auth.signOut();
      throw new Error('Access Denied: Your account is not authorized as an administrator.');
    }

    currentAdminUser = adminRecord;
    const ok = await Store.init({ isAdmin: true });
    hideLoginOverlay();
    Utils.showToast('Signed in successfully as administrator.', 'success');
    if (ok) {
      renderSection(Utils.getCurrentSection());
    }
  } catch (err) {
    console.error('[handleAdminLogin]', err);
    errEl.textContent = err.message || 'Login failed. Please check credentials.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In as Administrator';
  }
}

async function handleAdminSignOut() {
  const client = _getClient();
  if (!client) return;
  try {
    await client.auth.signOut();
    currentAdminUser = null;
    Store.clearPrivateData();

    [
      '#admin-stats', '#admin-activity', '#admin-quick-leaderboard',
      '#admin-active-round', '#admin-teams-table', '#admin-rounds-list',
      '#admin-competition-settings-bar', '#admin-scores-table',
      '#admin-credits-table', '#admin-auctions-grid', '#admin-inventory-grid',
      '#admin-transactions-table', '#admin-leaderboard-table'
    ].forEach(sel => Utils.render(sel, ''));

    showLoginOverlay('You have been signed out.');
    Utils.showToast('Signed out.', 'info');
  } catch (err) {
    console.error('[handleAdminSignOut]', err);
  }
}

/** Re-render the currently visible section */
function renderSection(section) {
  if (!Store.isReady() && !Store.hasConnectionFailed()) {
    return; // Wait for initial store fetch
  }

  switch (section) {
    case 'dashboard':     renderDashboard(); break;
    case 'teams':         renderTeams(); break;
    case 'rounds':        renderRounds(); break;
    case 'scores':        renderScores(); break;
    case 'credits':       renderCredits(); break;
    case 'auctions':      renderAuctions(); break;
    case 'inventory':     renderInventory(); break;
    case 'transactions':  renderTransactions(); break;
    case 'leaderboard':   renderLeaderboard(); break;
  }
  updateHeaderBadge();
}

function updateHeaderBadge() {
  const activeRound = Store.getRounds().find(r => r.status === 'active');
  const el = document.querySelector('.top-header .badge-green, .top-header .badge-neutral');
  if (el && activeRound) {
    el.textContent = activeRound.name.split('—')[0].trim() + ' Active';
    el.className = 'badge badge-green';
  } else if (el) {
    el.textContent = 'No Active Round';
    el.className = 'badge badge-neutral';
  }
}


/* ================================================================
   DASHBOARD
   ================================================================ */
function renderDashboard() {
  const stats = Store.getAdminStats();

  Utils.render('#admin-stats', `
    <div class="stat-card accent-gold">
      <div class="stat-header"><span class="stat-label">Total Teams</span><span class="stat-icon">👥</span></div>
      <div class="stat-value">${stats.totalTeams}</div>
      <div class="stat-change positive">Registered participants</div>
    </div>
    <div class="stat-card accent-green">
      <div class="stat-header"><span class="stat-label">Active Round</span><span class="stat-icon">🎯</span></div>
      <div class="stat-value">${stats.completedRounds + (stats.activeRound ? 1 : 0)} / ${stats.totalRounds}</div>
      <div class="stat-change positive">${stats.activeRound ? stats.activeRound.name.split('—')[1]?.trim() || 'In Progress' : 'None active'}</div>
    </div>
    <div class="stat-card accent-blue">
      <div class="stat-header"><span class="stat-label">Credits in Circulation</span><span class="stat-icon">💰</span></div>
      <div class="stat-value">${Utils.formatCredits(stats.totalCreditsInCirculation)}</div>
      <div class="stat-change">Across all teams</div>
    </div>
    <div class="stat-card accent-red">
      <div class="stat-header"><span class="stat-label">Active Auctions</span><span class="stat-icon">🔨</span></div>
      <div class="stat-value">${stats.activeAuctions}</div>
      <div class="stat-change">${stats.totalItemsOwned} items held by teams</div>
    </div>
  `);

  // Recent activity
  const recentTx = Store.getTransactions().slice(0, 6);
  Utils.render('#admin-activity', `
    <div class="activity-list">
      ${recentTx.length === 0 ? '<div class="empty-state"><div class="empty-icon">📜</div><div class="empty-text">No transactions yet.</div></div>' :
      recentTx.map(tx => {
        const team = Store.getTeam(tx.teamId);
        const tName = team ? team.name : 'Team';
        const icon = tx.type === 'reward' ? '💰' : tx.type === 'auction' ? '🔨' : tx.type === 'usage' ? '⚡' : '🛒';
        const cls  = tx.type === 'reward' ? 'type-credit' : tx.type === 'auction' ? 'type-auction' : 'type-powerup';
        return `<div class="activity-item">
          <div class="activity-icon ${cls}">${icon}</div>
          <div class="activity-body">
            <div class="activity-text"><strong>${tName}</strong> — ${tx.description}</div>
            <div class="activity-time">${tx.timestamp} · ${Utils.formatCredits(tx.amount)}</div>
          </div>
        </div>`;
      }).join('')}
    </div>
  `);

  // Quick leaderboard
  const lb = Store.getLeaderboard().slice(0, 5);
  Utils.render('#admin-quick-leaderboard', `
    <table class="data-table">
      <thead><tr><th>Rank</th><th>Team</th><th>Score</th><th>Credits</th></tr></thead>
      <tbody>${lb.length === 0 ? '<tr><td colspan="4" style="text-align:center;padding:var(--sp-6);color:var(--text-muted);">No teams enrolled yet.</td></tr>' :
        lb.map(t => `<tr>
          <td>${Utils.rankCircle(t.rank)}</td>
          <td><div class="flex items-center gap-3">${Utils.teamAvatar(t)}<span>${t.name}</span></div></td>
          <td><strong>${Utils.formatNumber(t.totalScore)}</strong></td>
          <td>${Utils.formatCredits(t.credits)}</td>
        </tr>`).join('')}</tbody>
    </table>
  `);

  // Active round progress
  const activeRound = Store.getRounds().find(r => r.status === 'active');
  if (activeRound) {
    const teams = Store.getTeams();
    Utils.render('#admin-active-round', `
      <div class="flex items-center justify-between mb-4" style="flex-wrap:wrap;gap:var(--sp-3);">
        <div>
          <h3 style="color:var(--gold-primary);font-size:var(--text-lg);">${activeRound.name}</h3>
          <p class="text-muted" style="font-size:var(--text-sm);">
            Type: ${activeRound.type} · Max Score: ${activeRound.maxScore} · Questions: ${activeRound.questionCount || '—'} · Qualify: ${activeRound.qualificationLimit ? 'Top ' + activeRound.qualificationLimit : 'All Teams'}
          </p>
        </div>
        ${Utils.statusBadge(activeRound.status)}
      </div>
      <div class="stats-grid">${teams.length === 0 ? '<p style="color:var(--text-muted);">No teams enrolled yet.</p>' :
        teams.map(team => {
          const score = Store.getScore(team.id, activeRound.id) || 0;
          const pct = Math.round((score / activeRound.maxScore) * 100);
          return `<div style="display:flex;flex-direction:column;gap:var(--sp-2);">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">${Utils.teamAvatar(team)}<span style="font-size:var(--text-sm);font-weight:500;">${team.code}</span></div>
              <span style="font-size:var(--text-sm);font-weight:600;color:var(--gold-primary);">${score} / ${activeRound.maxScore}</span>
            </div>
            <div class="progress-bar"><div class="progress-fill" style="width:${pct}%;"></div></div>
          </div>`;
        }).join('')}</div>
    `);
  } else {
    Utils.render('#admin-active-round', '<div class="empty-state"><div class="empty-icon">🎯</div><div class="empty-text">No round is currently active.</div></div>');
  }
}


/* ================================================================
   TEAMS — Full CRUD
   ================================================================ */
function renderTeams() {
  const lb = Store.getLeaderboard();
  Utils.render('#admin-teams-table', `
    <div class="table-wrapper"><table class="data-table">
      <thead><tr><th>Team</th><th>Code</th><th>Members</th><th>Total Score</th><th>Credits</th><th>Rank</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>${lb.length === 0 ? '<tr><td colspan="8" style="text-align:center;padding:var(--sp-8);color:var(--text-muted);">No teams enrolled yet. Click "+ Add Team" to enroll teams.</td></tr>' :
        lb.map(t => `<tr>
          <td><div class="flex items-center gap-3">${Utils.teamAvatar(t)}
            <div><div style="font-weight:600;">${t.name}</div>
            <div style="font-size:var(--text-xs);color:var(--text-muted);font-style:italic;">${t.motto}</div></div></div></td>
          <td><span class="font-mono">${t.code}</span></td>
          <td>${t.members}</td>
          <td><strong>${Utils.formatNumber(t.totalScore)}</strong></td>
          <td>${Utils.formatCredits(t.credits)}</td>
          <td>${Utils.rankCircle(t.rank)}</td>
          <td>${t.isEliminated ? Utils.badge('Eliminated', 'red') : Utils.badge('Qualified', 'green')}</td>
          <td><div class="flex gap-2">
            <button class="btn btn-secondary btn-sm" onclick="showViewTeamModal('${t.id}')">View</button>
            <button class="btn btn-secondary btn-sm" onclick="showEditTeamModal('${t.id}')">Edit</button>
            <button class="btn btn-danger btn-sm" onclick="confirmRemoveTeam('${t.id}')">Remove</button>
          </div></td>
        </tr>`).join('')}</tbody>
    </table></div>
  `);
}

function showAddTeamModal() {
  Utils.showModal({
    title: 'Enroll New Team',
    body: teamFormHTML(),
    confirmText: 'Enroll Team',
    onConfirm: async () => {
      const name = document.getElementById('input-team-name').value.trim();
      const code = document.getElementById('input-team-code').value.trim();
      if (!name) { Utils.showToast('Team name is required.', 'error'); return; }
      if (!code) { Utils.showToast('Team code is required.', 'error'); return; }

      const res = await Store.addTeam({
        name, code,
        color: document.getElementById('input-team-color').value,
        motto: document.getElementById('input-team-motto').value,
        members: document.getElementById('input-team-members').value,
      });

      if (!res.ok) {
        Utils.showToast(res.error || 'Failed to add team.', 'error');
        return;
      }
      Utils.closeDynamicModal();
      Utils.showToast(`${name} enrolled successfully.`, 'success');
      renderSection('teams');
    },
  });
}

function showEditTeamModal(teamId) {
  const t = Store.getTeam(teamId);
  if (!t) return;
  Utils.showModal({
    title: `Edit — ${t.name}`,
    body: teamFormHTML(t),
    confirmText: 'Save Changes',
    onConfirm: async () => {
      const name = document.getElementById('input-team-name').value.trim();
      const code = document.getElementById('input-team-code').value.trim();
      if (!name) { Utils.showToast('Team name is required.', 'error'); return; }
      if (!code) { Utils.showToast('Team code is required.', 'error'); return; }

      const res = await Store.updateTeam(teamId, {
        name, code,
        color: document.getElementById('input-team-color').value,
        motto: document.getElementById('input-team-motto').value,
        members: document.getElementById('input-team-members').value,
      });

      if (!res.ok) {
        Utils.showToast(res.error || 'Update failed.', 'error');
        return;
      }
      Utils.closeDynamicModal();
      Utils.showToast('Team updated.', 'success');
      renderSection('teams');
    },
  });
}

function showViewTeamModal(teamId) {
  const t = Store.getTeam(teamId);
  if (!t) return;
  const totalScore = Store.getTeamTotalScore(teamId);
  const credits    = Store.getTeamCredits(teamId);
  const inv        = Store.getTeamInventory(teamId);
  const lb         = Store.getLeaderboard();
  const rank       = lb.find(x => x.id === teamId)?.rank || '—';
  const scores     = Store.getTeamScores(teamId);

  Utils.showModal({
    title: t.name,
    hideConfirm: true,
    cancelText: 'Close',
    body: `
      <div class="flex items-center gap-4 mb-6">${Utils.teamAvatar(t)}
        <div><div style="font-size:var(--text-lg);font-weight:700;">${t.name}</div>
        <div style="font-size:var(--text-xs);color:var(--text-muted);font-style:italic;">${t.motto || 'No motto'}</div></div>
      </div>
      <div class="detail-grid mb-6">
        <div class="detail-item"><span class="detail-label">Code</span><span class="detail-value">${t.code}</span></div>
        <div class="detail-item"><span class="detail-label">Members</span><span class="detail-value">${t.members}</span></div>
        <div class="detail-item"><span class="detail-label">Rank</span><span class="detail-value">#${rank}</span></div>
        <div class="detail-item"><span class="detail-label">Total Score</span><span class="detail-value" style="color:var(--gold-primary);">${Utils.formatNumber(totalScore)}</span></div>
        <div class="detail-item"><span class="detail-label">Credits</span><span class="detail-value">${Utils.formatCredits(credits)}</span></div>
        <div class="detail-item"><span class="detail-label">Items Held</span><span class="detail-value">${inv.reduce((s,i)=>s+i.qty,0)}</span></div>
      </div>
      <h4 style="margin-bottom:var(--sp-3);font-size:var(--text-sm);color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;">Round Scores</h4>
      ${scores.map(r => `<div class="flex items-center justify-between" style="padding:var(--sp-2) 0;border-bottom:1px solid var(--border-subtle);">
        <span style="font-size:var(--text-sm);">${r.name}</span>
        <span style="font-weight:600;color:${r.score !== null ? 'var(--gold-primary)' : 'var(--text-muted)'};">${r.score !== null ? r.score + ' / ' + r.maxScore : '—'}</span>
      </div>`).join('')}
    `,
  });
}

function confirmRemoveTeam(teamId) {
  const t = Store.getTeam(teamId);
  if (!t) return;
  Utils.showModal({
    title: 'Remove Team',
    danger: true,
    confirmText: 'Remove Permanently',
    body: `<p style="margin-bottom:var(--sp-3);">Are you sure you want to remove <strong>${t.name}</strong>?</p>
      <p style="font-size:var(--text-sm);color:var(--clr-danger);">This permanently deletes their scores, credits, and inventory records.</p>`,
    onConfirm: async () => {
      const res = await Store.removeTeam(teamId);
      Utils.closeDynamicModal();
      if (!res.ok) {
        Utils.showToast(res.error || 'Failed to remove team.', 'error');
        return;
      }
      Utils.showToast(`${t.name} has been removed.`, 'warning');
      renderSection('teams');
    },
  });
}

function teamFormHTML(team) {
  const t = team || {};
  return `
    <div class="form-group"><label>Team Name</label><input id="input-team-name" type="text" placeholder="e.g. Syndicate Alpha" value="${t.name || ''}"></div>
    <div class="form-row">
      <div class="form-group"><label>Team Code</label><input id="input-team-code" type="text" placeholder="e.g. SYN" maxlength="6" value="${t.code || ''}"></div>
      <div class="form-group"><label>Members</label><input id="input-team-members" type="number" placeholder="5" min="${Store.getConfig().minTeamMembers}" max="${Store.getConfig().maxTeamMembers}" value="${t.members || 5}"></div>
    </div>
    <div class="form-group"><label>Team Badge Colour</label><input id="input-team-color" type="color" value="${t.color || '#c9a84c'}" style="height:40px;padding:4px;"></div>
    <div class="form-group"><label>Motto / Slogan</label><input id="input-team-motto" type="text" placeholder="Underground motto" value="${t.motto || ''}"></div>
  `;
}


/* ================================================================
   ROUNDS — Full CRUD & Configuration
   ================================================================ */
function renderRounds() {
  const rounds = Store.getRounds();
  const cfg = Store.getConfig();
  const criteriaLabels = Object.fromEntries(cfg.availableTieBreakers.map(c => [c.key, c.label]));
  const activeTieLabel = cfg.tieBreakerEnabled
    ? (cfg.tieBreakerCriteria.length > 0
      ? cfg.tieBreakerCriteria.map((k, i) => `${i + 1}. ${criteriaLabels[k] || k}`).join(' → ')
      : 'Enabled (no criteria selected)')
    : 'Disabled (equal points share rank)';

  Utils.render('#admin-competition-settings-bar', `
    <div class="card">
      <div class="card-body" style="padding:var(--sp-4);">
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));gap:var(--sp-4);align-items:center;">
          <div>
            <div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Score → Credit Rate</div>
            <div style="font-weight:700;color:var(--gold-primary);margin-top:2px;">${cfg.conversionRate} credit(s) per point</div>
          </div>
          <div>
            <div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Cutoff Tie Mode</div>
            <div style="font-weight:600;margin-top:2px;">${cfg.qualificationCutoffMode === 'strict_limit' ? 'Strict Limit (Exact Count)' : 'Advance All Tied at Cutoff'}</div>
          </div>
          <div>
            <div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Tie-Break Priority</div>
            <div style="font-size:var(--text-xs);font-weight:600;color:var(--text-secondary);margin-top:2px;">${activeTieLabel}</div>
          </div>
        </div>
      </div>
    </div>
  `);

  Utils.render('#admin-rounds-list', `
    <div class="content-grid-3">${rounds.map(r => {
      const teamScores = Store.getScores().filter(s => s.roundId === r.id);
      const avgScore = teamScores.length > 0 ? Math.round(teamScores.reduce((s, x) => s + x.score, 0) / teamScores.length) : 0;
      const topEntry = [...teamScores].sort((a, b) => b.score - a.score)[0];
      const topTeam  = topEntry ? Store.getTeam(topEntry.teamId) : null;
      return `<div class="card">
        <div class="card-header"><h4>${r.name}</h4>${Utils.statusBadge(r.status)}</div>
        <div class="card-body">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-4);margin-bottom:var(--sp-4);">
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Type</div><div style="font-weight:600;margin-top:2px;">${r.type}</div></div>
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Max Score</div><div style="font-weight:600;margin-top:2px;">${r.maxScore}</div></div>
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Questions</div><div style="font-weight:600;margin-top:2px;">${r.questionCount || '—'}</div></div>
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Qualify Cutoff</div><div style="font-weight:600;margin-top:2px;color:var(--gold-primary);">${r.qualificationLimit ? 'Top ' + r.qualificationLimit : 'Final / No Cutoff'}</div></div>
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Avg Score</div><div style="font-weight:600;margin-top:2px;">${avgScore}</div></div>
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Top Team</div><div style="font-weight:600;margin-top:2px;color:var(--gold-primary);">${topTeam ? topTeam.code : '—'}</div></div>
          </div>
          <div class="flex gap-2 mb-2">
            <button class="btn btn-secondary btn-sm w-full" onclick="showViewRoundModal('${r.id}')">View</button>
            <button class="btn btn-secondary btn-sm w-full" onclick="showEditRoundModal('${r.id}')">Edit</button>
            <button class="btn btn-danger btn-sm w-full" onclick="confirmRemoveRound('${r.id}')">Delete</button>
          </div>
          <div class="flex gap-2">
            ${r.status === 'upcoming' ? `<button class="btn btn-primary btn-sm w-full" onclick="startRound('${r.id}')">Activate Round</button>` : ''}
            ${r.status === 'active' ? `<button class="btn btn-primary btn-sm w-full" onclick="completeRound('${r.id}')">Complete &amp; Qualify</button>` : ''}
            ${r.status === 'completed' ? `<button class="btn btn-secondary btn-sm w-full" onclick="finalizeRoundQualification('${r.id}')">Calculate Qualification</button>` : ''}
          </div>
        </div>
      </div>`;
    }).join('')}</div>
  `);
}

function showCreateRoundModal() {
  Utils.showModal({
    title: 'Create Competition Round',
    body: roundFormHTML(),
    confirmText: 'Create Round',
    onConfirm: async () => {
      const name = document.getElementById('input-round-name').value.trim();
      const type = document.getElementById('input-round-type').value;
      const maxScore = document.getElementById('input-round-max').value;
      const questionCount = document.getElementById('input-round-questions').value;
      const qualificationLimit = document.getElementById('input-round-qualify').value;
      if (!name) { Utils.showToast('Round name is required.', 'error'); return; }

      const res = await Store.addRound({ name, type, maxScore, questionCount, qualificationLimit });
      if (!res.ok) {
        Utils.showToast(res.error || 'Failed to create round.', 'error');
        return;
      }
      Utils.closeDynamicModal();
      Utils.showToast(`Round created.`, 'success');
      renderSection('rounds');
    },
  });
}

function showEditRoundModal(roundId) {
  const r = Store.getRound(roundId);
  if (!r) return;
  Utils.showModal({
    title: `Edit — ${r.name}`,
    body: roundFormHTML(r),
    confirmText: 'Save Changes',
    onConfirm: async () => {
      const name = document.getElementById('input-round-name').value.trim();
      const type = document.getElementById('input-round-type').value;
      const maxScore = document.getElementById('input-round-max').value;
      const questionCount = document.getElementById('input-round-questions').value;
      const qualificationLimit = document.getElementById('input-round-qualify').value;
      const status = document.getElementById('input-round-status').value;
      if (!name) { Utils.showToast('Round name is required.', 'error'); return; }

      const res = await Store.updateRound(roundId, { name, type, maxScore, questionCount, qualificationLimit, status });
      if (!res.ok) {
        Utils.showToast(res.error || 'Update failed.', 'error');
        return;
      }
      Utils.closeDynamicModal();
      Utils.showToast('Round updated.', 'success');
      renderSection('rounds');
    },
  });
}

function showViewRoundModal(roundId) {
  const r = Store.getRound(roundId);
  if (!r) return;
  const teamScores = Store.getScores().filter(s => s.roundId === roundId).sort((a, b) => b.score - a.score);
  const avgScore = teamScores.length > 0 ? Math.round(teamScores.reduce((s, x) => s + x.score, 0) / teamScores.length) : 0;

  Utils.showModal({
    title: r.name,
    hideConfirm: true,
    cancelText: 'Close',
    body: `
      <div class="flex items-center justify-between mb-4">
        <div>
          <div style="font-size:var(--text-lg);font-weight:700;">${r.name}</div>
          <div style="font-size:var(--text-sm);color:var(--text-muted);">Type: ${r.type}</div>
        </div>
        ${Utils.statusBadge(r.status)}
      </div>
      <div class="detail-grid mb-6">
        <div class="detail-item"><span class="detail-label">Status</span><span class="detail-value">${r.status}</span></div>
        <div class="detail-item"><span class="detail-label">Max Score</span><span class="detail-value" style="color:var(--gold-primary);">${r.maxScore}</span></div>
        <div class="detail-item"><span class="detail-label">Questions</span><span class="detail-value">${r.questionCount || '—'}</span></div>
        <div class="detail-item"><span class="detail-label">Qualification</span><span class="detail-value">${r.qualificationLimit ? 'Top ' + r.qualificationLimit : 'Final / No Cutoff'}</span></div>
        <div class="detail-item"><span class="detail-label">Scores Recorded</span><span class="detail-value">${teamScores.length} teams</span></div>
        <div class="detail-item"><span class="detail-label">Avg Score</span><span class="detail-value">${avgScore}</span></div>
      </div>
      <div class="flex items-center justify-between mb-3">
        <h4 style="font-size:var(--text-sm);color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;">Round Scores &amp; Server Qualification Status</h4>
        ${r.status === 'completed' ? `<button class="btn btn-secondary btn-sm" onclick="finalizeRoundQualification('${r.id}')">Recalculate</button>` : ''}
      </div>
      ${teamScores.length === 0 ? '<p style="font-size:var(--text-sm);color:var(--text-muted);">No scores recorded for this round yet.</p>' :
        teamScores.map(s => {
          const t = Store.getTeam(s.teamId);
          // Competition ranking for round display (1, 2, 2, 4)
          const roundRank = teamScores.findIndex(x => x.score === s.score) + 1;
          const statusBadgeHtml = r.status === 'completed'
            ? (s.isQualified ? '<span class="badge badge-green" style="font-size:0.65rem;">Qualified</span>' : '<span class="badge badge-red" style="font-size:0.65rem;">Eliminated</span>')
            : '<span class="badge badge-neutral" style="font-size:0.65rem;">Pending</span>';
          return `<div class="flex items-center justify-between" style="padding:var(--sp-2) 0;border-bottom:1px solid var(--border-subtle);gap:var(--sp-2);">
            <div class="flex items-center gap-2" style="min-width:0;">
              <span style="font-size:var(--text-xs);color:var(--text-muted);font-weight:600;min-width:24px;">#${roundRank}</span>
              ${t ? Utils.teamAvatar(t) : ''}
              <span style="font-size:var(--text-sm);font-weight:500;">${t ? t.name : 'Team'}</span>
              ${statusBadgeHtml}
            </div>
            <div class="flex items-center gap-2">
              <span style="font-weight:700;color:var(--gold-primary);">${s.score} / ${r.maxScore}</span>
              ${t ? `<button class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:var(--text-xs);" onclick="showOverrideQualificationModal('${t.id}','${r.id}')">Override</button>` : ''}
            </div>
          </div>`;
        }).join('')
      }
    `,
  });
}

function confirmRemoveRound(roundId) {
  const r = Store.getRound(roundId);
  if (!r) return;
  const hasScores = Store.getScores().some(s => s.roundId === roundId);
  if (hasScores) {
    Utils.showModal({
      title: 'Cannot Delete Round',
      hideConfirm: true,
      cancelText: 'Understood',
      body: `
        <p style="color:var(--clr-danger);font-weight:600;margin-bottom:var(--sp-2);">⚠ Deletion Blocked</p>
        <p style="font-size:var(--text-sm);color:var(--text-secondary);">
          Round <strong>${r.name}</strong> has recorded scores. Deleting rounds with competition data is prevented.
        </p>
      `,
    });
    return;
  }

  Utils.showModal({
    title: 'Delete Round',
    danger: true,
    confirmText: 'Delete Round',
    body: `<p>Delete round <strong>${r.name}</strong>?</p>`,
    onConfirm: async () => {
      const res = await Store.removeRound(roundId);
      Utils.closeDynamicModal();
      if (!res.ok) {
        Utils.showToast(res.error || 'Failed to delete round.', 'error');
        return;
      }
      Utils.showToast(`Round deleted.`, 'warning');
      renderSection('rounds');
    },
  });
}

async function startRound(roundId) {
  const res = await Store.updateRound(roundId, { status: 'active' });
  if (res.ok) {
    Utils.showToast('Round activated!', 'success');
    renderSection(Utils.getCurrentSection());
  }
}

async function completeRound(roundId) {
  const r = Store.getRound(roundId);
  if (!r) return;
  Utils.showModal({
    title: `Complete ${r.name}`,
    body: `<p>Mark this round as completed and calculate qualification (${r.qualificationLimit ? 'Top ' + r.qualificationLimit : 'No elimination cutoff'})?</p>
      <p style="font-size:var(--text-xs);color:var(--text-muted);margin-top:var(--sp-2);">If strict-limit mode encounters a tie at the cutoff boundary, you will be prompted to select from tied teams before any eliminations are finalized.</p>`,
    confirmText: 'Complete & Calculate',
    onConfirm: async () => {
      const updateRes = await Store.updateRound(roundId, { status: 'completed' });
      Utils.closeDynamicModal();
      if (!updateRes.ok) {
        Utils.showToast(updateRes.error || 'Failed to mark round completed.', 'error');
        return;
      }
      await finalizeRoundQualification(roundId);
    },
  });
}

async function finalizeRoundQualification(roundId) {
  const res = await Store.resolveRoundQualification(roundId);
  if (res.tieDetected && res.data) {
    showTieResolutionModal(roundId, res.data);
    return;
  }
  if (!res.ok) {
    Utils.showToast(res.error || 'Failed to calculate qualification.', 'error');
    renderSection(Utils.getCurrentSection());
    return;
  }
  const msg = res.data?.message || `Qualification applied: ${res.data?.qualified_count ?? 0} qualified, ${res.data?.eliminated_count ?? 0} eliminated.`;
  Utils.showToast(msg, 'success');
  renderSection(Utils.getCurrentSection());
}

function showTieResolutionModal(roundId, tieData) {
  const aboveTeams = tieData.above_boundary_teams || [];
  const tiedTeams = tieData.tied_teams || [];
  const slotsNeeded = tieData.slots_remaining_at_boundary || 0;
  const aboveIds = aboveTeams.map(t => t.team_id);

  Utils.showModal({
    title: `Manual Tie Resolution — ${tieData.round}`,
    confirmText: `Finalize Top ${tieData.limit}`,
    body: `
      <p style="font-size:var(--text-sm);color:var(--text-secondary);margin-bottom:var(--sp-3);">
        ${tieData.message || 'A tie occurred at the qualification boundary under strict-limit mode.'}
      </p>
      <div class="detail-grid mb-4">
        <div class="detail-item"><span class="detail-label">Cutoff Limit</span><span class="detail-value">Top ${tieData.limit}</span></div>
        <div class="detail-item"><span class="detail-label">Cutoff Score</span><span class="detail-value" style="color:var(--gold-primary);">${tieData.cutoff_score} pts</span></div>
        <div class="detail-item"><span class="detail-label">Auto-Qualified</span><span class="detail-value">${aboveTeams.length}</span></div>
        <div class="detail-item"><span class="detail-label">Slots Remaining</span><span class="detail-value" style="color:var(--gold-primary);">${slotsNeeded} of ${tiedTeams.length}</span></div>
      </div>

      ${aboveTeams.length > 0 ? `
        <div style="margin-bottom:var(--sp-4);">
          <div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;margin-bottom:var(--sp-2);">Automatically Qualified (Strictly Above Boundary)</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${aboveTeams.map(t => `<span class="badge badge-green">#${t.cand_rank} ${t.name} (${t.total_score} pts)</span>`).join('')}
          </div>
        </div>
      ` : ''}

      <div style="margin-bottom:var(--sp-2);display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Select Exactly ${slotsNeeded} Team(s) From Tied Boundary</span>
        <span id="tie-pick-counter" style="font-size:var(--text-xs);font-weight:700;color:var(--gold-primary);">0 / ${slotsNeeded} selected</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:240px;overflow-y:auto;">
        ${tiedTeams.map(t => `
          <label style="display:flex;align-items:center;justify-content:space-between;padding:var(--sp-2) var(--sp-3);background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-md);cursor:pointer;">
            <span class="flex items-center gap-2">
              <input type="checkbox" class="tie-boundary-checkbox" value="${t.team_id}" style="width:auto;">
              <strong>${t.name}</strong> <span style="font-size:var(--text-xs);color:var(--text-muted);">(${t.code})</span>
            </span>
            <span style="font-size:var(--text-xs);color:var(--text-secondary);">Score: ${t.total_score} · Credits: ${Utils.formatCredits(t.credits)}</span>
          </label>
        `).join('')}
      </div>
    `,
    afterShow: () => {
      const updateCounter = () => {
        const checked = document.querySelectorAll('.tie-boundary-checkbox:checked').length;
        const el = document.getElementById('tie-pick-counter');
        if (el) {
          el.textContent = `${checked} / ${slotsNeeded} selected`;
          el.style.color = checked === slotsNeeded ? 'var(--clr-success)' : 'var(--gold-primary)';
        }
      };
      document.querySelectorAll('.tie-boundary-checkbox').forEach(cb => {
        cb.addEventListener('change', updateCounter);
      });
    },
    onConfirm: async () => {
      const pickedIds = Array.from(document.querySelectorAll('.tie-boundary-checkbox:checked')).map(cb => cb.value);
      if (pickedIds.length !== slotsNeeded) {
        Utils.showToast(`Please select exactly ${slotsNeeded} team(s) from the tied boundary.`, 'error');
        return;
      }
      const manualQualifiedIds = [...aboveIds, ...pickedIds];
      const res = await Store.resolveRoundQualification(roundId, 'strict_limit', manualQualifiedIds);
      if (!res.ok) {
        Utils.showToast(res.error || 'Manual tie resolution failed.', 'error');
        return;
      }
      Utils.closeDynamicModal();
      Utils.showToast(`Qualification finalized: ${res.data?.qualified_count ?? manualQualifiedIds.length} qualified.`, 'success');
      renderSection(Utils.getCurrentSection());
    },
  });
}

function showOverrideQualificationModal(teamId, roundId) {
  const team = Store.getTeam(teamId);
  const round = Store.getRound(roundId);
  if (!team || !round) return;

  Utils.showModal({
    title: `Qualification Override — ${team.name}`,
    confirmText: 'Save Audited Override',
    body: `
      <p style="font-size:var(--text-sm);color:var(--text-secondary);margin-bottom:var(--sp-4);">
        Round: <strong>${round.name}</strong> · Current Status: ${team.isEliminated ? Utils.badge('Eliminated', 'red') : Utils.badge('Qualified', 'green')}
      </p>
      <div class="form-group">
        <label>New Qualification Status</label>
        <select id="override-qual-eliminated">
          <option value="false" ${!team.isEliminated ? 'selected' : ''}>Qualified (Active Contender)</option>
          <option value="true" ${team.isEliminated ? 'selected' : ''}>Eliminated</option>
        </select>
      </div>
      <div class="form-group">
        <label>Mandatory Audit Reason</label>
        <input id="override-qual-reason" type="text" placeholder="e.g. Judge appeal approved, tie-break ruling…">
      </div>
    `,
    onConfirm: async () => {
      const isEliminated = document.getElementById('override-qual-eliminated').value === 'true';
      const reason = document.getElementById('override-qual-reason').value.trim();
      if (!reason) {
        Utils.showToast('A non-empty audit reason is required.', 'error');
        return;
      }
      const res = await Store.setTeamQualificationStatus(teamId, roundId, isEliminated, reason);
      if (!res.ok) {
        Utils.showToast(res.error || 'Override failed.', 'error');
        return;
      }
      Utils.closeDynamicModal();
      Utils.showToast(`${team.name} status updated (${isEliminated ? 'Eliminated' : 'Qualified'}).`, 'success');
      renderSection(Utils.getCurrentSection());
    },
  });
}

function showCompetitionSettingsModal() {
  const cfg = Store.getConfig();
  const rounds = Store.getRounds();
  const allTieKeys = cfg.availableTieBreakers.map(c => c.key);
  const labelMap = Object.fromEntries(cfg.availableTieBreakers.map(c => [c.key, c.label]));

  // Build ordered list: currently configured criteria first, then remaining supported criteria
  let orderedCriteria = [
    ...cfg.tieBreakerCriteria.filter(k => allTieKeys.includes(k)),
    ...allTieKeys.filter(k => !cfg.tieBreakerCriteria.includes(k)),
  ];
  let enabledSet = new Set(cfg.tieBreakerCriteria);

  const renderTieBreakerList = () => {
    const container = document.getElementById('settings-tie-list');
    if (!container) return;
    container.innerHTML = orderedCriteria.map((key, idx) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:var(--sp-2) var(--sp-3);background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-md);gap:var(--sp-2);">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;text-transform:none;flex:1;">
          <input type="checkbox" class="tie-criterion-enable" data-key="${key}" ${enabledSet.has(key) ? 'checked' : ''} style="width:auto;">
          <span style="font-size:var(--text-sm);font-weight:500;">${labelMap[key]}</span>
        </label>
        <div class="flex gap-1">
          <button type="button" class="btn btn-ghost btn-sm tie-move-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} style="padding:2px 8px;">↑</button>
          <button type="button" class="btn btn-ghost btn-sm tie-move-down" data-idx="${idx}" ${idx === orderedCriteria.length - 1 ? 'disabled' : ''} style="padding:2px 8px;">↓</button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.tie-criterion-enable').forEach(cb => {
      cb.onchange = (e) => {
        if (e.target.checked) enabledSet.add(e.target.dataset.key);
        else enabledSet.delete(e.target.dataset.key);
      };
    });
    container.querySelectorAll('.tie-move-up').forEach(btn => {
      btn.onclick = () => {
        const i = parseInt(btn.dataset.idx, 10);
        if (i > 0) {
          [orderedCriteria[i - 1], orderedCriteria[i]] = [orderedCriteria[i], orderedCriteria[i - 1]];
          renderTieBreakerList();
        }
      };
    });
    container.querySelectorAll('.tie-move-down').forEach(btn => {
      btn.onclick = () => {
        const i = parseInt(btn.dataset.idx, 10);
        if (i < orderedCriteria.length - 1) {
          [orderedCriteria[i + 1], orderedCriteria[i]] = [orderedCriteria[i], orderedCriteria[i + 1]];
          renderTieBreakerList();
        }
      };
    });
  };

  Utils.showModal({
    title: 'Competition Settings',
    confirmText: 'Save Settings',
    body: `
      <div class="form-group">
        <label>Points-to-Credits Conversion Rate (Credits per Point)</label>
        <input id="settings-conversion-rate" type="number" min="0" step="0.01" value="${cfg.conversionRate !== null && cfg.conversionRate !== undefined ? cfg.conversionRate : 1.0}">
        <p style="font-size:var(--text-xs);color:var(--text-muted);margin-top:4px;">Provisional default is 1.0. Changes affect future score entries/corrections only.</p>
      </div>

      <div class="form-group">
        <label>Round Qualification Limits (0 = No Cutoff / Final Round)</label>
        <div class="form-row">
          ${rounds.map(r => `
            <div class="form-group" style="margin-bottom:var(--sp-2);">
              <label style="font-size:var(--text-xs);color:var(--text-secondary);">Round ${r.roundNumber}</label>
              <input class="settings-round-limit" data-round-id="${r.id}" data-orig="${r.qualificationLimit}" type="number" min="0" value="${r.qualificationLimit}">
            </div>
          `).join('')}
        </div>
      </div>

      <div class="form-group">
        <label>Qualification Cutoff Behavior</label>
        <select id="settings-cutoff-mode">
          <option value="advance_all_tied" ${cfg.qualificationCutoffMode === 'advance_all_tied' ? 'selected' : ''}>Advance All Tied (everyone tied at cutoff qualifies)</option>
          <option value="strict_limit" ${cfg.qualificationCutoffMode === 'strict_limit' ? 'selected' : ''}>Strict Limit (exact nominal count via tie-breakers or manual pick)</option>
        </select>
      </div>

      <div class="form-group" style="margin-bottom:var(--sp-2);">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;text-transform:none;">
          <input id="settings-tie-enabled" type="checkbox" ${cfg.tieBreakerEnabled ? 'checked' : ''} style="width:auto;">
          <strong>Enable Tie-Breakers on Leaderboard &amp; Qualification</strong>
        </label>
      </div>
      <div style="font-size:var(--text-xs);color:var(--text-muted);margin-bottom:var(--sp-2);">Select and order tie-breaker priority (top to bottom):</div>
      <div id="settings-tie-list" style="display:flex;flex-direction:column;gap:8px;"></div>
    `,
    afterShow: () => {
      renderTieBreakerList();
    },
    onConfirm: async () => {
      const rateRaw = document.getElementById('settings-conversion-rate').value;
      const conversionRate = Number(rateRaw);
      if (rateRaw === '' || isNaN(conversionRate) || conversionRate < 0) {
        Utils.showToast('Conversion rate must be a valid non-negative number.', 'error');
        return;
      }

      const cutoffMode = document.getElementById('settings-cutoff-mode').value;
      const tieBreakerEnabled = document.getElementById('settings-tie-enabled').checked;
      const tieBreakerCriteria = orderedCriteria.filter(k => enabledSet.has(k));

      const limitInputs = Array.from(document.querySelectorAll('.settings-round-limit'));
      for (const inp of limitInputs) {
        const val = parseInt(inp.value, 10);
        if (inp.value === '' || isNaN(val) || val < 0) {
          Utils.showToast('All round qualification limits must be non-negative integers.', 'error');
          return;
        }
      }

      const settingsRes = await Store.updateQualificationSettings({
        cutoffMode,
        tieBreakerEnabled,
        tieBreakerCriteria,
        conversionRate,
      });
      if (!settingsRes.ok) {
        Utils.showToast(settingsRes.error || 'Failed to save competition settings.', 'error');
        return;
      }

      for (const inp of limitInputs) {
        const val = parseInt(inp.value, 10);
        const orig = parseInt(inp.dataset.orig, 10);
        if (val !== orig) {
          const limRes = await Store.updateRoundQualificationLimit(inp.dataset.roundId, val);
          if (!limRes.ok) {
            Utils.showToast(limRes.error || 'Failed to update round qualification limit.', 'error');
            return;
          }
        }
      }

      Utils.closeDynamicModal();
      Utils.showToast('Competition settings updated.', 'success');
      renderSection(Utils.getCurrentSection());
    },
  });
}

function roundFormHTML(round) {
  const r = round || {};
  return `
    <div class="form-group">
      <label>Round Name</label>
      <input id="input-round-name" type="text" placeholder="e.g. Round 5 — The Heist" value="${r.name || ''}">
    </div>
    <div class="form-row">
      <div class="form-group">
        <label>Type</label>
        <select id="input-round-type">
          ${Store.CONFIG.roundTypes.map(t => `<option value="${t}" ${r.type === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label>Max Score</label>
        <input id="input-round-max" type="number" min="10" placeholder="100" value="${r.maxScore || 100}">
      </div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label>Question Count</label>
        <input id="input-round-questions" type="number" min="0" placeholder="e.g. 20 (0 for untracked)" value="${r.questionCount !== undefined ? r.questionCount : 0}">
      </div>
      <div class="form-group">
        <label>Qualification Cutoff (Top X)</label>
        <input id="input-round-qualify" type="number" min="0" placeholder="e.g. 4 (0 for all qualify)" value="${r.qualificationLimit !== undefined ? r.qualificationLimit : 0}">
      </div>
    </div>
    ${r.status ? `
      <div class="form-group">
        <label>Status</label>
        <select id="input-round-status">
          <option value="upcoming" ${r.status === 'upcoming' ? 'selected' : ''}>Upcoming</option>
          <option value="active" ${r.status === 'active' ? 'selected' : ''}>Active</option>
          <option value="completed" ${r.status === 'completed' ? 'selected' : ''}>Completed</option>
        </select>
      </div>
    ` : ''}
  `;
}


/* ================================================================
   SCORES — Option B: Round-Level Total Score Entry
   ================================================================ */
function renderScores() {
  const teams    = Store.getTeams();
  const rounds   = Store.getRounds().filter(r => r.status !== 'upcoming');
  const cfg      = Store.getConfig();
  const convRate = cfg.scoreToCreditRate !== undefined ? cfg.scoreToCreditRate : 1.0;

  Utils.render('#admin-scores-table', `
    <!-- Score entry form -->
    <div class="score-form-bar" style="flex-wrap:wrap;">
      <div class="form-group"><label>Team</label><select id="score-team-sel" onchange="updateScoreRatePreview()"><option value="">Select team…</option>${teams.map(t => `<option value="${t.id}">${t.name}</option>`).join('')}</select></div>
      <div class="form-group"><label>Round</label><select id="score-round-sel" onchange="updateScoreRatePreview()"><option value="">Select round…</option>${rounds.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}</select></div>
      <div class="form-group" style="max-width:120px;"><label>Total Score</label><input id="score-value-input" type="number" min="0" placeholder="0"></div>
      <button class="btn btn-primary" onclick="submitScore()" style="height:40px;">Set Score</button>
      <div id="score-rate-hint" style="width:100%;font-size:var(--text-xs);color:var(--text-muted);margin-top:4px;">
        Active conversion rate: <strong>${convRate}x</strong> credits per point. Existing scores retain their originally applied conversion rate on correction.
      </div>
    </div>

    <!-- Scores table -->
    <div class="table-wrapper"><table class="data-table">
      <thead><tr><th>Team</th>${rounds.map(r => `<th>${r.name.split('—')[0].trim()}</th>`).join('')}<th>Total Points</th></tr></thead>
      <tbody>${teams.length === 0 ? '<tr><td colspan="3" style="text-align:center;padding:var(--sp-6);color:var(--text-muted);">Enroll teams to enter scores.</td></tr>' :
        teams.map(team => {
          const total = Store.getTeamTotalScore(team.id);
          return `<tr><td><div class="flex items-center gap-3">${Utils.teamAvatar(team)}<span>${team.name}</span></div></td>
            ${rounds.map(r => {
              const rec = Store.getScoreRecord(team.id, r.id);
              const s = rec ? rec.score : null;
              const pct = s !== null ? Math.round((s / r.maxScore) * 100) : 0;
              const color = s === null ? 'var(--text-muted)' : pct >= 80 ? 'var(--clr-success)' : pct >= 50 ? 'var(--clr-warning)' : 'var(--clr-danger)';
              const rateNote = rec && rec.appliedConversionRate !== null && rec.appliedConversionRate !== undefined
                ? ` title="Credits awarded: ${rec.creditsAwarded ?? 0} @ ${rec.appliedConversionRate}x"`
                : '';
              return `<td${rateNote}><span style="color:${color};font-weight:600;cursor:pointer;" onclick="prefillScoreForm('${team.id}','${r.id}',${s !== null ? s : 0})">${s !== null ? s : '—'}</span> <span style="font-size:var(--text-xs);color:var(--text-muted);">/ ${r.maxScore}</span></td>`;
            }).join('')}
            <td><strong style="color:var(--gold-primary);">${Utils.formatNumber(total)}</strong></td>
          </tr>`;
        }).join('')}</tbody>
    </table></div>
  `);
}

function updateScoreRatePreview() {
  const teamId  = document.getElementById('score-team-sel')?.value;
  const roundId = document.getElementById('score-round-sel')?.value;
  const hintEl  = document.getElementById('score-rate-hint');
  if (!hintEl) return;

  const cfg      = Store.getConfig();
  const convRate = cfg.scoreToCreditRate !== undefined ? cfg.scoreToCreditRate : 1.0;
  const existing = (teamId && roundId) ? Store.getScoreRecord(teamId, roundId) : null;

  if (existing && existing.appliedConversionRate !== null && existing.appliedConversionRate !== undefined) {
    const awarded = existing.creditsAwarded !== null && existing.creditsAwarded !== undefined ? existing.creditsAwarded : 0;
    hintEl.innerHTML = `Existing score: <strong>${existing.score} pts</strong> (${Utils.formatCredits(awarded)} awarded at preserved rate <strong>${existing.appliedConversionRate}x</strong>). Corrections adjust credits using that preserved rate.`;
  } else {
    hintEl.innerHTML = `Active conversion rate: <strong>${convRate}x</strong> credits per point. Existing scores retain their originally applied conversion rate on correction.`;
  }
}

function prefillScoreForm(teamId, roundId, currentScore) {
  document.getElementById('score-team-sel').value = teamId;
  document.getElementById('score-round-sel').value = roundId;
  document.getElementById('score-value-input').value = currentScore;
  updateScoreRatePreview();
  document.getElementById('score-value-input').focus();
}

async function submitScore() {
  const teamId  = document.getElementById('score-team-sel').value;
  const roundId = document.getElementById('score-round-sel').value;
  const score   = document.getElementById('score-value-input').value;
  if (!teamId)  { Utils.showToast('Select a team.', 'error'); return; }
  if (!roundId) { Utils.showToast('Select a round.', 'error'); return; }
  if (score === '' || parseInt(score) < 0) { Utils.showToast('Enter a valid score.', 'error'); return; }

  const round = Store.getRound(roundId);
  if (round && parseInt(score, 10) > round.maxScore) {
    Utils.showToast(`Score (${score}) exceeds maximum allowable (${round.maxScore}) for ${round.name}.`, 'error');
    return;
  }

  const res = await Store.setScore(teamId, roundId, parseInt(score), 'Admin score entry');
  if (!res.ok) {
    Utils.showToast(res.error || 'Failed to record score.', 'error');
    return;
  }

  const team = Store.getTeam(teamId);
  const delta = res.data?.credit_delta;
  const appliedRate = res.data?.conversion_rate;
  const rateText = appliedRate !== undefined && appliedRate !== null ? ` @ ${appliedRate}x` : '';
  const deltaText = typeof delta === 'number' && delta !== 0
    ? ` (${delta > 0 ? '+' : ''}${Utils.formatCredits(delta)}${rateText})`
    : '';
  Utils.showToast(`Score updated for ${team ? team.name : 'team'}${deltaText}.`, 'success');
  renderScores();
}


/* ================================================================
   CREDITS — Balance Table & Adjustment
   ================================================================ */
function renderCredits() {
  const lb = Store.getLeaderboard();
  const maxCredits = Math.max(...lb.map(t => t.credits), 1);
  const totalCredits = lb.reduce((s, t) => s + t.credits, 0);
  const totalSpent   = Math.abs(Store.getTransactions().filter(tx => tx.amount < 0).reduce((s, tx) => s + tx.amount, 0));

  Utils.render('#admin-credits-table', `
    <div class="stats-grid mb-6">
      <div class="stat-card accent-gold"><div class="stat-header"><span class="stat-label">Total Credits</span><span class="stat-icon">💰</span></div><div class="stat-value">${Utils.formatCredits(totalCredits)}</div></div>
      <div class="stat-card accent-green"><div class="stat-header"><span class="stat-label">Avg per Team</span><span class="stat-icon">📊</span></div><div class="stat-value">${Utils.formatCredits(Math.round(totalCredits / (lb.length || 1)))}</div></div>
      <div class="stat-card accent-blue"><div class="stat-header"><span class="stat-label">Total Spent</span><span class="stat-icon">🛒</span></div><div class="stat-value">${Utils.formatCredits(totalSpent)}</div></div>
    </div>
    <div class="table-wrapper"><table class="data-table">
      <thead><tr><th>Team</th><th>Balance</th><th>Distribution</th><th>Actions</th></tr></thead>
      <tbody>${lb.length === 0 ? '<tr><td colspan="4" style="text-align:center;padding:var(--sp-6);color:var(--text-muted);">No teams enrolled yet.</td></tr>' :
        lb.sort((a, b) => b.credits - a.credits).map(t => {
          const pct = Math.round((t.credits / maxCredits) * 100);
          return `<tr>
            <td><div class="flex items-center gap-3">${Utils.teamAvatar(t)}<span>${t.name}</span></div></td>
            <td><strong style="color:var(--gold-primary);">${Utils.formatCredits(t.credits)}</strong></td>
            <td style="min-width:200px;"><div class="progress-bar" style="height:8px;"><div class="progress-fill" style="width:${pct}%;"></div></div></td>
            <td><div class="flex gap-2">
              <button class="btn btn-secondary btn-sm" onclick="showAdjustCreditsModal('${t.id}','add')">+ Add</button>
              <button class="btn btn-ghost btn-sm" onclick="showAdjustCreditsModal('${t.id}','deduct')">− Deduct</button>
            </div></td>
          </tr>`;
        }).join('')}</tbody>
    </table></div>
  `);
}

function showAdjustCreditsModal(teamId, action) {
  const team = Store.getTeam(teamId);
  if (!team) return;
  const isAdd = action === 'add';
  const balance = Store.getTeamCredits(teamId);

  Utils.showModal({
    title: `${isAdd ? 'Add Credits to' : 'Deduct Credits from'} ${team.name}`,
    confirmText: isAdd ? 'Confirm Credit Addition' : 'Confirm Credit Deduction',
    danger: !isAdd,
    body: `
      <p style="margin-bottom:var(--sp-4);font-size:var(--text-sm);color:var(--text-secondary);">Current balance: <strong style="color:var(--gold-primary);">${Utils.formatCredits(balance)}</strong></p>
      <div class="form-group"><label>Amount</label><input id="input-credit-amount" type="number" min="1" placeholder="Enter amount"></div>
      <div class="form-group"><label>Reason / Description</label><input id="input-credit-reason" type="text" placeholder="e.g. Round reward, clinical bonus, penalty…"></div>
    `,
    onConfirm: async () => {
      const raw = parseInt(document.getElementById('input-credit-amount').value);
      if (!raw || raw <= 0) { Utils.showToast('Enter a valid positive amount.', 'error'); return; }
      const amount = isAdd ? raw : -raw;
      const reason = document.getElementById('input-credit-reason').value.trim();

      if (!isAdd && raw > balance) {
        Utils.showToast(`Cannot deduct more than the current balance (${Utils.formatCredits(balance)}).`, 'error');
        return;
      }

      const res = await Store.adjustCredits(teamId, amount, reason || (isAdd ? 'Admin credit addition' : 'Admin credit deduction'));
      Utils.closeDynamicModal();
      if (!res.ok) {
        Utils.showToast(res.error || 'Failed to adjust credits.', 'error');
        return;
      }
      Utils.showToast(`${Utils.formatCredits(Math.abs(amount))} ${isAdd ? 'added to' : 'deducted from'} ${team.name}.`, 'success');
      renderSection('credits');
    },
  });
}


/* ================================================================
   AUCTIONS — Oral Auction Workflow
   ================================================================ */
function renderAuctions() {
  const auctions = Store.getAuctionDetails();
  Utils.render('#admin-auctions-grid', `
    <div class="content-grid-3">${auctions.length === 0 ? '<div class="empty-state full-width"><div class="empty-icon">🔨</div><div class="empty-text">No auctions scheduled yet. Click "+ New Auction" to create an oral auction.</div></div>' :
      auctions.map(a => {
        const sv = a.status === 'active' ? 'green' : a.status === 'completed' ? 'neutral' : 'blue';
        return `<div class="auction-card">
          <div class="flex items-center justify-between">
            <span style="font-size:1.5rem;">${a.item.icon}</span>
            ${Utils.badge(a.status, sv)}
          </div>
          <div class="auction-title">${a.item.name}</div>
          <div class="auction-meta">
            ${Utils.rarityBadge(a.item.rarity)}
            <span>${a.item.category}</span>
            <span>${a.item.singleUse ? '⚡ Single-use' : '🔄 Multi-use'}</span>
          </div>
          <p style="font-size:var(--text-xs);color:var(--text-muted);line-height:1.4;">${a.item.description}</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-3);margin-top:var(--sp-2);">
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);">Starting Bid</div><div style="font-weight:600;">${Utils.formatCredits(a.startingBid)}</div></div>
            <div><div style="font-size:var(--text-xs);color:var(--text-muted);">${a.status === 'completed' ? 'Winning Bid' : 'Min Bid'}</div><div style="font-weight:600;color:var(--gold-primary);">${Utils.formatCredits(a.currentBid)}</div></div>
          </div>
          ${a.winner ? `<div style="font-size:var(--text-xs);color:var(--clr-success);margin-top:var(--sp-2);">Won by: <strong>${a.winner.name}</strong></div>` : ''}
          <div class="flex gap-2 mt-4">
            ${a.status === 'active' ? `<button class="btn btn-primary btn-sm w-full" onclick="showResolveAuctionModal('${a.id}')">Record Winning Bid</button>` : ''}
            ${a.status === 'upcoming' ? `<button class="btn btn-primary btn-sm w-full" onclick="handleStartAuction('${a.id}')">Start Auction</button>` : ''}
            ${a.status === 'upcoming' ? `<button class="btn btn-danger btn-sm" onclick="confirmRemoveAuction('${a.id}')">Cancel</button>` : ''}
          </div>
        </div>`;
      }).join('')}</div>
  `);
}

async function handleStartAuction(auctionId) {
  const res = await Store.startAuction(auctionId);
  if (res.ok) {
    Utils.showToast('Auction is now active for oral bidding!', 'success');
    renderSection('auctions');
  }
}

function confirmRemoveAuction(auctionId) {
  Utils.showModal({
    title: 'Cancel Auction',
    danger: true,
    confirmText: 'Cancel Auction',
    body: '<p>Are you sure you want to cancel this scheduled auction?</p>',
    onConfirm: async () => {
      const res = await Store.removeAuction(auctionId);
      Utils.closeDynamicModal();
      if (res.ok) {
        Utils.showToast('Auction cancelled.', 'warning');
        renderSection('auctions');
      } else {
        Utils.showToast(res.error, 'error');
      }
    },
  });
}

function showCreateAuctionModal() {
  const catalog = Store.getInventoryItems();
  if (catalog.length === 0) {
    Utils.showToast('Please add items to the catalog first.', 'warning');
    return;
  }

  Utils.showModal({
    title: 'Schedule Oral Auction',
    confirmText: 'Schedule Auction',
    body: `
      <p style="font-size:var(--text-sm);color:var(--text-secondary);margin-bottom:var(--sp-4);">
        Select an item from the catalog to put up for oral auction.
      </p>
      <div class="form-group">
        <label>Item to Auction</label>
        <select id="auction-item-sel">
          ${catalog.map(i => `<option value="${i.id}" data-cost="${i.cost}">${i.icon} ${i.name} (${i.rarity} ${i.category}) — Base: ${Utils.formatCredits(i.cost)}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label>Starting / Minimum Bid (Credits)</label>
        <input id="auction-start-bid" type="number" min="0" value="${catalog[0]?.cost || 500}">
      </div>
    `,
    onConfirm: async () => {
      const itemId = document.getElementById('auction-item-sel').value;
      const startingBid = document.getElementById('auction-start-bid').value;
      const res = await Store.createAuction({ itemId, startingBid });
      Utils.closeDynamicModal();
      if (res.ok) {
        Utils.showToast('New auction created and ready to start!', 'success');
        renderSection('auctions');
      } else {
        Utils.showToast(res.error, 'error');
      }
    },
    afterShow: () => {
      const itemSel = document.getElementById('auction-item-sel');
      itemSel.addEventListener('change', () => {
        const cost = itemSel.selectedOptions[0]?.getAttribute('data-cost');
        if (cost) document.getElementById('auction-start-bid').value = cost;
      });
    },
  });
}

function showResolveAuctionModal(auctionId) {
  const auction = Store.getAuction(auctionId);
  if (!auction) return;
  const item  = Store.getInventoryItem(auction.itemId);
  const teams = Store.getTeams();
  const eligibleTeams = teams.filter(t => !t.isEliminated && t.isActive !== false);

  if (eligibleTeams.length === 0) {
    Utils.showToast('No active, non-eliminated teams eligible to participate in auctions.', 'error');
    return;
  }

  const orderedTeams = [...eligibleTeams, ...teams.filter(t => t.isEliminated || t.isActive === false)];
  const minRequiredBid = Math.max(auction.startingBid || 0, auction.currentBid || 0);

  Utils.showModal({
    title: `Record Winning Bid: ${item ? item.name : '?'}`,
    confirmText: 'Confirm Purchase',
    body: `
      <div style="background:var(--bg-surface);padding:var(--sp-3);border-radius:var(--radius-md);margin-bottom:var(--sp-4);">
        <div class="flex items-center gap-2">
          <span style="font-size:1.4rem;">${item?.icon || '📦'}</span>
          <div>
            <div style="font-weight:600;">${item?.name || 'Item'}</div>
            <div style="font-size:var(--text-xs);color:var(--text-muted);">${item?.rarity} ${item?.category}</div>
          </div>
        </div>
      </div>

      <div class="form-group"><label>Winning Team (Oral Auction Winner)</label>
        <select id="auction-winner-sel">${orderedTeams.map(t => `<option value="${t.id}" ${t.isEliminated ? 'disabled' : ''}>${t.name} — Balance: ${Utils.formatCredits(Store.getTeamCredits(t.id))}${t.isEliminated ? ' [Eliminated]' : ''}</option>`).join('')}</select>
      </div>
      <div class="form-group"><label>Final Winning Bid Amount (Credits)</label>
        <input id="auction-bid-input" type="number" min="${minRequiredBid}" value="${minRequiredBid}">
      </div>
      <div id="auction-balance-indicator"></div>
      <p style="font-size:var(--text-xs);color:var(--text-muted);margin-top:var(--sp-3);">
        Losing teams are not charged. Only the winning team has credits deducted and the item added to inventory.
      </p>
    `,
    onConfirm: async () => {
      const winnerId = document.getElementById('auction-winner-sel').value;
      const bid      = document.getElementById('auction-bid-input').value;
      if (!winnerId) { Utils.showToast('Select a winning team.', 'error'); return; }

      const result = await Store.resolveAuction(auctionId, winnerId, bid);
      if (!result.ok) { Utils.showToast(result.error, 'error'); return; }

      const winner = Store.getTeam(winnerId);
      Utils.closeDynamicModal();
      Utils.showToast(`${item.name} awarded to ${winner ? winner.name : 'team'}!`, 'success');
      renderSection('auctions');
    },
    afterShow: () => {
      const updateIndicator = () => {
        const winnerId = document.getElementById('auction-winner-sel').value;
        const bid = parseInt(document.getElementById('auction-bid-input').value) || 0;
        const el  = document.getElementById('auction-balance-indicator');
        if (!winnerId || !el) return;
        const balance = Store.getTeamCredits(winnerId);
        const ok = balance >= bid;
        el.className = `balance-indicator ${ok ? 'ok' : 'insufficient'}`;
        el.innerHTML = ok
          ? `✓ Balance after deduction: ${Utils.formatCredits(balance - bid)}`
          : `⚠ Insufficient credits — deficit of ${Utils.formatCredits(bid - balance)}`;
      };
      document.getElementById('auction-winner-sel').addEventListener('change', updateIndicator);
      document.getElementById('auction-bid-input').addEventListener('input', updateIndicator);
      updateIndicator();
    },
  });
}


/* ================================================================
   INVENTORY — Team Inventories, Catalog & Usage History
   ================================================================ */
let inventoryCurrentTab = 'teams';

function renderInventory() {
  const allInv = Store.getAllTeamInventories();
  const teams  = Store.getTeams();
  const usageHistory = Store.getUsageHistory();

  const filterEl = document.getElementById('inv-filter-team');
  const filterTeamId = filterEl ? filterEl.value : '';
  const filtered = filterTeamId ? allInv.filter(x => x.teamId === filterTeamId) : allInv;

  Utils.render('#admin-inventory-grid', `
    <div class="tabs mb-4">
      <div class="tab ${inventoryCurrentTab === 'teams' ? 'active' : ''}" onclick="switchInventoryTab('teams')">Active Team Inventories (${allInv.length})</div>
      <div class="tab ${inventoryCurrentTab === 'history' ? 'active' : ''}" onclick="switchInventoryTab('history')">Item Usage History (${usageHistory.length})</div>
    </div>

    ${inventoryCurrentTab === 'teams' ? `
      <div class="filter-bar">
        <div class="form-group" style="margin-bottom:0;min-width:200px;">
          <select id="inv-filter-team" onchange="renderInventory()" style="padding:var(--sp-2) var(--sp-3);">
            <option value="">All Teams</option>
            ${teams.map(t => `<option value="${t.id}" ${t.id === filterTeamId ? 'selected' : ''}>${t.name}</option>`).join('')}
          </select>
        </div>
      </div>

      ${filtered.length === 0
        ? '<div class="empty-state"><div class="empty-icon">📦</div><div class="empty-text">No active items held by teams.</div></div>'
        : `<div class="table-wrapper"><table class="data-table">
          <thead><tr><th>Team</th><th>Item</th><th>Category</th><th>Rarity</th><th>Rule</th><th>Qty</th><th>Acquired Via</th><th>Actions</th></tr></thead>
          <tbody>${filtered.map(x => `<tr>
            <td><div class="flex items-center gap-2">${Utils.teamAvatar(x.team)}<span>${x.team.name}</span></div></td>
            <td><div class="flex items-center gap-2"><span style="font-size:1.2rem;">${x.item.icon}</span><span style="font-weight:500;">${x.item.name}</span></div></td>
            <td>${Utils.badge(x.item.category, x.item.category === 'power-up' ? 'blue' : 'gold')}</td>
            <td>${Utils.rarityBadge(x.item.rarity)}</td>
            <td><span style="font-size:var(--text-xs);color:var(--text-muted);">${x.item.singleUse ? '⚡ Single-use' : '🔄 Multi-use'}</span></td>
            <td><strong style="color:var(--gold-primary);">${x.qty}</strong></td>
            <td>${x.acquiredVia}</td>
            <td>
              ${x.item.category === 'power-up'
                ? `<button class="btn btn-secondary btn-sm" onclick="confirmMarkUsed('${x.teamId}','${x.itemId}')">Mark Used</button>`
                : `<span style="font-size:var(--text-xs);color:var(--text-muted);">Clue</span>`}
            </td>
          </tr>`).join('')}</tbody>
        </table></div>`}
    ` : `
      <div class="table-wrapper"><table class="data-table">
        <thead><tr><th>Time Used</th><th>Team</th><th>Item</th><th>Category</th><th>Result</th></tr></thead>
        <tbody>${usageHistory.length === 0 ? '<tr><td colspan="5" style="text-align:center;padding:var(--sp-6);color:var(--text-muted);">No items consumed yet.</td></tr>' :
          usageHistory.map(u => {
            const t = Store.getTeam(u.teamId);
            const item = Store.getInventoryItem(u.itemId);
            return `<tr>
              <td style="font-family:var(--font-mono);font-size:var(--text-xs);">${u.timestamp}</td>
              <td><div class="flex items-center gap-2">${t ? Utils.teamAvatar(t) : ''}<span>${t ? t.name : 'Team'}</span></div></td>
              <td><span style="font-size:1.1rem;margin-right:6px;">${item ? item.icon : '📦'}</span><strong>${item ? item.name : 'Item'}</strong></td>
              <td>${item ? Utils.badge(item.category, item.category === 'power-up' ? 'blue' : 'gold') : '—'}</td>
              <td><span class="badge badge-neutral">Consumed</span></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
    `}

    <div class="flex items-center justify-between mt-6 mb-4">
      <h4 style="font-size:var(--text-sm);color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;">Black Market Item Catalog</h4>
      <button class="btn btn-secondary btn-sm" onclick="showCreateItemModal()">+ Create New Catalog Item</button>
    </div>
    <div class="content-grid-3">${Store.getInventoryItems().map(item => {
      const owned = Store.getAllTeamInventories().filter(x => x.itemId === item.id).reduce((s, x) => s + x.qty, 0);
      return `<div class="inventory-item" style="flex-direction:column;align-items:flex-start;gap:var(--sp-3);">
        <div class="flex items-center gap-3 w-full">
          <div class="item-icon" style="background:${item.category === 'power-up' ? 'var(--clr-info-bg)' : 'var(--gold-muted)'};color:${item.category === 'power-up' ? 'var(--clr-info)' : 'var(--gold-primary)'};">${item.icon}</div>
          <div class="item-info">
            <div class="item-name">${item.name}</div>
            <div class="item-desc">${item.description}</div>
          </div>
        </div>
        <div class="flex items-center justify-between w-full" style="padding-top:var(--sp-2);border-top:1px solid var(--border-subtle);">
          <div class="flex gap-2 items-center">
            ${Utils.rarityBadge(item.rarity)}
            <span class="badge badge-neutral">${item.category}</span>
            <span style="font-size:var(--text-xs);color:var(--text-muted);">${item.singleUse ? 'Single-use' : 'Multi-use'}</span>
          </div>
          <div style="text-align:right;">
            <div style="font-size:var(--text-xs);color:var(--text-muted);">Base: ${Utils.formatCredits(item.cost)}</div>
            <div style="font-size:var(--text-xs);color:var(--text-secondary);">${owned} owned</div>
          </div>
        </div>
      </div>`;
    }).join('')}</div>
  `);
}

function switchInventoryTab(tab) {
  inventoryCurrentTab = tab;
  renderInventory();
}

function showCreateItemModal() {
  Utils.showModal({
    title: 'Create Catalog Item',
    confirmText: 'Add to Catalog',
    body: `
      <div class="form-group"><label>Item Name</label><input id="input-item-name" type="text" placeholder="e.g. Diagnostic Bioscanner"></div>
      <div class="form-row">
        <div class="form-group"><label>Category</label><select id="input-item-category"><option value="power-up">Power-up</option><option value="clue">Clue</option></select></div>
        <div class="form-group"><label>Rarity</label><select id="input-item-rarity"><option value="common">Common</option><option value="uncommon">Uncommon</option><option value="rare">Rare</option><option value="legendary">Legendary</option></select></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Icon (Emoji)</label><input id="input-item-icon" type="text" value="📦"></div>
        <div class="form-group"><label>Base Cost / Min Bid</label><input id="input-item-cost" type="number" min="0" value="500"></div>
      </div>
      <div class="form-group"><label>Description</label><textarea id="input-item-desc" rows="2" placeholder="Item effect or clue content..."></textarea></div>
      <div class="form-group">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;text-transform:none;">
          <input id="input-item-singleuse" type="checkbox" checked style="width:auto;"> Single-use (consumed when marked as used)
        </label>
      </div>
    `,
    onConfirm: async () => {
      const name = document.getElementById('input-item-name').value.trim();
      const category = document.getElementById('input-item-category').value;
      const rarity = document.getElementById('input-item-rarity').value;
      const icon = document.getElementById('input-item-icon').value.trim() || '📦';
      const cost = document.getElementById('input-item-cost').value;
      const description = document.getElementById('input-item-desc').value.trim();
      const singleUse = document.getElementById('input-item-singleuse').checked;

      if (!name) { Utils.showToast('Item name is required.', 'error'); return; }

      const res = await Store.addInventoryItem({ name, category, rarity, icon, cost, description, singleUse });
      if (res.ok) {
        Utils.closeDynamicModal();
        Utils.showToast(`"${name}" added to item catalog.`, 'success');
        renderSection('inventory');
      } else {
        Utils.showToast(res.error || 'Failed to add item.', 'error');
      }
    },
  });
}

function confirmMarkUsed(teamId, itemId) {
  const team = Store.getTeam(teamId);
  const item = Store.getInventoryItem(itemId);
  if (!team || !item) return;

  Utils.showModal({
    title: 'Mark Power-up as Used',
    confirmText: 'Confirm Consumption',
    body: `
      <p>Confirm that <strong>${team.name}</strong> is consuming <strong>${item.name}</strong>?</p>
      <div style="background:var(--bg-surface);padding:var(--sp-3);border-radius:var(--radius-md);margin-top:var(--sp-3);">
        <div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Effect</div>
        <div style="font-size:var(--text-sm);color:var(--text-primary);margin-top:2px;">${item.description}</div>
      </div>
      <p style="font-size:var(--text-xs);color:var(--text-muted);margin-top:var(--sp-3);">
        This decrements 1 unit from inventory and writes to the permanent audit trail.
      </p>
    `,
    onConfirm: async () => {
      const res = await Store.markItemUsed(teamId, itemId);
      Utils.closeDynamicModal();
      if (res.ok) {
        Utils.showToast(`${item.name} consumed by ${team.name}.`, 'success');
        renderSection('inventory');
      } else {
        Utils.showToast(res.error || 'Consumption failed.', 'error');
      }
    },
  });
}


/* ================================================================
   TRANSACTIONS — Filterable Table with Context Details
   ================================================================ */
function renderTransactions() {
  const teams = Store.getTeams();
  const filterTeamEl = document.getElementById('tx-filter-team');
  const filterTypeEl = document.getElementById('tx-filter-type');
  const filterTeam = filterTeamEl ? filterTeamEl.value : '';
  const filterType = filterTypeEl ? filterTypeEl.value : '';

  if (filterTeamEl) {
    const prev = filterTeamEl.value;
    filterTeamEl.innerHTML = `<option value="">All Teams</option>${teams.map(t => `<option value="${t.id}" ${t.id === prev ? 'selected' : ''}>${t.name}</option>`).join('')}`;
  }
  if (filterTypeEl) {
    const prev = filterTypeEl.value;
    filterTypeEl.innerHTML = `<option value="">All Types</option><option value="purchase" ${prev==='purchase'?'selected':''}>Purchase</option><option value="auction" ${prev==='auction'?'selected':''}>Auction</option><option value="reward" ${prev==='reward'?'selected':''}>Reward</option><option value="deduction" ${prev==='deduction'?'selected':''}>Deduction</option><option value="usage" ${prev==='usage'?'selected':''}>Usage</option>`;
  }

  const filters = {};
  if (filterTeam) filters.teamId = filterTeam;
  if (filterType) filters.type   = filterType;
  const txns = Store.getTransactions(Object.keys(filters).length ? filters : null);

  Utils.render('#admin-transactions-table', `
    <div class="table-wrapper"><table class="data-table">
      <thead><tr><th>Time</th><th>Team</th><th>Type</th><th>Description / Context</th><th>Amount</th></tr></thead>
      <tbody>${txns.length === 0 ? '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:var(--sp-8);">No transactions recorded.</td></tr>' :
      txns.map(tx => {
        const team = Store.getTeam(tx.teamId);
        const tName = team ? team.name : 'Team';
        const typeVar = { reward: 'green', auction: 'red', purchase: 'blue', deduction: 'red', usage: 'neutral' };
        const amtColor = tx.amount > 0 ? 'var(--clr-success)' : tx.amount < 0 ? 'var(--clr-danger)' : 'var(--text-muted)';

        let contextTag = '';
        if (tx.roundId) {
          const r = Store.getRound(tx.roundId);
          if (r) contextTag = ` <span class="badge badge-neutral" style="font-size:0.7rem;">${r.name.split('—')[0].trim()}</span>`;
        }
        if (tx.itemId) {
          const it = Store.getInventoryItem(tx.itemId);
          if (it) contextTag = ` <span class="badge badge-gold" style="font-size:0.7rem;">${it.icon} ${it.name}</span>`;
        }

        return `<tr>
          <td style="font-family:var(--font-mono);font-size:var(--text-xs);">${tx.timestamp}</td>
          <td><div class="flex items-center gap-2">${team ? Utils.teamAvatar(team) : ''}<span>${tName}</span></div></td>
          <td>${Utils.badge(tx.type, typeVar[tx.type] || 'neutral')}</td>
          <td>${tx.description}${contextTag}</td>
          <td style="font-weight:700;color:${amtColor};font-family:var(--font-mono);">${tx.amount !== 0 ? (tx.amount > 0 ? '+' : '') + Utils.formatCredits(tx.amount) : '—'}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
  `);
}

function setupTransactionFilters() {
  const teamSel = document.getElementById('tx-filter-team');
  const typeSel = document.getElementById('tx-filter-type');
  if (teamSel) teamSel.onchange = () => renderTransactions();
  if (typeSel) typeSel.onchange = () => renderTransactions();
}
document.addEventListener('DOMContentLoaded', setupTransactionFilters);


/* ================================================================
   LEADERBOARD — Auto-Updated
   ================================================================ */
function renderLeaderboard() {
  const lb = Store.getLeaderboard();
  const topScore = lb[0]?.totalScore || 1;
  Utils.render('#admin-leaderboard-table', `
    <div class="stats-grid mb-6">${lb.slice(0, 3).map((t, i) => {
      const medals = ['🥇', '🥈', '🥉'];
      return `<div class="stat-card ${i === 0 ? 'accent-gold' : ''}">
        <div class="stat-header"><span style="font-size:1.5rem;">${medals[i]}</span>${Utils.teamAvatar(t)}</div>
        <div style="font-family:var(--font-heading);font-size:var(--text-lg);color:var(--gold-primary);margin-top:var(--sp-2);">${t.name}</div>
        <div class="stat-value">${Utils.formatNumber(t.totalScore)} pts</div>
        <div style="font-size:var(--text-xs);color:var(--text-muted);">${Utils.formatCredits(t.credits)} credits</div>
      </div>`;
    }).join('')}</div>
    <div class="table-wrapper"><table class="data-table">
      <thead><tr><th>Rank</th><th>Team</th><th>Total Score</th><th>Credits</th><th>Progress</th></tr></thead>
      <tbody>${lb.length === 0 ? '<tr><td colspan="5" style="text-align:center;padding:var(--sp-6);color:var(--text-muted);">Enroll teams to populate leaderboard.</td></tr>' :
        lb.map(t => {
          const pct = Math.round((t.totalScore / topScore) * 100);
          return `<tr>
            <td>${Utils.rankCircle(t.rank)}</td>
            <td><div class="flex items-center gap-3">${Utils.teamAvatar(t)}<div><div style="font-weight:600;">${t.name}</div><div style="font-size:var(--text-xs);color:var(--text-muted);">${t.code}</div></div></div></td>
            <td><strong>${Utils.formatNumber(t.totalScore)}</strong></td>
            <td>${Utils.formatCredits(t.credits)}</td>
            <td style="min-width:180px;"><div class="progress-bar" style="height:6px;"><div class="progress-fill" style="width:${pct}%;"></div></div></td>
          </tr>`;
        }).join('')}</tbody>
    </table></div>
  `);
}
