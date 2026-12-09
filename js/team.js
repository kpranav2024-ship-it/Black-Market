/* ============================================================
   BLACK MARKET GAME — Team Portal Logic (Reactive & Public)
   Reads from the central Store. Updates on team switch or
   realtime Supabase broadcast. Completely public (no login).
   ============================================================ */

let currentTeamId = null;

document.addEventListener('DOMContentLoaded', async () => {
  Utils.setupSidebar();
  Utils.setupNavigation(renderSection);

  // Listen to live realtime data changes from Supabase
  Store.on(() => {
    populateTeamSelector();
    renderAll();
  });

  // Initialize store in explicit public read-only mode
  await Store.init({ isAdmin: false });
  populateTeamSelector();
  renderAll();
});

function populateTeamSelector() {
  const select = document.getElementById('team-selector');
  if (!select) return;
  const teams = Store.getTeams();

  if (!teams || teams.length === 0) {
    select.innerHTML = '<option value="">No teams enrolled</option>';
    currentTeamId = null;
    updateTeamHeader();
    return;
  }

  select.innerHTML = teams.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  
  // Keep selection if the team still exists, otherwise default to first team
  if (!currentTeamId || !teams.find(t => t.id === currentTeamId)) {
    currentTeamId = teams[0].id;
  }
  select.value = currentTeamId;
  updateTeamHeader();

  select.onchange = (e) => {
    currentTeamId = e.target.value;
    updateTeamHeader();
    renderAll();
  };
}

function updateTeamHeader() {
  const team = currentTeamId ? Store.getTeam(currentTeamId) : null;
  const badge = document.getElementById('team-header-badge');
  if (badge) {
    badge.textContent = team ? team.name : 'No Team Selected';
  }

  // Update round badge
  const activeRound = Store.getRounds().find(r => r.status === 'active');
  const roundBadge = document.querySelector('.top-header .badge-green, .top-header .badge-neutral');
  if (roundBadge && activeRound) {
    roundBadge.textContent = activeRound.name.split('—')[0].trim() + ' Active';
    roundBadge.className = 'badge badge-green';
  } else if (roundBadge) {
    roundBadge.textContent = 'No Active Round';
    roundBadge.className = 'badge badge-neutral';
  }
}

function renderAll() {
  renderDashboard();
  renderStats();
  renderInventory();
  renderRounds();
  renderLeaderboard();
}

function renderSection(section) {
  renderAll();
}


/* ================================================================
   DASHBOARD
   ================================================================ */
