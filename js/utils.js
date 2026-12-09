/* ============================================================
   BLACK MARKET GAME — Shared Utilities
   Formatting, navigation, toast notifications, dynamic modals.
   ============================================================ */

const Utils = (() => {

  /* ---- Formatting ---- */
  function formatNumber(n) { return n.toLocaleString('en-IN'); }

  function formatCredits(n) {
    const sign = n < 0 ? '−' : '';
    return `${sign}₿${formatNumber(Math.abs(n))}`;
  }

  function initials(name) {
    return name.split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase();
  }

  /* ---- HTML helpers ---- */
  function render(selector, htmlString) {
    const el = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (el) el.innerHTML = htmlString;
  }

  function badge(text, variant) {
    variant = variant || 'neutral';
    return `<span class="badge badge-${variant}">${text}</span>`;
  }

  function statusBadge(status) {
    const map = { active: { l: 'Active', v: 'green' }, completed: { l: 'Completed', v: 'neutral' }, upcoming: { l: 'Upcoming', v: 'blue' } };
    const s = map[status] || { l: status, v: 'neutral' };
    return badge(s.l, s.v);
  }

  function rarityBadge(rarity) {
    const map = { common: 'neutral', uncommon: 'blue', rare: 'gold', legendary: 'red' };
    return badge(rarity, map[rarity] || 'neutral');
  }

  function rankCircle(rank) {
    const cls = rank <= 3 ? ` rank-${rank}` : '';
    return `<span class="rank${cls}">${rank}</span>`;
  }

  function teamAvatar(team) {
    return `<span class="team-avatar" style="background:${team.color}">${initials(team.name)}</span>`;
  }

  /* ---- Sidebar & Navigation ---- */
  function setupSidebar() {
    const toggle = document.querySelector('.menu-toggle');
    const sidebar = document.querySelector('.sidebar');
    const overlay = document.querySelector('.sidebar-overlay');
    if (toggle) toggle.addEventListener('click', () => { sidebar.classList.toggle('open'); overlay.classList.toggle('open'); });
    if (overlay) overlay.addEventListener('click', () => { sidebar.classList.remove('open'); overlay.classList.remove('open'); });
  }

  function setupNavigation(renderCallback) {
    document.querySelectorAll('.nav-item[data-section]').forEach(item => {
      item.addEventListener('click', () => {
        const section = item.dataset.section;
        document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
        item.classList.add('active');
        const title = item.querySelector('.nav-label')?.textContent || section;
        const pageTitle = document.querySelector('.page-title');
        if (pageTitle) pageTitle.textContent = title;
        document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
        const target = document.getElementById(`section-${section}`);
        if (target) target.classList.add('active');
        document.querySelector('.sidebar')?.classList.remove('open');
        document.querySelector('.sidebar-overlay')?.classList.remove('open');
        if (renderCallback) renderCallback(section);
      });
    });
  }

  function getCurrentSection() {
    const el = document.querySelector('.section.active');
    return el ? el.id.replace('section-', '') : 'dashboard';
  }

  /* ================================================================
     TOAST NOTIFICATIONS
     ================================================================ */
  function showToast(message, type, duration) {
    type = type || 'info';
    duration = duration || 3000;
    const container = document.getElementById('toast-container');
    if (!container) { console.log('[Toast]', type, message); return; }
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    requestAnimationFrame(() => { requestAnimationFrame(() => { toast.classList.add('show'); }); });
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 350);
    }, duration);
  }

  /* ================================================================
     DYNAMIC MODAL SYSTEM
     Creates modals on the fly — no hardcoded HTML needed.
     ================================================================ */
  function showModal(options) {
    const { title, body, confirmText, onConfirm, danger, hideConfirm, afterShow } = options;
    const overlay = document.getElementById('dynamic-modal');
    if (!overlay) return;
    const modal = overlay.querySelector('.modal');

    const cancelLabel = options.cancelText || (hideConfirm ? 'Close' : 'Cancel');
    let footer = '';
    if (!options.hideFooter) {
      footer = `<div class="modal-footer">
        <button class="btn btn-secondary modal-cancel-btn">${cancelLabel}</button>
        ${!hideConfirm ? `<button class="btn ${danger ? 'btn-danger' : 'btn-primary'} modal-confirm-btn">${confirmText || 'Confirm'}</button>` : ''}
      </div>`;
    }

    modal.innerHTML = `
      <div class="modal-header">
        <h3>${title || 'Confirm'}</h3>
        <button class="modal-close">&times;</button>
      </div>
      <div class="modal-body">${body || ''}</div>
      ${footer}
    `;

    // Wire close handlers
    modal.querySelector('.modal-close').onclick = closeDynamicModal;
    const cancelBtn = modal.querySelector('.modal-cancel-btn');
    if (cancelBtn) cancelBtn.onclick = closeDynamicModal;

    // Wire confirm handler
    const confirmBtn = modal.querySelector('.modal-confirm-btn');
    if (confirmBtn && onConfirm) {
      confirmBtn.onclick = () => onConfirm();
    }

    // Close on backdrop click
    overlay.onclick = (e) => { if (e.target === overlay) closeDynamicModal(); };

    overlay.classList.add('open');

    // Post-show callback (e.g. to attach extra event listeners)
    if (afterShow) setTimeout(() => afterShow(), 10);
  }

  function closeDynamicModal() {
    const overlay = document.getElementById('dynamic-modal');
    if (overlay) overlay.classList.remove('open');
  }

  /* ---- Legacy modal helpers (kept for compatibility) ---- */
  function openModal(id) {
    const m = document.getElementById(id);
    if (m) m.classList.add('open');
  }

  function closeModal(id) {
    const m = document.getElementById(id);
    if (m) m.classList.remove('open');
  }

  function setupModals() {
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.remove('open'); });
    });
    document.querySelectorAll('.modal-close').forEach(btn => {
      btn.addEventListener('click', () => { btn.closest('.modal-overlay')?.classList.remove('open'); });
    });
  }

  /* ---- Dropdown builder (populate select with teams) ---- */
  function populateTeamSelect(selectEl, options) {
    if (!selectEl) return;
    const teams = Store.getTeams();
    const placeholder = (options && options.placeholder) || 'Select team…';
    const includeAll  = options && options.includeAll;
    let html = includeAll ? `<option value="">${placeholder}</option>` : `<option value="" disabled selected>${placeholder}</option>`;
    teams.forEach(t => { html += `<option value="${t.id}">${t.name}</option>`; });
    selectEl.innerHTML = html;
  }

  /* ---- Public API ---- */
  return {
    render, formatNumber, formatCredits, initials,
    badge, statusBadge, rarityBadge, rankCircle, teamAvatar,
    setupSidebar, setupNavigation, getCurrentSection,
    showToast, showModal, closeDynamicModal,
    openModal, closeModal, setupModals,
    populateTeamSelect,
  };
})();
