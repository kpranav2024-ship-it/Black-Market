/* ============================================================
   BLACK MARKET GAME — Central Data Store (Supabase Backend)
   Single source of truth backed by live Supabase PostgreSQL.
   Explicitly separates public reads from admin-authenticated data
   and restricts Realtime strictly to public competition tables.
   ============================================================ */

const Store = (() => {
  const PUBLIC_REALTIME_TABLES = [
    'teams',
    'rounds',
    'round_scores',
    'credits',
    'inventory_items',
    'team_inventories',
    'auctions',
    'competition_config',
  ];

  // Configurable game rules loaded dynamically from competition_config
  let CONFIG = {
    defaultStartingCredits: 0,
    maxTeamMembers: 10,
    minTeamMembers: 1,
    roundTypes: ['Quiz', 'Clinical', 'Practical', 'Auction', 'Custom'],
    itemCategories: ['power-up', 'clue'],
    itemRarities: ['common', 'uncommon', 'rare', 'legendary'],
    conversionRate: 1.0,
    qualificationCutoffMode: 'advance_all_tied',
    tieBreakerEnabled: false,
    tieBreakerCriteria: [],
    availableTieBreakers: [
      { key: 'latest_round_score', label: 'Latest Completed Round Score' },
      { key: 'highest_round_score', label: 'Highest Single-Round Score' },
      { key: 'credits_balance', label: 'Remaining Credits Balance' },
    ],
  };

  let _data = {
    teams: [],
    rounds: [],
    scores: [],
    credits: [],
    leaderboard: [],
    inventoryItems: [],
    teamInventories: [],
    auctions: [],
    transactions: [],
    usageHistory: [],
  };

  let _listeners = [];
  let _isInitialized = false;
  let _isAdminSession = false;
  let _connectionFailed = false;
  let _realtimeChannel = null;
  let _realtimeDebounceTimer = null;
  let supabaseClient = null;

  function _getClient() {
    if (supabaseClient) return supabaseClient;
    if (window.supabaseClient) {
      supabaseClient = window.supabaseClient;
      return supabaseClient;
    }
    if (typeof getSupabaseClient === 'function') {
      supabaseClient = getSupabaseClient();
      return supabaseClient;
    }
    if (window.supabase && window.supabase.createClient && typeof SUPABASE_CONFIG !== 'undefined') {
      const publicKey = (SUPABASE_CONFIG.anonKey || SUPABASE_CONFIG.publishableKey || '').trim();
      if (SUPABASE_CONFIG.url && publicKey) {
        supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, publicKey);
        window.supabaseClient = supabaseClient;
        return supabaseClient;
      }
    }
    return null;
  }

  function _requireClient() {
    const client = _getClient();
    if (!client) {
      throw new Error('Database client is not initialized. Please refresh the page or check your Supabase configuration.');
    }
    return client;
  }

  function _emit(event, detail) {
    _listeners.forEach(fn => {
      try { fn(event, detail); } catch (e) { console.error('Store listener error:', e); }
    });
  }

  function on(fn) {
    _listeners.push(fn);
    return () => { _listeners = _listeners.filter(f => f !== fn); };
  }

  function isReady() {
    return _isInitialized && !_connectionFailed;
  }

  function isAdminSession() {
    return _isAdminSession;
  }

  function hasConnectionFailed() {
    return _connectionFailed;
  }

  function _showConnectionErrorBanner(message) {
    _connectionFailed = true;
    let banner = document.getElementById('supabase-error-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'supabase-error-banner';
      banner.style.cssText = `
        position: fixed; top: 0; left: 0; right: 0; z-index: 9999;
        background: #5c1420; color: #fff; padding: 14px 20px;
        text-align: center; font-size: 14px; font-weight: 600;
        border-bottom: 2px solid #b53a4a; box-shadow: 0 4px 12px rgba(0,0,0,0.5);
      `;
      document.body.prepend(banner);
    }
    banner.innerHTML = `⚠️ <strong>Database Connection Error:</strong> ${message || 'Unable to connect to Supabase database. Please check your network and configuration.'}`;
  }

  function _clearConnectionErrorBanner() {
    const banner = document.getElementById('supabase-error-banner');
    if (banner) banner.remove();
  }

  function clearPrivateData() {
    _isAdminSession = false;
    _isInitialized = false;
    _data.transactions = [];
    _data.usageHistory = [];

    if (_realtimeDebounceTimer) {
      clearTimeout(_realtimeDebounceTimer);
      _realtimeDebounceTimer = null;
    }
    if (_realtimeChannel && supabaseClient) {
      try { supabaseClient.removeChannel(_realtimeChannel); } catch (e) { /* ignore */ }
      _realtimeChannel = null;
    }

    _emit('session:cleared');
  }

  /* ================================================================
     INIT & DATA FETCHING
     ================================================================ */
  async function init(options = {}) {
    _isAdminSession = Boolean(options && options.isAdmin);
    supabaseClient = _getClient();
    if (!supabaseClient) {
      _showConnectionErrorBanner('Supabase client SDK or configuration could not be initialized.');
      return false;
    }

    try {
      await fetchAllData();
      _isInitialized = true;
      _connectionFailed = false;
      _clearConnectionErrorBanner();
      _subscribeRealtime();
      _emit('data:ready');
      return true;
    } catch (err) {
      console.error('[Store.init] Supabase fetch failed:', err);
      _showConnectionErrorBanner(err.message || 'Failed to fetch data from Supabase database.');
      return false;
    }
  }

  async function fetchAllData() {
    supabaseClient = _getClient();
    if (!supabaseClient) throw new Error('Supabase client is not available.');

    // Public competition tables (readable by anon and authenticated)
    const [
      teamsRes,
      roundsRes,
      scoresRes,
      creditsRes,
      leaderboardRes,
      itemsRes,
      inventoriesRes,
      auctionsRes,
      configRes
    ] = await Promise.all([
      supabaseClient.from('teams').select('*').order('name'),
      supabaseClient.from('rounds').select('*').order('round_number'),
      supabaseClient.from('round_scores').select('*'),
      supabaseClient.from('credits').select('*'),
      supabaseClient.from('public_leaderboard').select('*').order('rank', { ascending: true }).order('name', { ascending: true }),
      supabaseClient.from('inventory_items').select('*').order('name'),
      supabaseClient.from('team_inventories').select('*'),
      supabaseClient.from('auctions').select('*').order('created_at', { ascending: false }),
      supabaseClient.from('competition_config').select('*'),
    ]);

    // Check errors across ALL essential competition queries
    if (teamsRes.error) throw new Error('Teams: ' + teamsRes.error.message);
    if (roundsRes.error) throw new Error('Rounds: ' + roundsRes.error.message);
    if (scoresRes.error) throw new Error('Round Scores: ' + scoresRes.error.message);
    if (creditsRes.error) throw new Error('Credits: ' + creditsRes.error.message);
    if (leaderboardRes.error) throw new Error('Leaderboard: ' + leaderboardRes.error.message);
    if (itemsRes.error) throw new Error('Inventory Catalog: ' + itemsRes.error.message);
    if (inventoriesRes.error) throw new Error('Team Inventories: ' + inventoriesRes.error.message);
    if (auctionsRes.error) throw new Error('Auctions: ' + auctionsRes.error.message);
    if (configRes.error) throw new Error('Competition Config: ' + configRes.error.message);

    // Private admin audit/transaction tables: ONLY fetch when authenticated as admin
    let txnsData = [];
    let usageData = [];
    if (_isAdminSession) {
      const { data: sessionData, error: sessionErr } = await supabaseClient.auth.getSession();
      if (sessionErr) throw new Error('Auth Session: ' + sessionErr.message);

      if (sessionData && sessionData.session) {
        const [txnsRes, usageRes] = await Promise.all([
          supabaseClient.from('credit_transactions').select('*').order('created_at', { ascending: false }).limit(200),
          supabaseClient.from('item_usage_history').select('*').order('used_at', { ascending: false }),
        ]);

        if (txnsRes.error) throw new Error('Credit Transactions: ' + txnsRes.error.message);
        if (usageRes.error) throw new Error('Usage History: ' + usageRes.error.message);

        txnsData = txnsRes.data || [];
        usageData = usageRes.data || [];
      } else {
        _isAdminSession = false;
      }
    }

    // Map config cleanly (preserving valid zero values)
    if (configRes.data) {
      configRes.data.forEach(cfg => {
        if (cfg.key === 'default_starting_credits') {
          const val = Number(cfg.value);
          CONFIG.defaultStartingCredits = (!isNaN(val) && val >= 0) ? val : 0;
        }
        if (cfg.key === 'score_to_credit_conversion_rate') {
          const val = Number(cfg.value);
          CONFIG.conversionRate = (!isNaN(val) && val >= 0) ? val : 1.0;
        }
        if (cfg.key === 'max_team_members') {
          const val = Number(cfg.value);
          CONFIG.maxTeamMembers = (!isNaN(val) && val >= 1) ? val : 10;
        }
        if (cfg.key === 'min_team_members') {
          const val = Number(cfg.value);
          CONFIG.minTeamMembers = (!isNaN(val) && val >= 1) ? val : 1;
        }
        if (cfg.key === 'qualification_cutoff_mode') {
          CONFIG.qualificationCutoffMode = String(cfg.value || 'advance_all_tied');
        }
        if (cfg.key === 'tie_breaker_enabled') {
          CONFIG.tieBreakerEnabled = Boolean(cfg.value);
        }
        if (cfg.key === 'tie_breaker_criteria') {
          const allowed = new Set(['latest_round_score', 'highest_round_score', 'credits_balance']);
          CONFIG.tieBreakerCriteria = Array.isArray(cfg.value)
            ? cfg.value.filter(k => allowed.has(k))
            : [];
        }
      });
    }

    _data.teams = (teamsRes.data || []).map(t => ({
      id: t.id,
      name: t.name,
      code: t.code,
      color: t.color,
      motto: t.motto || '',
      members: t.members || 5,
      isActive: t.is_active,
      isEliminated: Boolean(t.is_eliminated),
    }));

    _data.rounds = (roundsRes.data || []).map(r => ({
      id: r.id,
      name: r.name,
      type: r.type,
      maxScore: r.max_score,
      questionCount: r.question_count || 0,
      qualificationLimit: r.qualification_limit !== null && r.qualification_limit !== undefined ? r.qualification_limit : 0,
      status: r.status,
      roundNumber: r.round_number,
    }));

    _data.scores = (scoresRes.data || []).map(s => ({
      teamId: s.team_id,
      roundId: s.round_id,
      score: s.score,
      creditsAwarded: s.credits_awarded !== null && s.credits_awarded !== undefined ? s.credits_awarded : 0,
      appliedConversionRate: s.applied_conversion_rate !== null && s.applied_conversion_rate !== undefined
        ? Number(s.applied_conversion_rate)
        : null,
      isQualified: s.is_qualified,
    }));

    _data.credits = (creditsRes.data || []).map(c => ({
      teamId: c.team_id,
      balance: c.balance,
    }));

    _data.leaderboard = (leaderboardRes.data || []).map(row => ({
      id: row.team_id,
      name: row.name,
      code: row.code,
      color: row.color,
      motto: row.motto || '',
      members: row.members,
      isActive: row.is_active,
      isEliminated: Boolean(row.is_eliminated),
      totalScore: row.total_score || 0,
      credits: row.credits || 0,
      rank: row.rank,
      latestRoundScore: row.latest_round_score || 0,
      highestRoundScore: row.highest_round_score || 0,
    }));

    _data.inventoryItems = (itemsRes.data || []).map(i => ({
      id: i.id,
      name: i.name,
      category: i.category,
      rarity: i.rarity,
      icon: i.icon || '📦',
      cost: i.cost,
      description: i.description,
      singleUse: i.single_use,
    }));

    _data.teamInventories = (inventoriesRes.data || []).map(ti => ({
      teamId: ti.team_id,
      itemId: ti.item_id,
      qty: ti.qty,
      acquiredVia: ti.acquired_via,
    }));

    _data.auctions = (auctionsRes.data || []).map(a => ({
      id: a.id,
      itemId: a.item_id,
      startingBid: a.starting_bid,
      currentBid: a.current_bid,
      winnerId: a.winner_id,
      status: a.status,
      createdAt: a.created_at,
      bids: [],
    }));

    _data.transactions = txnsData.map(tx => ({
      id: tx.id,
      teamId: tx.team_id,
      type: tx.type,
      amount: tx.amount,
      balanceAfter: tx.balance_after,
      description: tx.description,
      timestamp: tx.created_at ? tx.created_at.replace('T', ' ').substring(0, 16) : '',
      roundId: tx.round_id,
      auctionId: tx.auction_id,
      itemId: tx.item_id,
    }));

    _data.usageHistory = usageData.map(u => ({
      teamId: u.team_id,
      itemId: u.item_id,
      timestamp: u.used_at ? u.used_at.replace('T', ' ').substring(0, 16) : '',
    }));
  }

  function _subscribeRealtime() {
    if (!supabaseClient || _realtimeChannel) return;

    try {
      const handleRealtimeChange = () => {
        if (_realtimeDebounceTimer) clearTimeout(_realtimeDebounceTimer);
        _realtimeDebounceTimer = setTimeout(async () => {
          try {
            await fetchAllData();
            _emit('data:changed');
          } catch (e) {
            console.error('[Realtime Update Error]', e);
            _showConnectionErrorBanner('Live update failed: ' + (e.message || 'Database connection error.'));
          }
        }, 150);
      };

      // Subscribe strictly to the 8 public competition tables; never subscribe to private audit/transaction tables
      let channel = supabaseClient.channel('competition-realtime');
      PUBLIC_REALTIME_TABLES.forEach(table => {
        channel = channel.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          handleRealtimeChange
        );
      });

      _realtimeChannel = channel.subscribe();
    } catch (err) {
      console.warn('Realtime subscription not supported or failed to connect:', err);
    }
  }

  function getConfig() {
    return { ...CONFIG };
  }

  /* ================================================================
     TEAMS — Queries & Mutations
     ================================================================ */
  function getTeams() { return _data.teams; }
  function getTeam(id) { return _data.teams.find(t => t.id === id) || null; }

  async function addTeam({ name, code, color, motto, members }) {
    const trimmedName = (name || '').trim();
    const trimmedCode = (code || '').trim();
    if (!trimmedName || !trimmedCode) return { ok: false, error: 'Name and code are required.' };
    if (trimmedCode.length < 2 || trimmedCode.length > 6) {
      return { ok: false, error: 'Team code must be between 2 and 6 characters.' };
    }
    const parsedMembers = parseInt(members, 10);
    if (isNaN(parsedMembers)) return { ok: false, error: 'Valid team member count is required.' };

    try {
      const client = _requireClient();
      const { data, error } = await client.rpc('create_team_with_credits', {
        p_name: trimmedName,
        p_code: trimmedCode,
        p_color: color || '#c9a84c',
        p_motto: (motto || '').trim(),
        p_members: parsedMembers,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('teams:changed');
      return { ok: true, team: data?.team };
    } catch (err) {
      console.error('[addTeam]', err);
      return { ok: false, error: err.message };
    }
  }

  async function updateTeam(id, u) {
    try {
      const payload = {};
      if (u.name) payload.name = u.name.trim();
      if (u.code !== undefined) {
        const trimmedCode = u.code.trim().toUpperCase();
        if (trimmedCode.length < 2 || trimmedCode.length > 6) {
          return { ok: false, error: 'Team code must be between 2 and 6 characters.' };
        }
        payload.code = trimmedCode;
      }
      if (u.color) payload.color = u.color;
      if (u.motto !== undefined) payload.motto = u.motto.trim();
      if (u.members !== undefined) {
        const parsedMembers = parseInt(u.members, 10);
        if (isNaN(parsedMembers) || parsedMembers < CONFIG.minTeamMembers || parsedMembers > CONFIG.maxTeamMembers) {
          return { ok: false, error: `Members must be between ${CONFIG.minTeamMembers} and ${CONFIG.maxTeamMembers}.` };
        }
        payload.members = parsedMembers;
      }

      const client = _requireClient();
      const { error } = await client.from('teams').update(payload).eq('id', id);
      if (error) throw error;
      await fetchAllData();
      _emit('teams:changed');
      return { ok: true };
    } catch (err) {
      console.error('[updateTeam]', err);
      return { ok: false, error: err.message };
    }
  }

  async function removeTeam(id) {
    try {
      const client = _requireClient();
      const { error } = await client.rpc('admin_hard_delete_team', {
        p_team_id: id,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('teams:changed');
      return { ok: true };
    } catch (err) {
      console.error('[removeTeam]', err);
      return { ok: false, error: err.message };
    }
  }

  /* ================================================================
     ROUNDS & QUALIFICATION — Queries & Mutations
     ================================================================ */
  function getRounds() { return _data.rounds; }
  function getRound(id) { return _data.rounds.find(r => r.id === id) || null; }

  async function addRound({ name, type, maxScore, questionCount, qualificationLimit }) {
    if (!name) return { ok: false, error: 'Round name is required.' };
    const parsedLimit = parseInt(qualificationLimit, 10);
    if (isNaN(parsedLimit) || parsedLimit < 0) {
      return { ok: false, error: 'Qualification limit must be a non-negative integer.' };
    }

    try {
      const client = _requireClient();
      const nextNum = (_data.rounds.reduce((m, r) => Math.max(m, r.roundNumber || 0), 0)) + 1;
      const { data, error } = await client.from('rounds').insert({
        round_number: nextNum,
        name: name.trim(),
        type: type || 'Quiz',
        max_score: Math.max(1, parseInt(maxScore, 10) || 100),
        question_count: Math.max(0, parseInt(questionCount, 10) || 0),
        qualification_limit: parsedLimit,
        status: 'upcoming',
      }).select().single();

      if (error) throw error;
      await fetchAllData();
      _emit('rounds:changed');
      return { ok: true, round: data };
    } catch (err) {
      console.error('[addRound]', err);
      return { ok: false, error: err.message };
    }
  }

  async function updateRound(id, u) {
    try {
      const payload = {};
      if (u.name !== undefined) payload.name = u.name.trim();
      if (u.type !== undefined) payload.type = u.type;
      if (u.maxScore !== undefined) payload.max_score = Math.max(1, parseInt(u.maxScore, 10));
      if (u.questionCount !== undefined) payload.question_count = Math.max(0, parseInt(u.questionCount, 10));
      if (u.qualificationLimit !== undefined) {
        const parsedLimit = parseInt(u.qualificationLimit, 10);
        if (isNaN(parsedLimit) || parsedLimit < 0) {
          return { ok: false, error: 'Qualification limit must be a non-negative integer.' };
        }
        payload.qualification_limit = parsedLimit;
      }
      if (u.status !== undefined) payload.status = u.status;

      const client = _requireClient();
      const { error } = await client.from('rounds').update(payload).eq('id', id);
      if (error) throw error;
      await fetchAllData();
      _emit('rounds:changed');
      return { ok: true };
    } catch (err) {
      console.error('[updateRound]', err);
      return { ok: false, error: err.message };
    }
  }

  async function removeRound(id) {
    const hasScores = _data.scores.some(s => s.roundId === id);
    if (hasScores) {
      return { ok: false, error: 'Cannot delete: this round has recorded team scores. Accidental deletion prevented.' };
    }
    try {
      const client = _requireClient();
      const { error } = await client.from('rounds').delete().eq('id', id);
      if (error) throw error;
      await fetchAllData();
      _emit('rounds:changed');
      return { ok: true };
    } catch (err) {
      console.error('[removeRound]', err);
      return { ok: false, error: err.message };
    }
  }

  async function updateRoundQualificationLimit(roundId, qualificationLimit) {
    const parsedLimit = parseInt(qualificationLimit, 10);
    if (isNaN(parsedLimit) || parsedLimit < 0) {
      return { ok: false, error: 'Qualification limit must be a non-negative integer.' };
    }
    try {
      const client = _requireClient();
      const { data, error } = await client.rpc('update_round_qualification_limit', {
        p_round_id: roundId,
        p_qualification_limit: parsedLimit,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('rounds:changed');
      return { ok: true, data };
    } catch (err) {
      console.error('[updateRoundQualificationLimit]', err);
      return { ok: false, error: err.message };
    }
  }

  async function updateQualificationSettings({ cutoffMode, tieBreakerEnabled, tieBreakerCriteria, conversionRate }) {
    try {
      const client = _requireClient();
      const { data, error } = await client.rpc('update_qualification_settings', {
        p_cutoff_mode: cutoffMode,
        p_tie_breaker_enabled: Boolean(tieBreakerEnabled),
        p_tie_breaker_criteria: tieBreakerCriteria || [],
        p_conversion_rate: (conversionRate !== undefined && conversionRate !== null && conversionRate !== '')
          ? Number(conversionRate)
          : null,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('config:changed');
      return { ok: true, data };
    } catch (err) {
      console.error('[updateQualificationSettings]', err);
      return { ok: false, error: err.message };
    }
  }

  async function resolveRoundQualification(roundId, cutoffMode = null, manualQualifiedTeamIds = null) {
    try {
      const client = _requireClient();
      const { data, error } = await client.rpc('resolve_round_qualification', {
        p_round_id: roundId,
        p_cutoff_mode: cutoffMode || null,
        p_manual_qualified_team_ids: manualQualifiedTeamIds || null,
      });
      if (error) throw error;

      if (data && data.tie_detected) {
        return { ok: false, tieDetected: true, data };
      }

      await fetchAllData();
      _emit('rounds:changed');
      _emit('teams:changed');
      return { ok: true, data };
    } catch (err) {
      console.error('[resolveRoundQualification]', err);
      return { ok: false, error: err.message };
    }
  }

  async function setTeamQualificationStatus(teamId, roundId, isEliminated, reason) {
    if (!reason || !reason.trim()) {
      return { ok: false, error: 'A non-empty reason is required for every manual override.' };
    }
    try {
      const client = _requireClient();
      const { data, error } = await client.rpc('set_team_qualification_status', {
        p_team_id: teamId,
        p_round_id: roundId,
        p_is_eliminated: Boolean(isEliminated),
        p_reason: reason.trim(),
      });
      if (error) throw error;
      await fetchAllData();
      _emit('teams:changed');
      _emit('scores:changed');
      return { ok: true, data };
    } catch (err) {
      console.error('[setTeamQualificationStatus]', err);
      return { ok: false, error: err.message };
    }
  }

  /* ================================================================
     SCORES — Queries & Mutations
     ================================================================ */
  function getScores() { return _data.scores; }
  function getScoreRecord(teamId, roundId) {
    return _data.scores.find(s => s.teamId === teamId && s.roundId === roundId) || null;
  }
  function getScore(teamId, roundId) {
    const s = getScoreRecord(teamId, roundId);
    return s ? s.score : null;
  }

  async function setScore(teamId, roundId, score, reason) {
    score = parseInt(score, 10);
    if (isNaN(score) || score < 0) return { ok: false, error: 'Valid non-negative score required.' };

    try {
      const client = _requireClient();
      const { data, error } = await client.rpc('record_round_score', {
        p_team_id: teamId,
        p_round_id: roundId,
        p_score: score,
        p_reason: reason || 'Score entry/correction',
      });
      if (error) throw error;
      await fetchAllData();
      _emit('scores:changed');
      return { ok: true, data };
    } catch (err) {
      console.error('[setScore]', err);
      return { ok: false, error: err.message };
    }
  }

  function getTeamTotalScore(teamId) {
    return _data.scores
      .filter(s => s.teamId === teamId)
      .reduce((sum, s) => sum + s.score, 0);
  }

  /* ================================================================
     CREDITS — Queries & Mutations
     ================================================================ */
  function getTeamCredits(teamId) {
    const c = _data.credits.find(c => c.teamId === teamId);
    return c ? c.balance : 0;
  }

  async function adjustCredits(teamId, amount, description, type) {
    amount = parseInt(amount, 10);
    if (isNaN(amount) || amount === 0) return { ok: false, error: 'Non-zero amount required.' };

    try {
      const client = _requireClient();
      const { error } = await client.rpc('adjust_team_credits', {
        p_team_id: teamId,
        p_amount: amount,
        p_description: description || (amount > 0 ? 'Admin addition' : 'Admin deduction'),
        p_type: type || null,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('credits:changed');
      return { ok: true };
    } catch (err) {
      console.error('[adjustCredits]', err);
      return { ok: false, error: err.message };
    }
  }

  /* ================================================================
     INVENTORY ITEMS & INVENTORIES
     ================================================================ */
  function getInventoryItems() { return _data.inventoryItems; }
  function getInventoryItem(id) { return _data.inventoryItems.find(i => i.id === id) || null; }

  async function addInventoryItem({ name, description, category, rarity, icon, cost, singleUse }) {
    if (!name) return { ok: false, error: 'Item name is required.' };
    try {
      const client = _requireClient();
      const { data, error } = await client.from('inventory_items').insert({
        name: name.trim(),
        description: (description || '').trim(),
        category: category || 'power-up',
        rarity: rarity || 'common',
        icon: icon || '📦',
        cost: Math.max(0, parseInt(cost, 10) || 0),
        single_use: singleUse !== undefined ? singleUse : (category === 'power-up'),
      }).select().single();

      if (error) throw error;
      await fetchAllData();
      _emit('inventory:changed');
      return { ok: true, item: data };
    } catch (err) {
      console.error('[addInventoryItem]', err);
      return { ok: false, error: err.message };
    }
  }

  function getTeamInventory(teamId) {
    return _data.teamInventories
      .filter(ti => ti.teamId === teamId)
      .map(ti => {
        const item = getInventoryItem(ti.itemId);
        return item ? { ...ti, ...item, qty: ti.qty } : null;
      })
      .filter(Boolean);
  }

  function getAllTeamInventories() {
    return _data.teamInventories.map(ti => {
      const item = getInventoryItem(ti.itemId);
      const team = getTeam(ti.teamId);
      return (item && team) ? { ...ti, item, team } : null;
    }).filter(Boolean);
  }

  async function markItemUsed(teamId, itemId) {
    try {
      const client = _requireClient();
      const { error } = await client.rpc('consume_powerup', {
        p_team_id: teamId,
        p_item_id: itemId,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('inventory:changed');
      return { ok: true };
    } catch (err) {
      console.error('[markItemUsed]', err);
      return { ok: false, error: err.message };
    }
  }

  function getUsageHistory() { return _data.usageHistory; }

  /* ================================================================
     AUCTIONS — Oral Auction Workflow
     ================================================================ */
  function getAuctions() { return _data.auctions; }
  function getAuction(id) { return _data.auctions.find(a => a.id === id) || null; }

  async function createAuction({ itemId, startingBid }) {
    try {
      const client = _requireClient();
      const { data, error } = await client.from('auctions').insert({
        item_id: itemId,
        starting_bid: Math.max(0, parseInt(startingBid, 10) || 0),
        current_bid: Math.max(0, parseInt(startingBid, 10) || 0),
        status: 'upcoming',
      }).select().single();

      if (error) throw error;
      await fetchAllData();
      _emit('auctions:changed');
      return { ok: true, auction: data };
    } catch (err) {
      console.error('[createAuction]', err);
      return { ok: false, error: err.message };
    }
  }

  async function startAuction(id) {
    try {
      const client = _requireClient();
      const { error } = await client.from('auctions').update({ status: 'active' }).eq('id', id);
      if (error) throw error;
      await fetchAllData();
      _emit('auctions:changed');
      return { ok: true };
    } catch (err) {
      console.error('[startAuction]', err);
      return { ok: false, error: err.message };
    }
  }

  async function resolveAuction(auctionId, winnerId, finalBid) {
    finalBid = parseInt(finalBid, 10);
    if (isNaN(finalBid) || finalBid < 0) return { ok: false, error: 'Enter a valid non-negative bid amount.' };

    try {
      const client = _requireClient();
      const { error } = await client.rpc('resolve_oral_auction', {
        p_auction_id: auctionId,
        p_winner_id: winnerId,
        p_final_bid: finalBid,
      });
      if (error) throw error;
      await fetchAllData();
      _emit('auctions:changed');
      return { ok: true };
    } catch (err) {
      console.error('[resolveAuction]', err);
      return { ok: false, error: err.message };
    }
  }

  async function removeAuction(id) {
    const a = getAuction(id);
    if (!a) return { ok: false, error: 'Auction not found.' };
    if (a.status === 'completed') return { ok: false, error: 'Cannot cancel completed auctions.' };

    try {
      const client = _requireClient();
      const { error } = await client.from('auctions').delete().eq('id', id);
      if (error) throw error;
      await fetchAllData();
      _emit('auctions:changed');
      return { ok: true };
    } catch (err) {
      console.error('[removeAuction]', err);
      return { ok: false, error: err.message };
    }
  }

  /* ================================================================
     TRANSACTIONS & SERVER LEADERBOARD
     ================================================================ */
  function getTransactions(filters) {
    let txns = _data.transactions;
    if (filters) {
      if (filters.teamId) txns = txns.filter(tx => tx.teamId === filters.teamId);
      if (filters.type) txns = txns.filter(tx => tx.type === filters.type);
    }
    return txns;
  }

  function getTeamTransactions(teamId) {
    return getTransactions({ teamId });
  }

  // Returns server-calculated ranks from public_leaderboard (standard competition ranking 1, 2, 2, 4 + configured tie-breakers)
  function getLeaderboard() {
    return _data.leaderboard;
  }

  function getTeamScores(teamId) {
    return _data.rounds.map(r => {
      const s = _data.scores.find(s => s.teamId === teamId && s.roundId === r.id);
      return {
        ...r,
        score: s ? s.score : null,
        creditsAwarded: s ? s.creditsAwarded : 0,
        appliedConversionRate: s ? s.appliedConversionRate : null,
        isQualified: s ? s.isQualified : null,
      };
    });
  }

  function getAuctionDetails() {
    return _data.auctions.map(a => {
      const item = getInventoryItem(a.itemId);
      const winner = a.winnerId ? getTeam(a.winnerId) : null;
      return { ...a, item: item || { name: '?', icon: '📦', description: '', rarity: 'common', category: '?' }, winner };
    });
  }

  function getAdminStats() {
    const activeRound = _data.rounds.find(r => r.status === 'active');
    const completedRounds = _data.rounds.filter(r => r.status === 'completed').length;
    return {
      totalTeams: _data.teams.length,
      activeRound,
      completedRounds,
      totalRounds: _data.rounds.length,
      totalCreditsInCirculation: _data.credits.reduce((s, c) => s + c.balance, 0),
      totalTransactions: _data.transactions.length,
      activeAuctions: _data.auctions.filter(a => a.status === 'active').length,
      totalItemsOwned: _data.teamInventories.reduce((s, ti) => s + ti.qty, 0),
    };
  }

  return {
    CONFIG,
    getConfig,
    init,
    on,
    isReady,
    isAdminSession,
    hasConnectionFailed,
    clearPrivateData,
    fetchAllData,
    getTeams,
    getTeam,
    addTeam,
    updateTeam,
    removeTeam,
    getRounds,
    getRound,
    addRound,
    updateRound,
    removeRound,
    updateRoundQualificationLimit,
    updateQualificationSettings,
    resolveRoundQualification,
    setTeamQualificationStatus,
    getScores,
    getScoreRecord,
    getScore,
    setScore,
    getTeamTotalScore,
    getTeamCredits,
    adjustCredits,
    getInventoryItems,
    getInventoryItem,
    addInventoryItem,
    getTeamInventory,
    getAllTeamInventories,
    markItemUsed,
    getUsageHistory,
    getAuctions,
    getAuction,
    createAuction,
    startAuction,
    resolveAuction,
    removeAuction,
    getTransactions,
    getTeamTransactions,
    getLeaderboard,
    getTeamScores,
    getAuctionDetails,
    getAdminStats,
  };
})();