function renderDashboard() {
  if (!currentTeamId || !Store.getTeam(currentTeamId)) {
    Utils.render('#team-stats', `
      <div class="stat-card accent-gold"><div class="stat-header"><span class="stat-label">Total Score</span><span class="stat-icon">🏆</span></div><div class="stat-value">—</div><div class="stat-change">No team selected</div></div>
      <div class="stat-card accent-green"><div class="stat-header"><span class="stat-label">Credits Balance</span><span class="stat-icon">💰</span></div><div class="stat-value">—</div><div class="stat-change">No team selected</div></div>
      <div class="stat-card accent-blue"><div class="stat-header"><span class="stat-label">Inventory</span><span class="stat-icon">📦</span></div><div class="stat-value">0</div><div class="stat-change">No items</div></div>
      <div class="stat-card accent-red"><div class="stat-header"><span class="stat-label">Current Rank</span><span class="stat-icon">🏅</span></div><div class="stat-value">—</div><div class="stat-change">${Store.getTeams().length} teams</div></div>
    `);
    Utils.render('#team-recent-tx', '<div class="empty-state"><div class="empty-icon">📜</div><div class="empty-text">No team selected or enrolled.</div></div>');
    Utils.render('#team-quick-inventory', '<div class="empty-state"><div class="empty-icon">📦</div><div class="empty-text">No team selected or enrolled.</div></div>');
    return;
  }

  const team = Store.getTeam(currentTeamId);
  const totalScore = Store.getTeamTotalScore(currentTeamId);
  const credits    = Store.getTeamCredits(currentTeamId);
  const inventory  = Store.getTeamInventory(currentTeamId);
  const lb         = Store.getLeaderboard();
  const myRank     = lb.find(t => t.id === currentTeamId)?.rank || '—';

  Utils.render('#team-stats', `
    <div class="stat-card accent-gold"><div class="stat-header"><span class="stat-label">Total Score</span><span class="stat-icon">🏆</span></div><div class="stat-value">${Utils.formatNumber(totalScore)}</div><div class="stat-change positive">Across all rounds</div></div>
    <div class="stat-card accent-green"><div class="stat-header"><span class="stat-label">Credits Balance</span><span class="stat-icon">💰</span></div><div class="stat-value">${Utils.formatCredits(credits)}</div><div class="stat-change">Available to spend</div></div>
    <div class="stat-card accent-blue"><div class="stat-header"><span class="stat-label">Inventory</span><span class="stat-icon">📦</span></div><div class="stat-value">${inventory.reduce((s, i) => s + i.qty, 0)}</div><div class="stat-change">${inventory.length} unique items</div></div>
    <div class="stat-card accent-red"><div class="stat-header"><span class="stat-label">Current Rank</span><span class="stat-icon">🏅</span></div><div class="stat-value">#${myRank}</div><div class="stat-change">of ${Store.getTeams().length} teams</div></div>
  `);

  // Recent transactions (private ledger is admin-only in production)
  if (!Store.isAdminSession()) {
    Utils.render('#team-recent-tx', `
      <div class="empty-state">
        <div class="empty-icon">🔒</div>
        <div class="empty-text">Detailed credit transaction history is restricted to competition administrators.<br>Current live balance: <strong>${Utils.formatCredits(credits)}</strong>.</div>
      </div>
    `);
  } else {
    const txns = Store.getTeamTransactions(currentTeamId).slice(0, 5);
    Utils.render('#team-recent-tx', txns.length === 0
      ? '<div class="empty-state"><div class="empty-icon">📜</div><div class="empty-text">No transactions yet</div></div>'
      : `<div class="activity-list">${txns.map(tx => {
        const icon = tx.type === 'reward' ? '💰' : tx.type === 'auction' ? '🔨' : tx.type === 'usage' ? '⚡' : '🛒';
        const cls  = tx.type === 'reward' ? 'type-credit' : tx.type === 'auction' ? 'type-auction' : 'type-powerup';
        const amtColor = tx.amount > 0 ? 'var(--clr-success)' : tx.amount < 0 ? 'var(--clr-danger)' : 'var(--text-muted)';
        return `<div class="activity-item">
          <div class="activity-icon ${cls}">${icon}</div>
          <div class="activity-body">
            <div class="activity-text">${tx.description}</div>
            <div class="activity-time">${tx.timestamp} · <span style="color:${amtColor};font-weight:600;">${tx.amount !== 0 ? (tx.amount > 0 ? '+' : '') + Utils.formatCredits(tx.amount) : 'used'}</span></div>
          </div>
        </div>`;
      }).join('')}</div>`
    );
  }

  // Quick inventory
  Utils.render('#team-quick-inventory', inventory.length === 0
    ? '<div class="empty-state"><div class="empty-icon">📦</div><div class="empty-text">No items yet. Visit the Black Market to acquire power-ups and clues.</div></div>'
    : `<div style="display:flex;flex-direction:column;gap:var(--sp-3);">${inventory.slice(0, 4).map(item => `
      <div class="flex items-center gap-3">
        <span style="font-size:1.3rem;">${item.icon}</span>
        <div style="flex:1;min-width:0;"><div style="font-size:var(--text-sm);font-weight:500;">${item.name}</div>
        <div style="font-size:var(--text-xs);color:var(--text-muted);">${item.category} · qty: ${item.qty}</div></div>
        ${Utils.rarityBadge(item.rarity)}
      </div>`).join('')}</div>`
  );
}


/* ================================================================
   POINTS & CREDITS
   ================================================================ */
function renderStats() {
  if (!currentTeamId || !Store.getTeam(currentTeamId)) {
    Utils.render('#team-stats-detail', '<div class="empty-state"><div class="empty-icon">💎</div><div class="empty-text">No team selected or enrolled.</div></div>');
    return;
  }

  const team         = Store.getTeam(currentTeamId);
  const totalScore   = Store.getTeamTotalScore(currentTeamId);
  const credits      = Store.getTeamCredits(currentTeamId);
  const roundScores  = Store.getTeamScores(currentTeamId);
  const lb           = Store.getLeaderboard();
  const myRank       = lb.find(t => t.id === currentTeamId)?.rank || '—';
  const qualLabel    = team?.isEliminated ? 'Eliminated' : 'Active';

  Utils.render('#team-stats-detail', `
    <div class="stats-grid mb-6">
      <div class="stat-card accent-gold"><div class="stat-header"><span class="stat-label">Total Score</span><span class="stat-icon">🏆</span></div><div class="stat-value">${Utils.formatNumber(totalScore)}</div></div>
      <div class="stat-card accent-green"><div class="stat-header"><span class="stat-label">Credits Balance</span><span class="stat-icon">💰</span></div><div class="stat-value">${Utils.formatCredits(credits)}</div></div>
      <div class="stat-card accent-blue"><div class="stat-header"><span class="stat-label">Current Rank</span><span class="stat-icon">🏅</span></div><div class="stat-value">#${myRank}</div></div>
      <div class="stat-card ${team?.isEliminated ? 'accent-red' : 'accent-green'}"><div class="stat-header"><span class="stat-label">Competition Status</span><span class="stat-icon">${team?.isEliminated ? '✖' : '✓'}</span></div><div class="stat-value" style="font-size:var(--text-xl);">${qualLabel}</div></div>
    </div>
    <div class="card"><div class="card-header"><h4>Score Breakdown by Round</h4></div>
    <div class="card-body"><div style="display:flex;flex-direction:column;gap:var(--sp-4);">
      ${roundScores.map(r => {
        const pct = r.score !== null ? Math.round((r.score / r.maxScore) * 100) : 0;
        return `<div>
          <div class="flex items-center justify-between mb-2">
            <div><span style="font-weight:600;font-size:var(--text-sm);">${r.name}</span> ${Utils.statusBadge(r.status)}</div>
            <span style="font-weight:700;color:var(--gold-primary);">${r.score !== null ? r.score + ' / ' + r.maxScore : '—'}</span>
          </div>
          <div class="progress-bar" style="height:8px;"><div class="progress-fill ${pct < 40 ? 'red' : ''}" style="width:${pct}%;"></div></div>
        </div>`;
      }).join('')}
    </div></div></div>
  `);
}


/* ================================================================
   INVENTORY (read-only)
   ================================================================ */
function renderInventory() {
  if (!currentTeamId || !Store.getTeam(currentTeamId)) {
    Utils.render('#team-inventory-grid', '<div class="empty-state"><div class="empty-icon">📦</div><div class="empty-text">No team selected or enrolled.</div></div>');
    return;
  }

  const inventory = Store.getTeamInventory(currentTeamId);
  Utils.render('#team-inventory-grid', inventory.length === 0
    ? '<div class="empty-state"><div class="empty-icon">📦</div><div class="empty-text">Your team doesn\'t own any items yet.</div></div>'
    : `<div class="content-grid-3">${inventory.map(item => `
      <div class="inventory-item" style="flex-direction:column;align-items:flex-start;gap:var(--sp-3);">
        <div class="flex items-center gap-3 w-full">
          <div class="item-icon" style="background:${item.category === 'power-up' ? 'var(--clr-info-bg)' : 'var(--gold-muted)'};color:${item.category === 'power-up' ? 'var(--clr-info)' : 'var(--gold-primary)'};">${item.icon}</div>
          <div class="item-info"><div class="item-name">${item.name}</div><div class="item-desc">${item.description}</div></div>
        </div>
        <div class="flex items-center justify-between w-full" style="padding-top:var(--sp-2);border-top:1px solid var(--border-subtle);">
          <div class="flex gap-2 items-center">
            ${Utils.rarityBadge(item.rarity)}
            <span class="badge badge-neutral">${item.category}</span>
            <span style="font-size:var(--text-xs);color:var(--text-muted);">${item.singleUse ? '⚡ Single-use' : '🔄 Multi-use'}</span>
          </div>
          <div class="flex items-center gap-3">
            <span style="font-size:var(--text-xs);color:var(--text-muted);">Qty: <strong style="color:var(--gold-primary);">${item.qty}</strong></span>
            <span style="font-size:var(--text-xs);color:var(--text-muted);">via ${item.acquiredVia}</span>
          </div>
        </div>
      </div>`).join('')}</div>`
  );
}


/* ================================================================
   ROUND PERFORMANCE
   ================================================================ */
function renderRounds() {
  if (!currentTeamId || !Store.getTeam(currentTeamId)) {
    const rounds = Store.getRounds();
    if (rounds.length === 0) {
      Utils.render('#team-rounds-list', '<div class="empty-state"><div class="empty-icon">🎯</div><div class="empty-text">No competition rounds available.</div></div>');
    } else {
      Utils.render('#team-rounds-list', `<div class="content-grid-3">${rounds.map(r => `
        <div class="card">
          <div class="card-header"><h4>${r.name}</h4>${Utils.statusBadge(r.status)}</div>
          <div class="card-body">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-3);margin-bottom:var(--sp-4);">
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Type</div><div style="font-weight:600;margin-top:2px;">${r.type}</div></div>
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Max Points</div><div style="font-weight:600;margin-top:2px;color:var(--gold-primary);">${r.maxScore}</div></div>
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Questions</div><div style="font-weight:600;margin-top:2px;">${r.questionCount || '—'}</div></div>
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Qualification</div><div style="font-weight:600;margin-top:2px;color:var(--text-secondary);">${r.qualificationLimit ? 'Top ' + r.qualificationLimit : 'All Teams'}</div></div>
            </div>
            <div class="empty-state" style="padding:var(--sp-4);">
              <div class="empty-icon">👥</div>
              <div class="empty-text">Select a registered team to view specific performance.</div>
            </div>
          </div>
        </div>`).join('')}</div>`);
    }
    return;
  }

  const roundScores = Store.getTeamScores(currentTeamId);

  Utils.render('#team-rounds-list', `
    <div class="content-grid-3">${roundScores.map(r => {
      const pct = r.score !== null ? Math.round((r.score / r.maxScore) * 100) : 0;
      const allScores = Store.getScores().filter(s => s.roundId === r.id).sort((a, b) => b.score - a.score);
      const myScoreEntry = allScores.find(s => s.teamId === currentTeamId);
      const roundRank = myScoreEntry ? (allScores.findIndex(s => s.score === myScoreEntry.score) + 1) : 0;
      return `<div class="card">
        <div class="card-header"><h4>${r.name}</h4>${Utils.statusBadge(r.status)}</div>
        <div class="card-body">
          ${r.score !== null ? `
            <div style="text-align:center;margin-bottom:var(--sp-4);">
              <div style="font-family:var(--font-heading);font-size:var(--text-2xl);color:var(--gold-primary);">${r.score}</div>
              <div style="font-size:var(--text-xs);color:var(--text-muted);">out of ${r.maxScore} · ${pct}%</div>
            </div>
            <div class="progress-bar mb-4" style="height:8px;"><div class="progress-fill" style="width:${pct}%;"></div></div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-3);">
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Type</div><div style="font-weight:600;margin-top:2px;">${r.type}</div></div>
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Round Rank</div><div style="font-weight:600;margin-top:2px;color:var(--gold-primary);">#${roundRank || '—'}</div></div>
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Questions</div><div style="font-weight:600;margin-top:2px;">${r.questionCount || '—'}</div></div>
              <div><div style="font-size:var(--text-xs);color:var(--text-muted);text-transform:uppercase;">Qualification</div><div style="font-weight:600;margin-top:2px;color:var(--text-secondary);">${r.qualificationLimit ? 'Top ' + r.qualificationLimit : 'All Teams'}</div></div>
            </div>
          ` : `<div class="empty-state" style="padding:var(--sp-6);">
            <div class="empty-icon">${r.status === 'upcoming' ? '🔒' : '⏳'}</div>
            <div class="empty-text">${r.status === 'upcoming' ? 'This round has not started yet.' : 'Score not yet posted.'}</div>
          </div>`}
        </div>
      </div>`;
    }).join('')}</div>
  `);
}


/* ================================================================
   LEADERBOARD (public, highlights current team)
   ================================================================ */
function renderLeaderboard() {
  const lb = Store.getLeaderboard();

  if (lb.length === 0) {
    Utils.render('#team-leaderboard-table', `
      <div class="empty-state" style="padding: var(--sp-8);">
        <div class="empty-icon">🏅</div>
        <div class="empty-text" style="font-size: var(--text-base); margin-top: var(--sp-2);">No teams enrolled yet.</div>
        <p style="color: var(--text-muted); font-size: var(--text-sm); margin-top: var(--sp-1);">The leaderboard will dynamically update once participating teams are registered.</p>
      </div>
    `);
    return;
  }

  const topScore = lb[0]?.totalScore || 1;

  Utils.render('#team-leaderboard-table', `
    <div class="stats-grid mb-6">${lb.slice(0, 3).map(t => {
      const medal = t.rank === 1 ? '🥇' : t.rank === 2 ? '🥈' : t.rank === 3 ? '🥉' : `#${t.rank}`;
      const isMine = t.id === currentTeamId;
      return `<div class="stat-card ${t.rank === 1 ? 'accent-gold' : ''}" style="${isMine ? 'border-color:var(--gold-primary);box-shadow:var(--shadow-gold);' : ''}">
        <div class="stat-header"><span style="font-size:1.5rem;">${medal}</span>${Utils.teamAvatar(t)}</div>
        <div style="font-family:var(--font-heading);font-size:var(--text-lg);color:var(--gold-primary);margin-top:var(--sp-2);">
          ${t.name}${isMine ? '<span style="font-size:var(--text-xs);color:var(--clr-success);"> (You)</span>' : ''}
        </div>
        <div class="stat-value">${Utils.formatNumber(t.totalScore)} pts</div>
      </div>`;
    }).join('')}</div>
    <div class="table-wrapper"><table class="data-table">
      <thead><tr><th>Rank</th><th>Team</th><th>Total Score</th><th>Progress</th></tr></thead>
      <tbody>${lb.map(t => {
        const pct = topScore > 0 ? Math.round((t.totalScore / topScore) * 100) : 0;
        const isMine = t.id === currentTeamId;
        return `<tr style="${isMine ? 'background:var(--gold-muted);' : ''}">
          <td>${Utils.rankCircle(t.rank)}</td>
          <td><div class="flex items-center gap-3">${Utils.teamAvatar(t)}
            <div><div style="font-weight:600;">${t.name}${isMine ? ' <span style="color:var(--clr-success);font-size:var(--text-xs);">(You)</span>' : ''}</div>
            <div style="font-size:var(--text-xs);color:var(--text-muted);">${t.code}</div></div></div></td>
          <td><strong>${Utils.formatNumber(t.totalScore)}</strong></td>
          <td style="min-width:180px;"><div class="progress-bar" style="height:6px;"><div class="progress-fill" style="width:${pct}%;"></div></div></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
  `);
}
