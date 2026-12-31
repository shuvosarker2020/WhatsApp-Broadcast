// WhatsBroadcast Enterprise App Controller

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const App = {
  state: {
    user: null,
    currentTab: 'broadcast',
    broadcastMessageType: 'text',
    selectedTemplateId: null,
    currentAttachedFile: null,
    templates: [],
    groups: [],
    groupCategories: [],
    selectedGroupIds: new Set(),
    showSelectedOnly: false,
    groupRenderLimit: 200,
    dirRenderLimit: 200,
    targetMode: 'groups', // 'groups' | 'contacts' | 'both'
    contacts: [],
    contactCategories: [],
    selectedContactIds: new Set(),
    showSelectedContactsOnly: false,
    contactRenderLimit: 200,
    contactDirRenderLimit: 200,
    activeJobId: null,
    waStatus: {
      status: 'disconnected',
      qrCode: null,
      connectedUser: null,
      simulationMode: false,
      groupsCount: 0
    },
    waPollTimer: null,
    isConnectingWa: false,
    confirmCallback: null,
    backups: [],
    historyJobs: [],
    auditLogs: [],
    usersList: [],
    waSessions: []
  },

  async init() {
    this.setupEventListeners();
    this.setupDelegatedEvents();
    this.setupInputListeners();

    // Check existing login
    const token = API.getToken();
    const storedUser = API.getUser();

    if (token && storedUser) {
      this.state.user = storedUser;
      try {
        const res = await API.getMe();
        this.state.user = res.user;
        API.setUser(res.user);
        this.renderApp();
      } catch (err) {
        this.renderLogin();
      }
    } else {
      this.renderLogin();
    }
  },

  setupEventListeners() {
    window.addEventListener('auth:expired', () => {
      this.showToast('Session expired. Please log in again.', 'warning');
      this.stopWaStatusPolling();
      this.resetUserSessionState();
      if (window.SocketClient) SocketClient.disconnect();
      this.renderLogin();
    });

    window.addEventListener('wa:status-change', (e) => {
      const prevStatus = this.state.waStatus.status;
      const prevGroupsCount = this.state.waStatus.groupsCount || 0;
      this.state.waStatus = e.detail;
      this.updateWaStatusBadge();
      this.updateQrModal();

      // Reload groups automatically when WhatsApp connects or syncs participating groups
      if (
        this.state.user &&
        ((prevStatus !== 'connected' && e.detail.status === 'connected') ||
          (e.detail.groupsCount && e.detail.groupsCount !== prevGroupsCount))
      ) {
        this.refreshGroupsData();
      }
    });

    window.addEventListener('wa:sessions-change', (e) => {
      this.state.waSessions = Array.isArray(e.detail) ? e.detail : [];
      if (this.state.user?.role === 'admin' && this.state.currentTab === 'users') {
        this.renderWaSessionsTable(this.state.waSessions);
      }
    });

    window.addEventListener('broadcast:progress', (e) => {
      this.updateLiveBroadcastProgress(e.detail);
    });

    window.addEventListener('broadcast:completed', (e) => {
      this.onBroadcastCompleted(e.detail);
    });

    window.addEventListener('broadcast:cancelled', (e) => {
      this.onBroadcastCancelled(e.detail);
    });
  },

  setupDelegatedEvents() {
    document.addEventListener('click', (e) => {
      // 1. Navigation Tabs
      const tabEl = e.target.closest('[data-tab]');
      if (tabEl) {
        e.preventDefault();
        const tab = tabEl.getAttribute('data-tab');
        if (tab) this.switchTab(tab);
        return;
      }

      // 2. Message Type Pills
      const msgTypeEl = e.target.closest('[data-msg-type]');
      if (msgTypeEl) {
        e.preventDefault();
        const type = msgTypeEl.getAttribute('data-msg-type');
        if (type) this.setBroadcastMessageType(type);
        return;
      }

      // 2b. Target Mode Pills (Groups / Individual Users / Both)
      const targetModeEl = e.target.closest('[data-target-mode]');
      if (targetModeEl) {
        e.preventDefault();
        const mode = targetModeEl.getAttribute('data-target-mode');
        if (mode) this.setBroadcastTargetMode(mode);
        return;
      }

      // 3. Formatting Buttons
      const formatEl = e.target.closest('[data-format-prefix]');
      if (formatEl) {
        e.preventDefault();
        const prefix = formatEl.getAttribute('data-format-prefix') || '';
        const suffix = formatEl.getAttribute('data-format-suffix') || '';
        this.insertFormatTag(prefix, suffix);
        return;
      }

      // 4. Insert Text / Placeholder / Emoji Buttons
      const insertEl = e.target.closest('[data-insert-text]');
      if (insertEl) {
        e.preventDefault();
        const text = insertEl.getAttribute('data-insert-text') || '';
        const targetId = insertEl.getAttribute('data-insert-target') || 'broadcast-message-text';
        this.insertTextIntoElement(targetId, text);
        return;
      }

      // 5. Action Buttons
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        const action = actionEl.getAttribute('data-action');
        if (action === 'open-wa-modal') { e.preventDefault(); this.openWaModal(); }
        else if (action === 'close-wa-modal') { e.preventDefault(); this.closeWaModal(); }
        else if (action === 'wa-refresh-qr') { e.preventDefault(); this.triggerWaConnect(true); }
        else if (action === 'wa-disconnect') { e.preventDefault(); this.triggerWaDisconnect(); }
        else if (action === 'open-save-template-modal') { e.preventDefault(); this.openSaveTemplateModal(); }
        else if (action === 'close-save-template-modal') { e.preventDefault(); this.closeSaveTemplateModal(); }
        else if (action === 'clear-composer') { e.preventDefault(); this.clearBroadcastComposer(); }
        else if (action === 'remove-broadcast-file') { e.preventDefault(); this.removeBroadcastFile(); }
        else if (action === 'close-confirm-modal') { e.preventDefault(); this.closeConfirmModal(); }
        else if (action === 'accept-confirm-modal') { e.preventDefault(); this.acceptConfirmModal(); }
        else if (action === 'search-groups-now') { e.preventDefault(); this.filterBroadcastGroups(); }
        else if (action === 'clear-group-search') { e.preventDefault(); this.clearGroupSearch(); }
        else if (action === 'select-matching-groups') { e.preventDefault(); this.selectMatchingGroups(); }
        else if (action === 'deselect-matching-groups') { e.preventDefault(); this.deselectMatchingGroups(); }
        else if (action === 'toggle-selected-only') { e.preventDefault(); this.toggleSelectedOnlyFilter(); }
        else if (action === 'select-all-groups') { e.preventDefault(); this.selectAllGroups(); }
        else if (action === 'deselect-all-groups') { e.preventDefault(); this.deselectAllGroups(); }
        else if (action === 'show-all-filtered-groups') {
          e.preventDefault();
          this.state.groupRenderLimit = 5000;
          this.filterBroadcastGroups();
        }
        else if (action === 'show-all-dir-groups') {
          e.preventDefault();
          this.state.dirRenderLimit = 5000;
          this.filterGroupsDirectory();
        }
        else if (action === 'search-contacts-now') { e.preventDefault(); this.filterBroadcastContacts(); }
        else if (action === 'clear-contact-search') { e.preventDefault(); this.clearContactSearch(); }
        else if (action === 'select-matching-contacts') { e.preventDefault(); this.selectMatchingContacts(); }
        else if (action === 'deselect-matching-contacts') { e.preventDefault(); this.deselectMatchingContacts(); }
        else if (action === 'toggle-selected-contacts-only') { e.preventDefault(); this.toggleSelectedContactsOnlyFilter(); }
        else if (action === 'select-all-contacts') { e.preventDefault(); this.selectAllContacts(); }
        else if (action === 'deselect-all-contacts') { e.preventDefault(); this.deselectAllContacts(); }
        else if (action === 'show-all-filtered-contacts') {
          e.preventDefault();
          this.state.contactRenderLimit = 5000;
          this.filterBroadcastContacts();
        }
        else if (action === 'show-all-dir-contacts') {
          e.preventDefault();
          this.state.contactDirRenderLimit = 5000;
          this.filterContactsDirectory();
        }
        else if (action === 'open-quick-paste-contacts-modal') { e.preventDefault(); this.openQuickPasteContactsModal(); }
        else if (action === 'close-quick-paste-contacts-modal') { e.preventDefault(); this.closeQuickPasteContactsModal(); }
        else if (action === 'open-add-contact-modal') { e.preventDefault(); this.openAddContactModal(); }
        else if (action === 'close-add-contact-modal') { e.preventDefault(); this.closeAddContactModal(); }
        else if (action === 'close-edit-contact-modal') { e.preventDefault(); this.closeEditContactModal(); }
        else if (action === 'open-import-contacts-modal') { e.preventDefault(); this.openImportContactsModal(); }
        else if (action === 'close-import-contacts-modal') { e.preventDefault(); this.closeImportContactsModal(); }
        else if (action === 'edit-contact') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.openEditContactModal(id);
        }
        else if (action === 'delete-contact') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.deleteContact(id);
        }
        else if (action === 'start-broadcast') { e.preventDefault(); this.launchBroadcast(); }
        else if (action === 'cancel-broadcast') { e.preventDefault(); this.cancelActiveBroadcast(); }
        else if (action === 'select-all-tpl-users' || action === 'clear-tpl-users') {
          e.preventDefault();
          const targetId = actionEl.getAttribute('data-target');
          const box = targetId ? document.getElementById(targetId) : null;
          if (box) {
            const checkAll = action === 'select-all-tpl-users';
            box.querySelectorAll('input[data-tpl-user-checkbox]').forEach(cb => {
              cb.checked = checkAll;
            });
          }
        }
        else if (action === 'open-create-template-modal') { e.preventDefault(); this.openCreateTemplateModal(); }
        else if (action === 'close-create-template-modal') { e.preventDefault(); this.closeCreateTemplateModal(); }
        else if (action === 'close-edit-template-modal') { e.preventDefault(); this.closeEditTemplateModal(); }
        else if (action === 'open-quick-paste-modal') { e.preventDefault(); this.openQuickPasteModal(); }
        else if (action === 'close-quick-paste-modal') { e.preventDefault(); this.closeQuickPasteModal(); }
        else if (action === 'open-add-group-modal') { e.preventDefault(); this.openAddGroupModal(); }
        else if (action === 'close-add-group-modal') { e.preventDefault(); this.closeAddGroupModal(); }
        else if (action === 'close-edit-group-modal') { e.preventDefault(); this.closeEditGroupModal(); }
        else if (action === 'open-import-groups-modal') { e.preventDefault(); this.openImportGroupsModal(); }
        else if (action === 'close-import-groups-modal') { e.preventDefault(); this.closeImportGroupsModal(); }
        else if (action === 'sync-groups') { e.preventDefault(); this.syncLiveGroups(); }
        else if (action === 'create-backup') { e.preventDefault(); this.triggerCreateBackup(); }
        else if (action === 'open-create-user-modal') { e.preventDefault(); this.openCreateUserModal(); }
        else if (action === 'close-create-user-modal') { e.preventDefault(); this.closeCreateUserModal(); }
        else if (action === 'close-job-details-modal') { e.preventDefault(); this.closeJobDetailsModal(); }
        else if (action === 'refresh-history') { e.preventDefault(); this.loadHistoryView(); }
        else if (action === 'toggle-mobile-drawer') {
          e.preventDefault();
          const d = document.getElementById('mobile-drawer');
          if (d) d.classList.toggle('hidden');
        }
        else if (action === 'close-mobile-drawer') {
          e.preventDefault();
          const d = document.getElementById('mobile-drawer');
          if (d) d.classList.add('hidden');
        }
        else if (action === 'logout') { e.preventDefault(); this.handleLogout(); }
        else if (action === 'use-template') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.useTemplateInDispatcher(id);
        }
        else if (action === 'edit-template') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.openEditTemplateModal(id);
        }
        else if (action === 'delete-template') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.deleteTemplate(id);
        }
        else if (action === 'edit-group') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.openEditGroupModal(id);
        }
        else if (action === 'delete-group') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.deleteGroup(id);
        }
        else if (action === 'delete-backup') {
          e.preventDefault();
          const fn = actionEl.getAttribute('data-filename');
          if (fn) this.deleteBackup(fn);
        }
        else if (action === 'view-job-details') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          if (!isNaN(id)) this.viewJobDetails(id);
        }
        else if (action === 'toggle-user-status') {
          e.preventDefault();
          const id = parseInt(actionEl.getAttribute('data-id'), 10);
          const next = parseInt(actionEl.getAttribute('data-next-active'), 10);
          if (!isNaN(id)) this.toggleUserStatus(id, next);
        }
        else if (action === 'refresh-wa-sessions') {
          e.preventDefault();
          this.loadWaSessions();
        }
        else if (action === 'admin-disconnect-session') {
          e.preventDefault();
          const uid = parseInt(actionEl.getAttribute('data-user-id'), 10);
          const label = actionEl.getAttribute('data-user-label') || `User #${uid}`;
          if (!isNaN(uid)) this.adminDisconnectSession(uid, label);
        }
      }
    });

    // Delegated Change Listener for checkboxes
    document.addEventListener('change', (e) => {
      const groupCb = e.target.closest('input[type="checkbox"][data-group-id]');
      if (groupCb) {
        const id = parseInt(groupCb.getAttribute('data-group-id'), 10);
        if (!isNaN(id)) {
          this.toggleGroupSelection(id, groupCb);
        }
      }
      const contactCb = e.target.closest('input[type="checkbox"][data-contact-id]');
      if (contactCb) {
        const id = parseInt(contactCb.getAttribute('data-contact-id'), 10);
        if (!isNaN(id)) {
          this.toggleContactSelection(id, contactCb);
        }
      }
    });
  },

  setupInputListeners() {
    // 1. Broadcast Template Dropdown & Message Inputs
    const tplSelect = document.getElementById('broadcast-template-select');
    if (tplSelect) {
      tplSelect.addEventListener('change', (e) => this.onTemplateDropdownChange(e.target.value));
    }

    const txtFileInput = document.getElementById('load-txt-file-input');
    if (txtFileInput) {
      txtFileInput.addEventListener('change', (e) => this.loadTextFile(e));
    }

    const mediaInput = document.getElementById('broadcast-media-file-input');
    if (mediaInput) {
      mediaInput.addEventListener('change', (e) => this.onBroadcastFileSelected(e));
    }

    const msgTextarea = document.getElementById('broadcast-message-text');
    if (msgTextarea) {
      msgTextarea.addEventListener('input', () => this.updateBroadcastLivePreview());

      // Allow dropping a .txt file straight into the textarea
      msgTextarea.addEventListener('dragover', (e) => {
        if (this.state.user?.role !== 'admin') return;
        e.preventDefault();
        msgTextarea.classList.add('ring-2', 'ring-emerald-500/40', 'border-emerald-500');
      });
      msgTextarea.addEventListener('dragleave', () => {
        msgTextarea.classList.remove('ring-2', 'ring-emerald-500/40', 'border-emerald-500');
      });
      msgTextarea.addEventListener('drop', (e) => {
        if (this.state.user?.role !== 'admin') return;
        const file = e.dataTransfer?.files?.[0];
        if (file && (file.type === 'text/plain' || /\.(txt|text|csv)$/i.test(file.name))) {
          e.preventDefault();
          msgTextarea.classList.remove('ring-2', 'ring-emerald-500/40', 'border-emerald-500');
          this.readTextFileIntoComposer(file);
        }
      });
    }

    // Drag & Drop onto Media Box + click anywhere on dropbox card
    const dropTarget = document.getElementById('media-drop-target');
    if (dropTarget) {
      dropTarget.addEventListener('click', (e) => {
        if (mediaInput && e.target !== mediaInput) {
          mediaInput.click();
        }
      });
      dropTarget.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropTarget.classList.add('border-emerald-500', 'bg-emerald-50/40');
      });
      dropTarget.addEventListener('dragleave', () => {
        dropTarget.classList.remove('border-emerald-500', 'bg-emerald-50/40');
      });
      dropTarget.addEventListener('drop', (e) => {
        e.preventDefault();
        dropTarget.classList.remove('border-emerald-500', 'bg-emerald-50/40');
        const file = e.dataTransfer?.files?.[0];
        if (file) {
          this.applySelectedBroadcastFile(file);
        }
      });
    }

    // Paste Screenshot / Image directly into Step 1 Composer (Admin only)
    const step1Card = document.getElementById('step1-composer-card');
    if (step1Card) {
      step1Card.addEventListener('paste', (e) => {
        if (this.state.user?.role !== 'admin') return;
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              this.applySelectedBroadcastFile(file);
              this.showToast('Pasted image attached from clipboard!', 'success');
              break;
            }
          }
        }
      });
    }

    // 2. Step 2 Group Search, Category Filter & Direct .txt Import
    const groupSearch = document.getElementById('broadcast-group-search');
    if (groupSearch) {
      groupSearch.addEventListener('input', () => {
        this.state.groupRenderLimit = 200;
        this.filterBroadcastGroups();
      });
      groupSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.filterBroadcastGroups();
        }
      });
    }

    const groupCatFilter = document.getElementById('broadcast-group-category-filter');
    if (groupCatFilter) {
      groupCatFilter.addEventListener('change', () => {
        this.state.groupRenderLimit = 200;
        this.filterBroadcastGroups();
      });
    }

    const directGroupFile = document.getElementById('import-groups-direct-input');
    if (directGroupFile) {
      directGroupFile.addEventListener('change', (e) => this.importGroupsFileDirect(e));
    }

    // 3. Groups Directory Search & Filter
    const dirSearch = document.getElementById('groups-dir-search');
    if (dirSearch) {
      dirSearch.addEventListener('input', () => {
        this.state.dirRenderLimit = 200;
        this.filterGroupsDirectory();
      });
    }

    const dirCat = document.getElementById('groups-dir-category-filter');
    if (dirCat) {
      dirCat.addEventListener('change', () => {
        this.state.dirRenderLimit = 200;
        this.filterGroupsDirectory();
      });
    }

    // 3b. Step 2 Individual Contacts Search, Filter, Import & Directory Search
    const contactSearch = document.getElementById('broadcast-contact-search');
    if (contactSearch) {
      contactSearch.addEventListener('input', () => {
        this.state.contactRenderLimit = 200;
        this.filterBroadcastContacts();
      });
      contactSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.filterBroadcastContacts();
        }
      });
    }

    const contactCatFilter = document.getElementById('broadcast-contact-category-filter');
    if (contactCatFilter) {
      contactCatFilter.addEventListener('change', () => {
        this.state.contactRenderLimit = 200;
        this.filterBroadcastContacts();
      });
    }

    const directContactFile = document.getElementById('import-contacts-direct-input');
    if (directContactFile) {
      directContactFile.addEventListener('change', (e) => this.importContactsFileDirect(e));
    }

    const contactDirSearch = document.getElementById('contacts-dir-search');
    if (contactDirSearch) {
      contactDirSearch.addEventListener('input', () => {
        this.state.contactDirRenderLimit = 200;
        this.filterContactsDirectory();
      });
    }

    const contactDirCat = document.getElementById('contacts-dir-category-filter');
    if (contactDirCat) {
      contactDirCat.addEventListener('change', () => {
        this.state.contactDirRenderLimit = 200;
        this.filterContactsDirectory();
      });
    }

    // 4. Simulation Mode Toggle & Template Modal Selectors
    const simToggle = document.getElementById('simulation-mode-toggle');
    if (simToggle) {
      simToggle.addEventListener('change', (e) => this.toggleSimulationMode(e.target.checked));
    }

    const newTplType = document.getElementById('new-template-type');
    if (newTplType) {
      newTplType.addEventListener('change', () => this.onMessageTypeChange());
    }

    const editTplType = document.getElementById('edit-template-type');
    if (editTplType) {
      editTplType.addEventListener('change', () => this.onEditMessageTypeChange());
    }

    const createTxtInput = document.getElementById('create-template-txt-input');
    if (createTxtInput) {
      createTxtInput.addEventListener('change', (e) => {
        this.readTxtFileIntoTextarea(e.target?.files?.[0], 'template-content-textarea');
      });
    }

    const editTxtInput = document.getElementById('edit-template-txt-input');
    if (editTxtInput) {
      editTxtInput.addEventListener('change', (e) => {
        this.readTxtFileIntoTextarea(e.target?.files?.[0], 'edit-template-content');
      });
    }

    // 5. Modal Form Submissions
    const bindSubmit = (id, handler) => {
      const form = document.getElementById(id);
      if (form) form.addEventListener('submit', (e) => handler.call(this, e));
    };

    bindSubmit('save-template-form', this.submitSaveAsTemplate);
    bindSubmit('quick-paste-form', this.submitQuickPaste);
    bindSubmit('add-group-form', this.submitAddGroup);
    bindSubmit('edit-group-form', this.submitEditGroup);
    bindSubmit('create-template-form', this.submitCreateTemplate);
    bindSubmit('edit-template-form', this.submitEditTemplate);
    bindSubmit('import-groups-form', this.submitImportGroups);
    bindSubmit('quick-paste-contacts-form', this.submitQuickPasteContacts);
    bindSubmit('add-contact-form', this.submitAddContact);
    bindSubmit('edit-contact-form', this.submitEditContact);
    bindSubmit('import-contacts-form', this.submitImportContacts);
    bindSubmit('create-user-form', this.submitCreateUser);
  },

  showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    const colors = {
      success: 'bg-emerald-600 text-white shadow-emerald-500/30',
      error: 'bg-rose-600 text-white shadow-rose-500/30',
      warning: 'bg-amber-500 text-white shadow-amber-500/30',
      info: 'bg-slate-800 text-white shadow-slate-900/30'
    };

    const icons = { success: '✓', error: '✕', warning: '⚠', info: 'ℹ' };

    toast.className = `flex items-center gap-3 px-4 py-3 rounded-xl shadow-xl text-sm font-medium transition-all transform duration-300 translate-y-2 opacity-0 ${colors[type] || colors.info}`;
    toast.innerHTML = `<span class="font-bold text-base">${icons[type] || 'ℹ'}</span><span>${escapeHtml(message)}</span>`;

    container.appendChild(toast);
    setTimeout(() => toast.classList.remove('translate-y-2', 'opacity-0'), 10);

    setTimeout(() => {
      toast.classList.add('opacity-0', '-translate-y-2');
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  },

  // In-page confirmation modal (works in all browsers & embedded webviews)
  openConfirmModal(title, body, onConfirm, confirmLabel = 'Confirm & Proceed') {
    const modal = document.getElementById('confirm-action-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const bodyEl = document.getElementById('confirm-modal-body');
    const btnEl = document.getElementById('confirm-modal-accept-btn');

    if (!modal) return;
    if (titleEl) titleEl.textContent = title;
    if (bodyEl) bodyEl.textContent = body;
    if (btnEl) btnEl.textContent = confirmLabel;
    this.state.confirmCallback = onConfirm;
    modal.classList.remove('hidden');
  },

  closeConfirmModal() {
    const modal = document.getElementById('confirm-action-modal');
    if (modal) modal.classList.add('hidden');
    this.state.confirmCallback = null;
  },

  async acceptConfirmModal() {
    const cb = this.state.confirmCallback;
    this.closeConfirmModal();
    if (typeof cb === 'function') {
      await cb();
    }
  },

  // -------------------------------------------------------------
  // VIEW RENDERING
  // -------------------------------------------------------------
  renderLogin() {
    if (window.SocketClient) SocketClient.disconnect();
    const loginView = document.getElementById('login-view');
    const appView = document.getElementById('app-view');
    if (loginView) loginView.classList.remove('hidden');
    if (appView) appView.classList.add('hidden');

    const demoSection = document.getElementById('demo-login-section');
    if (demoSection) {
      fetch('/api/auth/public-config')
        .then(r => r.json())
        .then(cfg => {
          if (cfg && cfg.demoLoginEnabled) demoSection.classList.remove('hidden');
          else demoSection.classList.add('hidden');
        })
        .catch(() => demoSection.classList.add('hidden'));
    }
  },

  applyRolePermissions() {
    const isAdmin = this.state.user?.role === 'admin';
    const titleEl = document.getElementById('broadcast-subject-title');
    const textEl = document.getElementById('broadcast-message-text');
    const readonlyBanner = document.getElementById('user-readonly-banner');
    const emptyBanner = document.getElementById('user-no-templates-banner');

    if (titleEl) {
      titleEl.readOnly = !isAdmin;
      titleEl.classList.toggle('bg-slate-50', !isAdmin);
      titleEl.classList.toggle('text-slate-600', !isAdmin);
    }
    if (textEl) {
      textEl.readOnly = !isAdmin;
      textEl.classList.toggle('bg-slate-50', !isAdmin);
      textEl.classList.toggle('text-slate-600', !isAdmin);
    }
    if (readonlyBanner) {
      readonlyBanner.classList.toggle('hidden', isAdmin);
    }
    if (emptyBanner) {
      emptyBanner.classList.toggle('hidden', isAdmin || this.state.templates.length > 0);
    }
  },

  resetUserSessionState() {
    this.state.templates = [];
    this.state.selectedTemplateId = null;
    this.state.currentAttachedFile = null;
    this.state.groups = [];
    this.state.groupCategories = [];
    this.state.selectedGroupIds = new Set();
    this.state.showSelectedOnly = false;
    this.state.targetMode = 'groups';
    this.state.contacts = [];
    this.state.contactCategories = [];
    this.state.selectedContactIds = new Set();
    this.state.showSelectedContactsOnly = false;
    this.state.activeJobId = null;
    this.state.usersList = [];
    this.state.waSessions = [];

    const monitor = document.getElementById('broadcast-live-monitor');
    if (monitor) monitor.classList.add('hidden');
    const feed = document.getElementById('live-logs-feed');
    if (feed) feed.innerHTML = '';

    this.clearBroadcastComposer(true);
  },

  async ensureUsersLoaded(force = false) {
    if (this.state.user?.role !== 'admin') return [];
    if (!force && Array.isArray(this.state.usersList) && this.state.usersList.length > 0) {
      return this.state.usersList;
    }
    try {
      const res = await API.getUsers();
      this.state.usersList = res.users || [];
    } catch (_) {
      this.state.usersList = this.state.usersList || [];
    }
    return this.state.usersList;
  },

  renderTemplateUserMappingCheckboxes(containerId, selectedUserIds = []) {
    const box = document.getElementById(containerId);
    if (!box) return;
    const selectedSet = new Set((selectedUserIds || []).map(id => Number(id)));
    const users = Array.isArray(this.state.usersList) ? this.state.usersList : [];
    const activeUsers = users.filter(u => u.is_active);
    const ordered = [
      ...activeUsers.filter(u => u.role !== 'admin'),
      ...activeUsers.filter(u => u.role === 'admin')
    ];

    if (ordered.length === 0) {
      box.innerHTML = `<div class="col-span-full text-slate-400 italic py-1">No active users found.</div>`;
      return;
    }

    box.innerHTML = ordered.map(u => {
      const checked = selectedSet.has(Number(u.id)) ? 'checked' : '';
      const roleTag = u.role === 'admin'
        ? '<span class="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 uppercase">Admin</span>'
        : '<span class="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 uppercase">User</span>';
      return `
        <label class="flex items-center gap-2 p-2 rounded-lg bg-white border border-slate-200 hover:border-emerald-400 cursor-pointer transition">
          <input type="checkbox" value="${u.id}" data-tpl-user-checkbox="true" ${checked}
                 class="w-4 h-4 rounded accent-emerald-600 cursor-pointer shrink-0">
          <div class="min-w-0 flex-1">
            <div class="font-semibold text-slate-800 truncate">${escapeHtml(u.display_name || u.username)}${roleTag}</div>
            <div class="text-[11px] text-slate-400 font-mono truncate">@${escapeHtml(u.username)}</div>
          </div>
        </label>
      `;
    }).join('');
  },

  getSelectedTemplateUserIds(containerId) {
    const box = document.getElementById(containerId);
    if (!box) return [];
    return Array.from(box.querySelectorAll('input[data-tpl-user-checkbox]:checked'))
      .map(cb => parseInt(cb.value, 10))
      .filter(id => Number.isInteger(id) && id > 0);
  },

  readTxtFileIntoTextarea(file, textareaId) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.txt') && !file.type.startsWith('text/')) {
      this.showToast('Please select a valid .txt file.', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const textarea = document.getElementById(textareaId);
      if (textarea) {
        textarea.value = String(reader.result || '').replace(/\r\n/g, '\n');
        this.showToast(`Loaded "${file.name}" into template message.`, 'success');
      }
    };
    reader.readAsText(file);
  },

  importContactsFileDirect(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const content = e.target.result || '';
      event.target.value = '';
      try {
        this.showToast(`Reading ${file.name} and matching contacts...`, 'info');
        const res = await API.quickPasteContacts(content, 'Imported');
        this.showToast(res.message, 'success');

        await this.refreshContactsData();
        if (res.contactIds && Array.isArray(res.contactIds)) {
          res.contactIds.forEach(id => this.state.selectedContactIds.add(id));
        }
        this.renderBroadcastContacts();
      } catch (err) {
        this.showToast(err.message, 'error');
      }
    };
    reader.readAsText(file);
  },

  renderApp() {
    const loginView = document.getElementById('login-view');
    const appView = document.getElementById('app-view');
    if (loginView) loginView.classList.add('hidden');
    if (appView) appView.classList.remove('hidden');

    if (window.SocketClient) SocketClient.init();

    const name = this.state.user?.displayName || this.state.user?.username || 'User';
    const role = (this.state.user?.role || 'user').toUpperCase();

    const nameEl = document.getElementById('user-display-name');
    const roleEl = document.getElementById('user-role-badge');
    if (nameEl) nameEl.textContent = name;
    if (roleEl) roleEl.textContent = role;

    const adminNavItems = document.querySelectorAll('.admin-only');
    adminNavItems.forEach(el => {
      if (this.state.user?.role === 'admin') {
        el.classList.remove('hidden');
      } else {
        el.classList.add('hidden');
      }
    });

    this.applyRolePermissions();

    if (this.state.user?.role === 'admin') {
      this.ensureUsersLoaded(true);
    }

    API.getWhatsAppStatus().then(res => {
      this.state.waStatus = res;
      this.updateWaStatusBadge();
    }).catch(() => {});

    this.switchTab('broadcast');
  },

  switchTab(tabName) {
    if (['history', 'backup', 'users'].includes(tabName) && this.state.user?.role !== 'admin') {
      this.showToast('Access denied. Administrator privileges required.', 'error');
      tabName = 'broadcast';
    }
    this.state.currentTab = tabName;

    document.querySelectorAll('.nav-tab').forEach(btn => {
      const isTarget = btn.getAttribute('data-tab') === tabName;
      if (isTarget) {
        btn.classList.add('bg-emerald-500/10', 'text-emerald-600', 'font-semibold');
        btn.classList.remove('text-slate-600', 'hover:bg-slate-100');
      } else {
        btn.classList.remove('bg-emerald-500/10', 'text-emerald-600', 'font-semibold');
        btn.classList.add('text-slate-600', 'hover:bg-slate-100');
      }
    });

    document.querySelectorAll('.mobile-nav-tab').forEach(btn => {
      const isTarget = btn.getAttribute('data-tab') === tabName;
      if (isTarget) {
        btn.classList.add('text-emerald-600');
        btn.classList.remove('text-slate-400');
      } else {
        btn.classList.remove('text-emerald-600');
        btn.classList.add('text-slate-400');
      }
    });

    const drawer = document.getElementById('mobile-drawer');
    if (drawer) drawer.classList.add('hidden');

    document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.add('hidden'));

    const targetPanel = document.getElementById(`panel-${tabName}`);
    if (targetPanel) {
      targetPanel.classList.remove('hidden');
    }

    if (tabName === 'broadcast') this.loadBroadcastView();
    if (tabName === 'templates') this.loadTemplatesView();
    if (tabName === 'groups') this.loadGroupsView();
    if (tabName === 'contacts') this.loadContactsView();
    if (tabName === 'history') this.loadHistoryView();
    if (tabName === 'backup') this.loadBackupView();
    if (tabName === 'users') this.loadUsersView();
  },

  // -------------------------------------------------------------
  // WHATSAPP STATUS, QR CODE & POLLING FALLBACK
  // -------------------------------------------------------------
  updateWaStatusBadge() {
    const badge = document.getElementById('wa-status-pill');
    const dot = document.getElementById('wa-status-dot');
    const text = document.getElementById('wa-status-text');
    const isAdmin = this.state.user?.role === 'admin';

    if (!badge || !dot || !text) return;

    if (this.state.waStatus.simulationMode) {
      badge.className = 'flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 cursor-pointer';
      dot.className = 'w-2.5 h-2.5 rounded-full bg-blue-500';
      text.textContent = 'Simulation Mode';
    } else if (this.state.waStatus.status === 'connected') {
      badge.className = 'flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-pointer';
      dot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-500 pulse-green';
      text.textContent = isAdmin
        ? `Online: +${this.state.waStatus.connectedUser || 'Linked'}`
        : 'My WhatsApp: Ready';
    } else if (this.state.waStatus.status === 'qr_ready') {
      badge.className = 'flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-300 cursor-pointer';
      dot.className = 'w-2.5 h-2.5 rounded-full bg-amber-500 pulse-amber';
      text.textContent = 'QR Ready (Click to scan)';
    } else if (this.state.waStatus.status === 'connecting') {
      badge.className = 'flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 cursor-pointer';
      dot.className = 'w-2.5 h-2.5 rounded-full bg-amber-500 pulse-amber';
      text.textContent = 'Connecting...';
    } else {
      badge.className = 'flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer';
      dot.className = 'w-2.5 h-2.5 rounded-full bg-slate-400';
      text.textContent = 'Link My WhatsApp (QR)';
    }
  },

  async openWaModal() {
    const modal = document.getElementById('wa-modal');
    if (!modal) return;
    modal.classList.remove('hidden');

    const errorEl = document.getElementById('wa-qr-error');
    if (errorEl) errorEl.classList.add('hidden');

    try {
      const latest = await API.getWhatsAppStatus();
      this.state.waStatus = latest;
      this.updateWaStatusBadge();
    } catch (_) {}

    const simToggle = document.getElementById('simulation-mode-toggle');
    if (simToggle) simToggle.checked = Boolean(this.state.waStatus.simulationMode);

    this.updateQrModal();
    this.startWaStatusPolling();

    if (this.state.waStatus.status !== 'connected' && !this.state.waStatus.qrCode) {
      await this.triggerWaConnect(false);
    }
  },

  closeWaModal() {
    const modal = document.getElementById('wa-modal');
    if (modal) modal.classList.add('hidden');
    this.stopWaStatusPolling();
  },

  startWaStatusPolling() {
    this.stopWaStatusPolling();
    this.state.waPollTimer = setInterval(async () => {
      const modal = document.getElementById('wa-modal');
      if (!modal || modal.classList.contains('hidden')) {
        this.stopWaStatusPolling();
        return;
      }
      try {
        const res = await API.getWhatsAppStatus();
        const prevStatus = this.state.waStatus.status;
        const changed = res.status !== this.state.waStatus.status || res.qrCode !== this.state.waStatus.qrCode;
        this.state.waStatus = res;
        if (changed) {
          this.updateWaStatusBadge();
          this.updateQrModal();
        }
        if (prevStatus !== 'connected' && res.status === 'connected') {
          this.refreshGroupsData();
        }
      } catch (_) {}
    }, 1500);
  },

  stopWaStatusPolling() {
    if (this.state.waPollTimer) {
      clearInterval(this.state.waPollTimer);
      this.state.waPollTimer = null;
    }
  },

  updateQrModal() {
    const isAdmin = this.state.user?.role === 'admin';
    const isConnected = this.state.waStatus.status === 'connected';
    const banner = document.getElementById('wa-connected-banner');
    const qrContainer = document.getElementById('wa-qr-container');
    const userHint = document.getElementById('wa-user-connected-hint');
    const phoneSpan = document.getElementById('wa-connected-phone');
    const qrImg = document.getElementById('wa-qr-image');
    const loadingEl = document.getElementById('wa-qr-loading');
    const loadingTextEl = document.getElementById('wa-qr-loading-text');
    const errorEl = document.getElementById('wa-qr-error');

    if (isConnected) {
      if (banner) banner.classList.remove('hidden');
      if (qrContainer) qrContainer.classList.add('hidden');
      if (userHint) userHint.classList.toggle('hidden', isAdmin);
      if (phoneSpan) phoneSpan.textContent = isAdmin ? `+${this.state.waStatus.connectedUser || 'Linked Phone'}` : '';
      return;
    }

    if (banner) banner.classList.add('hidden');
    if (userHint) userHint.classList.add('hidden');
    if (qrContainer) qrContainer.classList.remove('hidden');

    if (this.state.waStatus.qrCode && qrImg) {
      qrImg.src = this.state.waStatus.qrCode;
      qrImg.classList.remove('hidden');
      if (loadingEl) loadingEl.classList.add('hidden');
      if (errorEl) errorEl.classList.add('hidden');
    } else if (qrImg) {
      qrImg.classList.add('hidden');
      qrImg.removeAttribute('src');
      if (loadingEl) loadingEl.classList.remove('hidden');
      if (loadingTextEl) {
        loadingTextEl.textContent =
          this.state.waStatus.status === 'connecting'
            ? 'Connecting to WhatsApp servers...'
            : 'Requesting QR code...';
      }
    }
  },

  async triggerWaConnect(force = false) {
    if (this.state.isConnectingWa && !force) return;
    this.state.isConnectingWa = true;

    const refreshBtn = document.getElementById('wa-refresh-qr-btn');
    const errorEl = document.getElementById('wa-qr-error');
    const loadingEl = document.getElementById('wa-qr-loading');
    const qrImg = document.getElementById('wa-qr-image');

    if (errorEl) errorEl.classList.add('hidden');
    if (force && qrImg) {
      qrImg.classList.add('hidden');
      qrImg.removeAttribute('src');
      if (loadingEl) loadingEl.classList.remove('hidden');
    }
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = 'Generating QR Code...';
    }

    try {
      const res = await API.connectWhatsApp(force);
      this.state.waStatus = {
        ...this.state.waStatus,
        status: res.status || this.state.waStatus.status,
        qrCode: res.qrCode !== undefined ? res.qrCode : this.state.waStatus.qrCode,
        connectedUser: res.connectedUser !== undefined ? res.connectedUser : this.state.waStatus.connectedUser,
        simulationMode: res.simulationMode !== undefined ? res.simulationMode : this.state.waStatus.simulationMode
      };
      this.updateWaStatusBadge();
      this.updateQrModal();
      if (res.qrCode) {
        this.showToast('QR code ready — scan with WhatsApp Linked Devices.', 'success');
      }
    } catch (err) {
      if (errorEl) {
        errorEl.textContent = err.message || 'Could not generate QR code.';
        errorEl.classList.remove('hidden');
      }
      this.showToast('Connect error: ' + err.message, 'error');
    } finally {
      this.state.isConnectingWa = false;
      if (refreshBtn) {
        refreshBtn.disabled = false;
        refreshBtn.textContent = 'Refresh QR Code';
      }
    }
  },

  async triggerWaDisconnect() {
    try {
      await API.disconnectWhatsApp();
      this.state.waStatus.status = 'disconnected';
      this.state.waStatus.qrCode = null;
      this.state.waStatus.connectedUser = null;
      this.showToast('WhatsApp session cleared.', 'info');
      this.updateWaStatusBadge();
      this.updateQrModal();
    } catch (err) {
      this.showToast('Disconnect error: ' + err.message, 'error');
    }
  },

  async toggleSimulationMode(enabled) {
    try {
      const res = await API.toggleSimulationMode(enabled);
      this.state.waStatus.simulationMode = res.simulationMode;
      this.updateWaStatusBadge();
      this.showToast(`Simulation mode ${enabled ? 'ENABLED' : 'DISABLED'}.`, 'success');
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  // -------------------------------------------------------------
  // BROADCAST DISPATCHER
  // -------------------------------------------------------------
  async refreshGroupsData() {
    try {
      const groupsRes = await API.getGroups({ all: 'true' });
      this.state.groups = groupsRes.groups || [];
      this.state.groupCategories = groupsRes.categories || [];
      this.populateCategoryFilters();
      this.filterBroadcastGroups();
      if (this.state.currentTab === 'groups') {
        this.filterGroupsDirectory();
      }
    } catch (_) {}
  },

  populateCategoryFilters() {
    const categories = Array.from(new Set([
      ...this.state.groupCategories,
      ...this.state.groups.map(g => g.category).filter(Boolean)
    ])).sort();

    [
      document.getElementById('broadcast-group-category-filter'),
      document.getElementById('groups-dir-category-filter')
    ].forEach(selectEl => {
      if (!selectEl) return;
      const prevVal = selectEl.value || 'All';
      selectEl.innerHTML = `<option value="All">All Categories (${this.state.groups.length})</option>` +
        categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      selectEl.value = categories.includes(prevVal) ? prevVal : 'All';
    });
  },

  async loadBroadcastView() {
    try {
      const [templatesRes, groupsRes, contactsRes, activeRes] = await Promise.all([
        API.getTemplates(),
        API.getGroups({ all: 'true' }),
        API.getContacts({ all: 'true' }),
        API.getActiveJobs()
      ]);

      this.state.templates = templatesRes.templates || [];
      this.renderTemplateSelector();

      this.state.groups = groupsRes.groups || [];
      this.state.groupCategories = groupsRes.categories || [];
      this.populateCategoryFilters();
      this.filterBroadcastGroups();

      this.state.contacts = contactsRes.contacts || [];
      this.state.contactCategories = contactsRes.categories || [];
      this.populateContactCategoryFilters();
      this.filterBroadcastContacts();

      this.setBroadcastTargetMode(this.state.targetMode || 'groups');

      if (activeRes.activeJobs && activeRes.activeJobs.length > 0) {
        this.state.activeJobId = activeRes.activeJobs[0].id;
        this.showActiveBroadcastCard(activeRes.activeJobs[0]);
      }

      this.updateBroadcastLivePreview();
      this.updateGroupSelectionBadges();
      this.updateContactSelectionBadges();
      this.applyRolePermissions();

      if (this.state.user?.role !== 'admin') {
        if (this.state.templates.length > 0) {
          const stillAssigned = this.state.templates.some(t => t.id === this.state.selectedTemplateId);
          const targetId = stillAssigned ? this.state.selectedTemplateId : this.state.templates[0].id;
          const select = document.getElementById('broadcast-template-select');
          if (select) select.value = String(targetId);
          this.onTemplateDropdownChange(targetId);
        } else {
          this.clearBroadcastComposer(true);
        }
      }
    } catch (err) {
      this.showToast('Failed to load broadcast view: ' + err.message, 'error');
    }
  },

  async refreshContactsData() {
    try {
      const contactsRes = await API.getContacts({ all: 'true' });
      this.state.contacts = contactsRes.contacts || [];
      this.state.contactCategories = contactsRes.categories || [];
      this.populateContactCategoryFilters();
      this.filterBroadcastContacts();
      if (this.state.currentTab === 'contacts') {
        this.filterContactsDirectory();
      }
    } catch (_) {}
  },

  populateContactCategoryFilters() {
    const categories = Array.from(new Set([
      ...this.state.contactCategories,
      ...this.state.contacts.map(c => c.category).filter(Boolean)
    ])).sort();

    [
      document.getElementById('broadcast-contact-category-filter'),
      document.getElementById('contacts-dir-category-filter')
    ].forEach(selectEl => {
      if (!selectEl) return;
      const prevVal = selectEl.value || 'All';
      selectEl.innerHTML = `<option value="All">All Categories (${this.state.contacts.length})</option>` +
        categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      selectEl.value = categories.includes(prevVal) ? prevVal : 'All';
    });
  },

  renderTemplateSelector() {
    const select = document.getElementById('broadcast-template-select');
    if (!select) return;

    const isAdmin = this.state.user?.role === 'admin';
    const emptyBanner = document.getElementById('user-no-templates-banner');
    if (emptyBanner) {
      emptyBanner.classList.toggle('hidden', isAdmin || this.state.templates.length > 0);
    }

    if (!isAdmin && this.state.templates.length === 0) {
      select.innerHTML = `<option value="">📭 No templates mapped to your account</option>`;
      return;
    }

    select.innerHTML = `<option value="">⚡ Load a Saved Template...</option>` +
      this.state.templates.map(t => {
        const badge = t.message_type === 'image' ? '🖼️ Image'
          : (t.message_type === 'document' ? '📄 Doc'
          : (t.message_type === 'video' ? '🎥 Video'
          : (t.message_type === 'audio' ? '🎵 Audio' : '📝 Text')));
        return `<option value="${t.id}">${badge} — ${escapeHtml(t.title)}</option>`;
      }).join('');
  },

  onTemplateDropdownChange(templateId) {
    if (!templateId) return;
    const template = this.state.templates.find(t => t.id === parseInt(templateId, 10));
    if (!template) return;

    this.state.selectedTemplateId = template.id;

    const titleInput = document.getElementById('broadcast-subject-title');
    if (titleInput) titleInput.value = template.title || '';

    const textarea = document.getElementById('broadcast-message-text');
    if (textarea) textarea.value = template.content_text || '';

    if (template.file_name) {
      this.state.currentAttachedFile = {
        name: template.file_name,
        size: template.file_size || 0,
        mime: template.file_mime || '',
        url: template.file_url || null,
        fileObj: null
      };
      this.setBroadcastMessageType(template.message_type || 'image');
      this.showAttachmentInfo(template.file_name, template.file_size || 0, template.file_url || null, template.file_mime || '');
    } else {
      this.removeBroadcastFile();
      this.setBroadcastMessageType(template.message_type || 'text');
    }

    this.updateBroadcastLivePreview();
    const isAdmin = this.state.user?.role === 'admin';
    this.showToast(
      isAdmin
        ? `Loaded "${template.title}". You can edit the text or change the image before sending.`
        : `Loaded "${template.title}" (Read-only approved template).`,
      'info'
    );
  },

  setBroadcastMessageType(type) {
    this.state.broadcastMessageType = type;

    ['text', 'image', 'document', 'video', 'audio'].forEach(t => {
      const btn = document.getElementById(`btn-type-${t}`);
      if (!btn) return;
      if (t === type) {
        btn.className = 'px-2.5 py-1 rounded-lg text-xs font-bold transition bg-emerald-600 text-white cursor-pointer';
      } else {
        btn.className = 'px-2.5 py-1 rounded-lg text-xs font-bold transition bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer';
      }
    });

    const fileInput = document.getElementById('broadcast-media-file-input');
    if (fileInput) {
      if (type === 'image') fileInput.accept = 'image/*,.jpg,.jpeg,.png,.webp,.gif';
      else if (type === 'document') fileInput.accept = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv';
      else if (type === 'video') fileInput.accept = 'video/*,.mp4,.webm,.mov,.mkv';
      else if (type === 'audio') fileInput.accept = 'audio/*,.mp3,.ogg,.wav,.m4a,.aac';
      else fileInput.accept = 'image/*,.jpg,.jpeg,.png,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.mp4,.webm,.mov,.mp3,.ogg,.wav,.m4a';
    }

    const pill = document.getElementById('attached-status-pill');
    if (pill) {
      if (type === 'text' && !this.state.currentAttachedFile) {
        pill.textContent = 'Text Only (No File)';
        pill.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 uppercase';
      } else if (this.state.currentAttachedFile) {
        pill.textContent = `Attached: ${this.state.currentAttachedFile.name}`;
        pill.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 uppercase';
      } else {
        pill.textContent = `Select ${type.toUpperCase()} File Below`;
        pill.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 uppercase';
      }
    }

    this.updateBroadcastLivePreview();
  },

  onBroadcastFileSelected(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    this.applySelectedBroadcastFile(file);
  },

  applySelectedBroadcastFile(file) {
    const mime = file.type || '';
    const lowerName = (file.name || '').toLowerCase();

    if (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/.test(lowerName)) {
      this.setBroadcastMessageType('image');
    } else if (mime.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/.test(lowerName)) {
      this.setBroadcastMessageType('video');
    } else if (mime.startsWith('audio/') || /\.(mp3|ogg|wav|m4a|aac)$/.test(lowerName)) {
      this.setBroadcastMessageType('audio');
    } else {
      this.setBroadcastMessageType('document');
    }

    const objectUrl = URL.createObjectURL(file);
    this.state.currentAttachedFile = {
      name: file.name,
      size: file.size,
      mime: mime,
      url: objectUrl,
      fileObj: file
    };

    this.showAttachmentInfo(file.name, file.size, objectUrl, mime);
    this.updateBroadcastLivePreview();
    this.showToast(`Selected file: ${file.name}`, 'success');
  },

  showAttachmentInfo(name, size, previewUrl = null, mime = '') {
    const previewBox = document.getElementById('media-attachment-preview-box');
    const thumbContainer = document.getElementById('attachment-thumb-container');
    const fnEl = document.getElementById('attachment-filename');
    const fsEl = document.getElementById('attachment-filesize');
    const pill = document.getElementById('attached-status-pill');

    if (!previewBox) return;

    previewBox.classList.remove('hidden');
    if (fnEl) fnEl.textContent = name;
    if (fsEl) fsEl.textContent = `${(size / 1024).toFixed(1)} KB`;

    if (pill) {
      pill.textContent = `Attached: ${name}`;
      pill.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 uppercase';
    }

    const isImg = (mime && mime.startsWith('image/')) || /\.(jpg|jpeg|png|webp|gif)$/i.test(name);
    const isVid = (mime && mime.startsWith('video/')) || /\.(mp4|webm|mov|mkv)$/i.test(name);
    const isAud = (mime && mime.startsWith('audio/')) || /\.(mp3|wav|ogg|m4a|aac)$/i.test(name);

    if (thumbContainer) {
      if (previewUrl && isImg) {
        thumbContainer.innerHTML = `<img src="${previewUrl}" alt="Thumbnail" class="w-full h-full object-cover">`;
      } else if (isImg) {
        thumbContainer.innerHTML = `<span class="text-2xl">🖼️</span>`;
      } else if (isVid) {
        thumbContainer.innerHTML = `<span class="text-2xl">🎥</span>`;
      } else if (isAud) {
        thumbContainer.innerHTML = `<span class="text-2xl">🎵</span>`;
      } else {
        thumbContainer.innerHTML = `<span class="text-2xl">📄</span>`;
      }
    }

    const bubbleImgContainer = document.getElementById('bubble-image-preview-container');
    const bubbleImg = document.getElementById('bubble-image-preview');
    if (bubbleImgContainer && bubbleImg) {
      if (previewUrl && isImg) {
        bubbleImgContainer.classList.remove('hidden');
        bubbleImg.src = previewUrl;
      } else {
        bubbleImgContainer.classList.add('hidden');
        bubbleImg.removeAttribute('src');
      }
    }
  },

  removeBroadcastFile() {
    this.state.currentAttachedFile = null;
    const fileInput = document.getElementById('broadcast-media-file-input');
    if (fileInput) fileInput.value = '';

    const previewBox = document.getElementById('media-attachment-preview-box');
    if (previewBox) previewBox.classList.add('hidden');

    const bubbleImgContainer = document.getElementById('bubble-image-preview-container');
    const bubbleImg = document.getElementById('bubble-image-preview');
    if (bubbleImgContainer) bubbleImgContainer.classList.add('hidden');
    if (bubbleImg) bubbleImg.removeAttribute('src');

    this.setBroadcastMessageType('text');
    this.updateBroadcastLivePreview();
  },

  loadTextFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    this.readTextFileIntoComposer(file);
    event.target.value = '';
  },

  readTextFileIntoComposer(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target.result || '';
      const textarea = document.getElementById('broadcast-message-text');
      const titleInput = document.getElementById('broadcast-subject-title');

      if (textarea) {
        textarea.value = text;
        textarea.focus();
      }
      if (titleInput && !titleInput.value.trim()) {
        titleInput.value = file.name.replace(/\.[^/.]+$/, '');
      }

      this.updateBroadcastLivePreview();
      this.showToast(`Loaded ${text.length} characters from ${file.name}.`, 'success');
    };
    reader.onerror = () => {
      this.showToast(`Could not read ${file.name}.`, 'error');
    };
    reader.readAsText(file);
  },

  importContactsFileDirect(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const content = e.target.result || '';
      event.target.value = '';
      try {
        this.showToast(`Reading ${file.name} and matching contacts...`, 'info');
        const res = await API.quickPasteContacts(content, 'Imported');
        this.showToast(res.message, 'success');

        await this.refreshContactsData();
        if (res.contactIds && Array.isArray(res.contactIds)) {
          res.contactIds.forEach(id => this.state.selectedContactIds.add(id));
        }
        this.renderBroadcastContacts();
      } catch (err) {
        this.showToast(err.message, 'error');
      }
    };
    reader.readAsText(file);
  },

  async openSaveTemplateModal() {
    const contentText = document.getElementById('broadcast-message-text')?.value.trim() || '';
    const messageType = this.state.broadcastMessageType || 'text';

    if (messageType === 'text' && !contentText) {
      this.showToast('Please enter message text or attach a file before saving as a template.', 'warning');
      return;
    }

    await this.ensureUsersLoaded();

    const currentTitle = document.getElementById('broadcast-subject-title')?.value.trim() || 'Official Message Template';
    const nameInput = document.getElementById('save-template-name-input');
    const summaryEl = document.getElementById('save-template-summary');

    if (nameInput) nameInput.value = currentTitle;
    if (summaryEl) {
      const filePart = this.state.currentAttachedFile
        ? ` • File: ${escapeHtml(this.state.currentAttachedFile.name)}`
        : '';
      summaryEl.textContent = `Type: ${messageType.toUpperCase()}${filePart} • ${contentText.length} characters`;
    }

    const existingTpl = this.state.selectedTemplateId
      ? this.state.templates.find(t => t.id === this.state.selectedTemplateId)
      : null;
    this.renderTemplateUserMappingCheckboxes('save-template-users-box', existingTpl?.assigned_user_ids || []);

    const modal = document.getElementById('save-template-modal');
    if (modal) modal.classList.remove('hidden');
    if (nameInput) nameInput.focus();
  },

  closeSaveTemplateModal() {
    const modal = document.getElementById('save-template-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitSaveAsTemplate(event) {
    event.preventDefault();
    const title = document.getElementById('save-template-name-input')?.value.trim();
    if (!title) return;

    const contentText = document.getElementById('broadcast-message-text')?.value.trim() || '';
    const fileInput = document.getElementById('broadcast-media-file-input');
    const fileObj = this.state.currentAttachedFile?.fileObj || fileInput?.files?.[0] || null;
    const messageType = this.state.broadcastMessageType || 'text';
    const hasTemplateAttachment = Boolean(this.state.currentAttachedFile && this.state.selectedTemplateId);

    if (['image', 'document', 'video', 'audio'].includes(messageType) && !fileObj && !hasTemplateAttachment) {
      this.showToast(`Please attach a ${messageType} file first to save as a ${messageType} template.`, 'warning');
      return;
    }

    const assignedUserIds = this.getSelectedTemplateUserIds('save-template-users-box');
    const formData = new FormData();
    formData.append('title', title);
    formData.append('messageType', messageType);
    formData.append('contentText', contentText);
    formData.append('assignedUserIds', JSON.stringify(assignedUserIds));

    if (fileObj) {
      formData.append('mediaFile', fileObj);
    } else if (this.state.selectedTemplateId) {
      formData.append('existingTemplateId', this.state.selectedTemplateId);
    }

    try {
      this.showToast('Saving template...', 'info');
      const res = await API.createTemplate(formData);
      this.closeSaveTemplateModal();
      this.showToast(`Template "${title}" saved!`, 'success');

      const tplRes = await API.getTemplates();
      this.state.templates = tplRes.templates || [];
      this.renderTemplateSelector();
      if (res.templateId) {
        this.state.selectedTemplateId = res.templateId;
        const sel = document.getElementById('broadcast-template-select');
        if (sel) sel.value = String(res.templateId);
      }
      if (this.state.currentTab === 'templates') {
        this.renderTemplatesList();
      }
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  clearBroadcastComposer(silent = false) {
    const textarea = document.getElementById('broadcast-message-text');
    const titleInput = document.getElementById('broadcast-subject-title');
    const templateSelect = document.getElementById('broadcast-template-select');

    if (textarea) textarea.value = '';
    if (titleInput) titleInput.value = '';
    if (templateSelect) templateSelect.value = '';
    this.state.selectedTemplateId = null;

    this.removeBroadcastFile();
    this.updateBroadcastLivePreview();
    if (!silent) this.showToast('Composer cleared.', 'info');
  },

  insertFormatTag(prefix, suffix) {
    const textarea = document.getElementById('broadcast-message-text');
    if (!textarea) return;

    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const text = textarea.value;
    const selected = text.substring(start, end) || 'text';

    textarea.value = text.substring(0, start) + prefix + selected + suffix + text.substring(end);
    textarea.focus();
    textarea.selectionStart = start + prefix.length;
    textarea.selectionEnd = start + prefix.length + selected.length;
    this.updateBroadcastLivePreview();
  },

  insertTextIntoElement(elementId, insertStr) {
    const textarea = document.getElementById(elementId);
    if (!textarea) return;

    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const text = textarea.value;

    textarea.value = text.substring(0, start) + insertStr + text.substring(end);
    textarea.focus();
    textarea.selectionStart = textarea.selectionEnd = start + insertStr.length;
    if (elementId === 'broadcast-message-text') {
      this.updateBroadcastLivePreview();
    }
  },

  updateBroadcastLivePreview() {
    const bubbleText = document.getElementById('bubble-text-preview');
    const bubbleTime = document.getElementById('bubble-timestamp');
    if (!bubbleText) return;

    const rawText = document.getElementById('broadcast-message-text')?.value || '';
    const now = new Date();
    const formattedDate = now.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const formattedTime = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

    if (bubbleTime) bubbleTime.textContent = `${formattedTime} ✓✓`;

    if (!rawText.trim()) {
      if (this.state.currentAttachedFile) {
        bubbleText.innerHTML = `<span class="text-xs text-slate-600 font-mono">📎 Attachment: <strong>${escapeHtml(this.state.currentAttachedFile.name)}</strong></span>`;
      } else {
        bubbleText.innerHTML = '<span class="text-slate-400 italic">Type a message above or attach an image to preview real-time WhatsApp output...</span>';
      }
      return;
    }

    let formatted = escapeHtml(rawText)
      .replace(/\{group_name\}/gi, '<span class="bg-emerald-200 text-emerald-900 px-1 rounded font-bold">Sample Recipient</span>')
      .replace(/\{group\}/gi, '<span class="bg-emerald-200 text-emerald-900 px-1 rounded font-bold">Sample Recipient</span>')
      .replace(/\{name\}/gi, '<span class="bg-blue-100 text-blue-900 px-1 rounded font-bold">John Doe</span>')
      .replace(/\{phone\}/gi, '<span class="bg-blue-100 text-blue-900 px-1 rounded font-mono">+8801711000001</span>')
      .replace(/\{date\}/gi, `<span class="bg-purple-100 text-purple-900 px-1 rounded font-mono">${escapeHtml(formattedDate)}</span>`)
      .replace(/\{time\}/gi, `<span class="bg-purple-100 text-purple-900 px-1 rounded font-mono">${escapeHtml(formattedTime)}</span>`)
      .replace(/\*(.*?)\*/g, '<strong>$1</strong>')
      .replace(/_(.*?)_/g, '<em>$1</em>')
      .replace(/~(.*?)~/g, '<del>$1</del>')
      .replace(/```(.*?)```/g, '<code class="bg-slate-100 px-1 rounded font-mono text-xs">$1</code>');

    bubbleText.innerHTML = formatted;
  },

  // -------------------------------------------------------------
  // TARGET SEARCH & FILTERING (Groups & Individual Contacts)
  // -------------------------------------------------------------
  matchesTextFilter(fields, rawQuery) {
    if (!rawQuery) return true;
    const q = rawQuery.trim().toLowerCase();
    if (!q) return true;

    const haystacks = fields.map(f => String(f || '').toLowerCase());

    if (q.includes(',') || q.includes(';')) {
      const clauses = q.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
      return clauses.some(c => haystacks.some(h => h.includes(c)));
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    return tokens.every(tok => haystacks.some(h => h.includes(tok)));
  },

  matchesGroupSearch(group, rawQuery) {
    return this.matchesTextFilter([group.group_name, group.group_jid, group.category], rawQuery);
  },

  matchesContactSearch(contact, rawQuery) {
    return this.matchesTextFilter(
      [contact.contact_name, contact.phone_number, `+${contact.phone_number}`, contact.category],
      rawQuery
    );
  },

  setBroadcastTargetMode(mode) {
    const valid = ['groups', 'contacts', 'both'].includes(mode) ? mode : 'groups';
    this.state.targetMode = valid;

    const groupsSec = document.getElementById('step2-groups-section');
    const contactsSec = document.getElementById('step2-contacts-section');
    if (groupsSec) groupsSec.classList.toggle('hidden', valid === 'contacts');
    if (contactsSec) contactsSec.classList.toggle('hidden', valid === 'groups');

    const activeStyles = {
      groups: 'px-3 py-1.5 rounded-lg bg-emerald-600 text-white transition cursor-pointer',
      contacts: 'px-3 py-1.5 rounded-lg bg-blue-600 text-white transition cursor-pointer',
      both: 'px-3 py-1.5 rounded-lg bg-purple-600 text-white transition cursor-pointer'
    };
    const idleStyle = 'px-3 py-1.5 rounded-lg text-slate-600 hover:text-slate-900 transition cursor-pointer';

    ['groups', 'contacts', 'both'].forEach(m => {
      const btn = document.getElementById(`btn-target-mode-${m}`);
      if (btn) btn.className = m === valid ? activeStyles[m] : idleStyle;
    });

    this.updateTotalTargetsBadge();
    this.updateLaunchButtonText();
  },

  getActiveTargets() {
    const mode = this.state.targetMode || 'groups';
    const groupIds = (mode === 'groups' || mode === 'both') ? Array.from(this.state.selectedGroupIds) : [];
    const contactIds = (mode === 'contacts' || mode === 'both') ? Array.from(this.state.selectedContactIds) : [];
    return {
      mode,
      groupIds,
      contactIds,
      total: groupIds.length + contactIds.length
    };
  },

  updateTotalTargetsBadge() {
    const badge = document.getElementById('selected-total-targets-badge');
    if (!badge) return;
    const { total } = this.getActiveTargets();
    badge.textContent = `${total} Total Selected`;
  },

  getFilteredBroadcastGroups() {
    const search = document.getElementById('broadcast-group-search')?.value || '';
    const cat = document.getElementById('broadcast-group-category-filter')?.value || 'All';

    return this.state.groups.filter(g => {
      if (this.state.showSelectedOnly && !this.state.selectedGroupIds.has(g.id)) return false;
      if (cat && cat !== 'All' && g.category !== cat) return false;
      return this.matchesGroupSearch(g, search);
    });
  },

  renderBroadcastGroups() {
    const listEl = document.getElementById('broadcast-groups-list');
    const summaryEl = document.getElementById('groups-filter-summary');
    const clearSearchBtn = document.getElementById('btn-clear-group-search');
    const searchVal = document.getElementById('broadcast-group-search')?.value || '';

    if (clearSearchBtn) {
      clearSearchBtn.classList.toggle('hidden', searchVal.trim().length === 0);
    }

    const filtered = this.getFilteredBroadcastGroups();
    this.updateGroupSelectionBadges(filtered.length);

    if (summaryEl) {
      summaryEl.textContent = `Showing ${filtered.length} of ${this.state.groups.length} groups • ${this.state.selectedGroupIds.size} selected`;
    }

    if (!listEl) return;

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="py-10 text-center text-slate-400 text-xs space-y-2">
          <div class="text-2xl">🔍</div>
          <div>No groups match "${escapeHtml(searchVal || 'your filter')}".</div>
          <div>Try a different search keyword, click "Paste Group Text", or click "Sync Live".</div>
        </div>
      `;
      return;
    }

    const limit = this.state.groupRenderLimit || 200;
    const visibleSlice = filtered.slice(0, limit);
    const hasMore = filtered.length > visibleSlice.length;

    listEl.innerHTML = visibleSlice.map(g => {
      const isChecked = this.state.selectedGroupIds.has(g.id);
      return `
        <label data-group-row="${g.id}" class="flex items-center gap-3 p-3 rounded-xl border transition cursor-pointer ${
          isChecked ? 'bg-emerald-50/60 border-emerald-300' : 'bg-white border-slate-200 hover:bg-slate-50'
        }">
          <input type="checkbox" data-group-id="${g.id}" ${isChecked ? 'checked' : ''}
                 class="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer shrink-0">
          <div class="flex-1 min-w-0">
            <div class="font-semibold text-slate-800 text-sm truncate">${escapeHtml(g.group_name)}</div>
            <div class="text-[11px] text-slate-400 truncate font-mono">${escapeHtml(g.group_jid || 'Auto-resolve JID')}</div>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 shrink-0">
            ${escapeHtml(g.category || 'General')}
          </span>
        </label>
      `;
    }).join('') + (hasMore ? `
      <div class="pt-2 pb-1 text-center">
        <button type="button" data-action="show-all-filtered-groups"
                class="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer">
          Show all ${filtered.length} matching groups (showing first ${visibleSlice.length})
        </button>
      </div>
    ` : '');
  },

  updateGroupSelectionBadges(filteredCount = null) {
    const countBadge = document.getElementById('selected-groups-count-badge');
    const summaryEl = document.getElementById('groups-filter-summary');
    const matchBtn = document.getElementById('btn-select-matching-groups');
    const selOnlyBtn = document.getElementById('btn-toggle-selected-only');
    const totalFiltered = filteredCount !== null ? filteredCount : this.getFilteredBroadcastGroups().length;

    if (countBadge) {
      countBadge.textContent = `${this.state.selectedGroupIds.size} / ${this.state.groups.length} Selected`;
    }
    if (summaryEl) {
      summaryEl.textContent = `Showing ${totalFiltered} of ${this.state.groups.length} groups • ${this.state.selectedGroupIds.size} selected`;
    }
    if (matchBtn) {
      matchBtn.textContent = `✓ Select Matching (${totalFiltered})`;
    }
    if (selOnlyBtn) {
      selOnlyBtn.textContent = `☑️ Selected Only (${this.state.selectedGroupIds.size})`;
      selOnlyBtn.className = this.state.showSelectedOnly
        ? 'px-2.5 py-1 bg-purple-600 text-white rounded-lg text-xs font-bold transition cursor-pointer'
        : 'px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition cursor-pointer';
    }

    this.updateTotalTargetsBadge();
    this.updateLaunchButtonText();
  },

  getFilteredBroadcastContacts() {
    const search = document.getElementById('broadcast-contact-search')?.value || '';
    const cat = document.getElementById('broadcast-contact-category-filter')?.value || 'All';

    return this.state.contacts.filter(c => {
      if (this.state.showSelectedContactsOnly && !this.state.selectedContactIds.has(c.id)) return false;
      if (cat && cat !== 'All' && c.category !== cat) return false;
      return this.matchesContactSearch(c, search);
    });
  },

  renderBroadcastContacts() {
    const listEl = document.getElementById('broadcast-contacts-list');
    const summaryEl = document.getElementById('contacts-filter-summary');
    const clearSearchBtn = document.getElementById('btn-clear-contact-search');
    const searchVal = document.getElementById('broadcast-contact-search')?.value || '';

    if (clearSearchBtn) {
      clearSearchBtn.classList.toggle('hidden', searchVal.trim().length === 0);
    }

    const filtered = this.getFilteredBroadcastContacts();
    this.updateContactSelectionBadges(filtered.length);

    if (summaryEl) {
      summaryEl.textContent = `Showing ${filtered.length} of ${this.state.contacts.length} users • ${this.state.selectedContactIds.size} selected`;
    }

    if (!listEl) return;

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="py-10 text-center text-slate-400 text-xs space-y-2">
          <div class="text-2xl">👤</div>
          <div>${this.state.contacts.length === 0 ? 'No individual contacts saved yet.' : `No users match "${escapeHtml(searchVal || 'your filter')}".`}</div>
          <div>Click "Paste Numbers / Names", "Load .txt / .csv Numbers", or "Add User" above.</div>
        </div>
      `;
      return;
    }

    const limit = this.state.contactRenderLimit || 200;
    const visibleSlice = filtered.slice(0, limit);
    const hasMore = filtered.length > visibleSlice.length;

    listEl.innerHTML = visibleSlice.map(c => {
      const isChecked = this.state.selectedContactIds.has(c.id);
      return `
        <label data-contact-row="${c.id}" class="flex items-center gap-3 p-3 rounded-xl border transition cursor-pointer ${
          isChecked ? 'bg-blue-50/70 border-blue-300' : 'bg-white border-slate-200 hover:bg-slate-50'
        }">
          <input type="checkbox" data-contact-id="${c.id}" ${isChecked ? 'checked' : ''}
                 class="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer shrink-0">
          <div class="flex-1 min-w-0">
            <div class="font-semibold text-slate-800 text-sm truncate">${escapeHtml(c.contact_name)}</div>
            <div class="text-[11px] text-slate-500 truncate font-mono">+${escapeHtml(c.phone_number)}</div>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 shrink-0">
            ${escapeHtml(c.category || 'General')}
          </span>
        </label>
      `;
    }).join('') + (hasMore ? `
      <div class="pt-2 pb-1 text-center">
        <button type="button" data-action="show-all-filtered-contacts"
                class="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer">
          Show all ${filtered.length} matching users (showing first ${visibleSlice.length})
        </button>
      </div>
    ` : '');
  },

  updateContactSelectionBadges(filteredCount = null) {
    const countBadge = document.getElementById('selected-contacts-count-badge');
    const summaryEl = document.getElementById('contacts-filter-summary');
    const matchBtn = document.getElementById('btn-select-matching-contacts');
    const selOnlyBtn = document.getElementById('btn-toggle-selected-contacts-only');
    const totalFiltered = filteredCount !== null ? filteredCount : this.getFilteredBroadcastContacts().length;

    if (countBadge) {
      countBadge.textContent = `${this.state.selectedContactIds.size} / ${this.state.contacts.length} Selected`;
    }
    if (summaryEl) {
      summaryEl.textContent = `Showing ${totalFiltered} of ${this.state.contacts.length} users • ${this.state.selectedContactIds.size} selected`;
    }
    if (matchBtn) {
      matchBtn.textContent = `✓ Select Matching (${totalFiltered})`;
    }
    if (selOnlyBtn) {
      selOnlyBtn.textContent = `☑️ Selected Only (${this.state.selectedContactIds.size})`;
      selOnlyBtn.className = this.state.showSelectedContactsOnly
        ? 'px-2.5 py-1 bg-purple-600 text-white rounded-lg text-xs font-bold transition cursor-pointer'
        : 'px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition cursor-pointer';
    }

    this.updateTotalTargetsBadge();
    this.updateLaunchButtonText();
  },

  toggleContactSelection(id, checkboxEl = null) {
    let checked;
    if (checkboxEl) {
      checked = checkboxEl.checked;
      if (checked) this.state.selectedContactIds.add(id);
      else this.state.selectedContactIds.delete(id);

      const row = checkboxEl.closest('[data-contact-row]');
      if (row) {
        row.classList.toggle('bg-blue-50/70', checked);
        row.classList.toggle('border-blue-300', checked);
        row.classList.toggle('bg-white', !checked);
        row.classList.toggle('border-slate-200', !checked);
      }
      if (this.state.showSelectedContactsOnly && !checked) {
        this.renderBroadcastContacts();
        return;
      }
      this.updateContactSelectionBadges();
    } else {
      if (this.state.selectedContactIds.has(id)) this.state.selectedContactIds.delete(id);
      else this.state.selectedContactIds.add(id);
      this.renderBroadcastContacts();
    }
  },

  clearContactSearch() {
    const searchInput = document.getElementById('broadcast-contact-search');
    if (searchInput) searchInput.value = '';
    this.state.contactRenderLimit = 200;
    this.filterBroadcastContacts();
    if (searchInput) searchInput.focus();
  },

  selectMatchingContacts() {
    const filtered = this.getFilteredBroadcastContacts();
    filtered.forEach(c => this.state.selectedContactIds.add(c.id));
    this.renderBroadcastContacts();
    this.showToast(`Selected ${filtered.length} matching individual users.`, 'info');
  },

  deselectMatchingContacts() {
    const filtered = this.getFilteredBroadcastContacts();
    filtered.forEach(c => this.state.selectedContactIds.delete(c.id));
    this.renderBroadcastContacts();
    this.showToast(`Deselected ${filtered.length} individual users.`, 'info');
  },

  toggleSelectedContactsOnlyFilter() {
    this.state.showSelectedContactsOnly = !this.state.showSelectedContactsOnly;
    this.state.contactRenderLimit = 200;
    this.renderBroadcastContacts();
  },

  selectAllContacts() {
    this.state.contacts.forEach(c => this.state.selectedContactIds.add(c.id));
    this.renderBroadcastContacts();
    this.showToast(`Selected all ${this.state.contacts.length} individual users.`, 'info');
  },

  deselectAllContacts() {
    this.state.selectedContactIds.clear();
    this.state.showSelectedContactsOnly = false;
    this.renderBroadcastContacts();
  },

  filterBroadcastContacts() {
    this.renderBroadcastContacts();
  },

  toggleGroupSelection(id, checkboxEl = null) {
    let checked;
    if (checkboxEl) {
      checked = checkboxEl.checked;
      if (checked) this.state.selectedGroupIds.add(id);
      else this.state.selectedGroupIds.delete(id);

      const row = checkboxEl.closest('[data-group-row]');
      if (row) {
        row.classList.toggle('bg-emerald-50/60', checked);
        row.classList.toggle('border-emerald-300', checked);
        row.classList.toggle('bg-white', !checked);
        row.classList.toggle('border-slate-200', !checked);
      }
      if (this.state.showSelectedOnly && !checked) {
        this.renderBroadcastGroups();
        return;
      }
      this.updateGroupSelectionBadges();
    } else {
      if (this.state.selectedGroupIds.has(id)) this.state.selectedGroupIds.delete(id);
      else this.state.selectedGroupIds.add(id);
      this.renderBroadcastGroups();
    }
  },

  clearGroupSearch() {
    const searchInput = document.getElementById('broadcast-group-search');
    if (searchInput) searchInput.value = '';
    this.state.groupRenderLimit = 200;
    this.filterBroadcastGroups();
    if (searchInput) searchInput.focus();
  },

  selectMatchingGroups() {
    const filtered = this.getFilteredBroadcastGroups();
    filtered.forEach(g => this.state.selectedGroupIds.add(g.id));
    this.renderBroadcastGroups();
    this.showToast(`Selected ${filtered.length} matching groups.`, 'info');
  },

  deselectMatchingGroups() {
    const filtered = this.getFilteredBroadcastGroups();
    filtered.forEach(g => this.state.selectedGroupIds.delete(g.id));
    this.renderBroadcastGroups();
    this.showToast(`Deselected ${filtered.length} groups.`, 'info');
  },

  toggleSelectedOnlyFilter() {
    this.state.showSelectedOnly = !this.state.showSelectedOnly;
    this.state.groupRenderLimit = 200;
    this.renderBroadcastGroups();
  },

  selectAllGroups() {
    this.state.groups.forEach(g => this.state.selectedGroupIds.add(g.id));
    this.renderBroadcastGroups();
    this.showToast(`Selected all ${this.state.groups.length} groups.`, 'info');
  },

  deselectAllGroups() {
    this.state.selectedGroupIds.clear();
    this.state.showSelectedOnly = false;
    this.renderBroadcastGroups();
  },

  filterBroadcastGroups() {
    this.renderBroadcastGroups();
  },

  updateLaunchButtonText() {
    const btnText = document.getElementById('launch-broadcast-btn-text');
    if (!btnText) return;
    const { mode, groupIds, contactIds } = this.getActiveTargets();
    if (mode === 'contacts') {
      btnText.textContent = `Launch WhatsApp Broadcast (${contactIds.length} Individual Users)`;
    } else if (mode === 'both') {
      btnText.textContent = `Launch WhatsApp Broadcast (${groupIds.length} Groups + ${contactIds.length} Users)`;
    } else {
      btnText.textContent = `Launch WhatsApp Broadcast (${groupIds.length} Groups Selected)`;
    }
  },

  async launchBroadcast() {
    const isAdmin = this.state.user?.role === 'admin';
    const { mode, groupIds: selectedGroupIds, contactIds: selectedContactIds, total: totalTargets } = this.getActiveTargets();

    if (totalTargets === 0) {
      const targetMsg = mode === 'contacts'
        ? 'Please select or paste at least one individual user phone number in Step 2.'
        : (mode === 'both'
          ? 'Please select at least one WhatsApp group or individual user in Step 2.'
          : 'Please select at least one WhatsApp group in Step 2.');
      this.showToast(targetMsg, 'warning');
      return;
    }

    if (!isAdmin && !this.state.selectedTemplateId) {
      this.showToast('Please select an administrator-approved template in Step 1 first.', 'warning');
      return;
    }

    const title = document.getElementById('broadcast-subject-title')?.value.trim() || `Broadcast - ${new Date().toLocaleDateString()}`;
    const contentText = document.getElementById('broadcast-message-text')?.value.trim() || '';
    const messageType = this.state.broadcastMessageType || 'text';
    const fileInput = document.getElementById('broadcast-media-file-input');
    const attachedFileObj = this.state.currentAttachedFile?.fileObj || fileInput?.files?.[0] || null;
    const hasTemplateAttachment = Boolean(this.state.currentAttachedFile && this.state.selectedTemplateId);

    if (isAdmin && messageType === 'text' && !contentText) {
      this.showToast('Please type your message text or load a .txt file before launching.', 'warning');
      return;
    }

    if (isAdmin && ['image', 'document', 'video', 'audio'].includes(messageType) && !attachedFileObj && !hasTemplateAttachment) {
      this.showToast(`Please select a ${messageType} file to attach, or switch to "Text Only".`, 'warning');
      return;
    }

    if (this.state.waStatus.status !== 'connected' && !this.state.waStatus.simulationMode) {
      this.showToast('WhatsApp is not connected! Please scan the QR code or enable Simulation Mode.', 'warning');
      if (isAdmin) this.openWaModal();
      return;
    }

    const delayInput = document.getElementById('broadcast-delay-input');
    const rawDelay = delayInput ? parseFloat(delayInput.value) : 0;
    const delaySec = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 0;
    const delayMs = Math.round(delaySec * 1000);

    const concSelect = document.getElementById('broadcast-concurrency-select');
    const concurrency = Math.min(Math.max(parseInt(concSelect?.value, 10) || 10, 1), 50);

    const attachmentLabel = this.state.currentAttachedFile ? `\nAttachment: ${this.state.currentAttachedFile.name}` : '';
    const delayLabel = delaySec === 0 ? '0s (No Wait)' : `${delaySec}s`;
    const targetBreakdown = [
      selectedGroupIds.length > 0 ? `${selectedGroupIds.length} Groups` : null,
      selectedContactIds.length > 0 ? `${selectedContactIds.length} Individual Users` : null
    ].filter(Boolean).join(' + ');
    const summaryText = `Title: ${title}\nType: ${messageType.toUpperCase()}${attachmentLabel}\nTargets: ${targetBreakdown} (${totalTargets} total)\nSimultaneous: ${concurrency} at once | Delay: ${delayLabel}\n\nReady to dispatch?`;

    this.openConfirmModal(
      'Launch WhatsApp Broadcast',
      summaryText,
      async () => {
        try {
          this.showToast('Queueing broadcast job...', 'info');
          let res;
          if (isAdmin) {
            const formData = new FormData();
            formData.append('title', title);
            formData.append('messageType', messageType);
            formData.append('contentText', contentText);
            formData.append('groupIds', JSON.stringify(selectedGroupIds));
            formData.append('contactIds', JSON.stringify(selectedContactIds));
            formData.append('delayMs', delayMs);
            formData.append('concurrency', concurrency);

            if (attachedFileObj) {
              formData.append('mediaFile', attachedFileObj);
            } else if (this.state.selectedTemplateId) {
              formData.append('existingTemplateId', this.state.selectedTemplateId);
            }
            res = await API.launchDirectBroadcast(formData);
          } else {
            res = await API.startBroadcast(this.state.selectedTemplateId, selectedGroupIds, delayMs, concurrency, selectedContactIds);
          }

          this.state.activeJobId = res.job.id;
          this.showToast(res.message, 'success');

          this.showActiveBroadcastCard({
            id: res.job.id,
            total_groups: res.job.total,
            success_count: 0,
            fail_count: 0,
            status: 'running',
            template_title: res.job.templateTitle
          });
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      `Send to ${totalTargets} Recipients`
    );
  },

  showActiveBroadcastCard(job) {
    const monitor = document.getElementById('broadcast-live-monitor');
    if (!monitor) return;

    const total = job.total_groups || 0;
    const doneCount = (job.success_count || 0) + (job.fail_count || 0);
    const pct = total > 0 ? Math.min(Math.round((doneCount / total) * 100), 100) : 0;

    monitor.classList.remove('hidden');
    document.getElementById('live-job-id').textContent = `#${job.id}`;
    document.getElementById('live-job-template').textContent = job.template_title || 'Announcement';
    document.getElementById('live-progress-bar').style.width = `${pct}%`;
    document.getElementById('live-progress-text').textContent = `${doneCount} / ${total} (${pct}%)`;
    document.getElementById('live-success-count').textContent = String(job.success_count || 0);
    document.getElementById('live-fail-count').textContent = String(job.fail_count || 0);
    document.getElementById('live-current-group').textContent = doneCount > 0 ? 'Resuming live broadcast...' : 'Preparing queue...';
    document.getElementById('live-logs-feed').innerHTML = `<div class="text-xs text-slate-400 py-1 font-mono">Queue started. Dispatching across selected groups...</div>`;

    const statusLabel = document.getElementById('live-job-status-label');
    if (statusLabel) statusLabel.textContent = 'Broadcast In Progress';
    const dot = document.getElementById('live-job-pulse-dot');
    if (dot) dot.className = 'w-3 h-3 rounded-full bg-emerald-400 pulse-green';
    const stopBtn = document.getElementById('live-stop-broadcast-btn');
    if (stopBtn) stopBtn.classList.remove('hidden');

    monitor.scrollIntoView({ behavior: 'smooth' });
  },

  updateLiveBroadcastProgress(data) {
    if (data?.senderUserId && this.state.user?.id && Number(data.senderUserId) !== Number(this.state.user.id)) {
      return;
    }
    const monitor = document.getElementById('broadcast-live-monitor');
    if (!monitor) return;
    monitor.classList.remove('hidden');

    if (data.jobId) {
      this.state.activeJobId = data.jobId;
      const idBadge = document.getElementById('live-job-id');
      if (idBadge) idBadge.textContent = `#${data.jobId}`;
    }

    const statusLabel = document.getElementById('live-job-status-label');
    if (statusLabel) statusLabel.textContent = 'Broadcast In Progress';
    const dot = document.getElementById('live-job-pulse-dot');
    if (dot) dot.className = 'w-3 h-3 rounded-full bg-emerald-400 pulse-green';
    const stopBtn = document.getElementById('live-stop-broadcast-btn');
    if (stopBtn) stopBtn.classList.remove('hidden');

    document.getElementById('live-progress-bar').style.width = `${data.percentage}%`;
    document.getElementById('live-progress-text').textContent = `${data.current} / ${data.total} (${data.percentage}%)`;
    document.getElementById('live-success-count').textContent = data.successCount;
    document.getElementById('live-fail-count').textContent = data.failCount;
    document.getElementById('live-current-group').textContent = data.currentGroupName || 'Processing';

    const feed = document.getElementById('live-logs-feed');
    if (feed) {
      const isFailed = data.lastStatus === 'failed';
      const statusBadge = isFailed
        ? `<span class="text-rose-400 font-bold ml-2">Failed ✕</span>`
        : `<span class="text-emerald-400 font-bold ml-2">Processed ✓</span>`;
      const errorLine = isFailed && data.lastError
        ? `<div class="text-[11px] text-rose-300/90 mt-0.5 break-words">${escapeHtml(data.lastError)}</div>`
        : '';

      const typePrefix = data.recipientType === 'individual' ? 'User' : 'Group';
      const logEntry = document.createElement('div');
      logEntry.className = 'text-xs py-1 font-mono border-b border-slate-800 last:border-0';
      logEntry.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="truncate flex-1 text-slate-300">[${data.current}/${data.total}] ${typePrefix}: <strong>${escapeHtml(data.currentGroupName)}</strong></span>
          ${statusBadge}
        </div>
        ${errorLine}
      `;
      feed.prepend(logEntry);
    }
  },

  onBroadcastCompleted(data) {
    if (data?.senderUserId && this.state.user?.id && Number(data.senderUserId) !== Number(this.state.user.id)) {
      return;
    }
    this.state.activeJobId = null;
    this.showToast(`Broadcast completed! Success: ${data.successCount}, Failed: ${data.failCount}`, 'success');
    const statusLabel = document.getElementById('live-job-status-label');
    if (statusLabel) {
      statusLabel.textContent = (data.failCount > 0 && data.successCount === 0)
        ? 'Broadcast Finished (Failed)'
        : 'Broadcast Completed';
    }
    const dot = document.getElementById('live-job-pulse-dot');
    if (dot) {
      dot.className = data.failCount > 0
        ? 'w-3 h-3 rounded-full bg-amber-400'
        : 'w-3 h-3 rounded-full bg-emerald-400';
    }
    const stopBtn = document.getElementById('live-stop-broadcast-btn');
    if (stopBtn) stopBtn.classList.add('hidden');
    document.getElementById('live-current-group').textContent = 'All messages delivered.';
    document.getElementById('live-progress-bar').style.width = '100%';
  },

  onBroadcastCancelled(data) {
    if (data?.senderUserId && this.state.user?.id && Number(data.senderUserId) !== Number(this.state.user.id)) {
      return;
    }
    this.state.activeJobId = null;
    this.showToast('Broadcast cancelled: ' + (data.message || ''), 'warning');
    const statusLabel = document.getElementById('live-job-status-label');
    if (statusLabel) statusLabel.textContent = 'Broadcast Cancelled';
    const dot = document.getElementById('live-job-pulse-dot');
    if (dot) dot.className = 'w-3 h-3 rounded-full bg-amber-400';
    const stopBtn = document.getElementById('live-stop-broadcast-btn');
    if (stopBtn) stopBtn.classList.add('hidden');
    document.getElementById('live-current-group').textContent = 'Cancelled.';
  },

  cancelActiveBroadcast() {
    if (!this.state.activeJobId) return;
    this.openConfirmModal(
      'Stop Active Broadcast',
      `Are you sure you want to stop broadcast Job #${this.state.activeJobId}?`,
      async () => {
        try {
          await API.cancelBroadcast(this.state.activeJobId);
          this.showToast('Broadcast cancellation requested.', 'info');
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      'Stop Broadcast'
    );
  },

  importGroupsFileDirect(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const content = e.target.result || '';
      event.target.value = '';
      try {
        this.showToast(`Reading ${file.name} and matching groups...`, 'info');
        const res = await API.quickPasteGroups(content, 'Imported');
        this.showToast(res.message, 'success');

        await this.refreshGroupsData();
        if (res.groupIds && Array.isArray(res.groupIds)) {
          res.groupIds.forEach(id => this.state.selectedGroupIds.add(id));
        }
        this.renderBroadcastGroups();
      } catch (err) {
        this.showToast(err.message, 'error');
      }
    };
    reader.readAsText(file);
  },

  importContactsFileDirect(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const content = e.target.result || '';
      event.target.value = '';
      try {
        this.showToast(`Reading ${file.name} and matching contacts...`, 'info');
        const res = await API.quickPasteContacts(content, 'Imported');
        this.showToast(res.message, 'success');

        await this.refreshContactsData();
        if (res.contactIds && Array.isArray(res.contactIds)) {
          res.contactIds.forEach(id => this.state.selectedContactIds.add(id));
        }
        this.renderBroadcastContacts();
      } catch (err) {
        this.showToast(err.message, 'error');
      }
    };
    reader.readAsText(file);
  },

  // -------------------------------------------------------------
  // TEMPLATES VIEW
  // -------------------------------------------------------------
  async loadTemplatesView() {
    try {
      const tasks = [API.getTemplates()];
      if (this.state.user?.role === 'admin') {
        tasks.push(this.ensureUsersLoaded());
      }
      const [res] = await Promise.all(tasks);
      this.state.templates = res.templates || [];
      this.renderTemplatesList();
      this.renderTemplateSelector();
      this.applyRolePermissions();
    } catch (err) {
      this.showToast('Failed to load templates: ' + err.message, 'error');
    }
  },

  renderTemplatesList() {
    const container = document.getElementById('templates-cards-grid');
    if (!container) return;

    const isAdmin = this.state.user?.role === 'admin';
    if (this.state.templates.length === 0) {
      container.innerHTML = `
        <div class="col-span-full py-16 text-center bg-white rounded-2xl border border-slate-200">
          <p class="text-slate-500 font-medium text-base">${isAdmin ? 'No templates created yet.' : 'No templates mapped to your account yet.'}</p>
          <p class="text-xs text-slate-400 mt-1">${isAdmin ? 'Create a text, .txt, image, or document template and map it to users.' : 'Ask your Administrator to upload and assign a template to your account.'}</p>
          ${isAdmin ? '<button type="button" data-action="open-create-template-modal" class="mt-3 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-semibold transition cursor-pointer">Create First Template</button>' : ''}
        </div>
      `;
      return;
    }

    container.innerHTML = this.state.templates.map(t => {
      const typeBadges = {
        text: 'bg-blue-50 text-blue-700 border-blue-200',
        image: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        document: 'bg-purple-50 text-purple-700 border-purple-200',
        video: 'bg-amber-50 text-amber-700 border-amber-200',
        audio: 'bg-rose-50 text-rose-700 border-rose-200'
      };

      let mappedUsersHtml = '';
      if (isAdmin) {
        const assigned = Array.isArray(t.assigned_users) ? t.assigned_users : [];
        const pills = assigned.length > 0
          ? assigned.map(u => `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">${escapeHtml(u.display_name || u.username)} <span class="text-emerald-500 font-mono">@${escapeHtml(u.username)}</span></span>`).join('')
          : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">Unmapped (Admin Only)</span>`;
        mappedUsersHtml = `
          <div class="mb-3 pt-2 border-t border-slate-100">
            <div class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Mapped Users</div>
            <div class="flex flex-wrap gap-1">${pills}</div>
          </div>
        `;
      }

      return `
        <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm hover:shadow transition flex flex-col justify-between">
          <div>
            <div class="flex items-center justify-between gap-2 mb-3">
              <span class="text-xs font-semibold px-2.5 py-1 rounded-full border ${typeBadges[t.message_type] || 'bg-slate-100 text-slate-700'}">
                ${escapeHtml((t.message_type || 'text').toUpperCase())}
              </span>
              <span class="text-xs text-slate-400">${new Date(t.created_at).toLocaleDateString()}</span>
            </div>
            <h3 class="font-bold text-slate-900 text-base mb-2">${escapeHtml(t.title)}</h3>
            ${
              t.message_type === 'image' && t.file_url
                ? `<div class="mb-3 rounded-xl overflow-hidden max-h-36 bg-slate-100 border border-slate-200"><img src="${escapeHtml(t.file_url)}" alt="${escapeHtml(t.file_name || 'Template image')}" class="w-full h-36 object-cover"></div>`
                : ''
            }
            <p class="text-xs text-slate-600 whitespace-pre-wrap line-clamp-4 bg-slate-50 p-3 rounded-xl border border-slate-100 mb-3">${t.content_text ? escapeHtml(t.content_text) : '<span class="text-slate-400 italic">No text caption</span>'}</p>
            ${
              t.file_name
                ? `
              <div class="text-xs bg-slate-100 p-2 rounded-lg font-mono text-slate-700 flex items-center gap-2 mb-3 truncate">
                <span>📎</span>
                <span class="truncate flex-1">${escapeHtml(t.file_name)}</span>
                <span class="text-slate-400">(${(t.file_size / 1024).toFixed(1)} KB)</span>
              </div>
            `
                : ''
            }
            ${mappedUsersHtml}
          </div>
          <div class="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>By: <strong>${escapeHtml(t.creator_name || 'Admin')}</strong></span>
            <div class="flex items-center gap-1.5">
              <button type="button" data-action="use-template" data-id="${t.id}" class="text-emerald-700 hover:text-emerald-900 font-bold px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 transition cursor-pointer">
                🚀 Load
              </button>
              ${isAdmin ? `
              <button type="button" data-action="edit-template" data-id="${t.id}" class="text-purple-600 hover:text-purple-800 font-semibold px-2 py-1 rounded hover:bg-purple-50 transition cursor-pointer">
                Edit
              </button>
              <button type="button" data-action="delete-template" data-id="${t.id}" class="text-rose-600 hover:text-rose-800 font-semibold px-2 py-1 rounded hover:bg-rose-50 transition cursor-pointer">
                Delete
              </button>
              ` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  },

  useTemplateInDispatcher(id) {
    this.switchTab('broadcast');
    setTimeout(() => {
      const select = document.getElementById('broadcast-template-select');
      if (select) select.value = String(id);
      this.onTemplateDropdownChange(id);
    }, 50);
  },

  async openCreateTemplateModal() {
    await this.ensureUsersLoaded();
    const form = document.getElementById('create-template-form');
    if (form) form.reset();
    this.renderTemplateUserMappingCheckboxes('create-template-users-box', []);
    const modal = document.getElementById('create-template-modal');
    if (modal) modal.classList.remove('hidden');
    this.onMessageTypeChange();
  },

  closeCreateTemplateModal() {
    const modal = document.getElementById('create-template-modal');
    if (modal) modal.classList.add('hidden');
  },

  onMessageTypeChange() {
    const type = document.getElementById('new-template-type')?.value;
    const fileContainer = document.getElementById('template-file-upload-container');
    const fileInput = document.getElementById('template-file-input');
    const label = document.getElementById('file-upload-label');

    if (!fileContainer || !fileInput || !label) return;

    if (type === 'image') {
      fileContainer.classList.remove('hidden');
      fileInput.accept = 'image/*,.jpg,.jpeg,.png,.webp,.gif';
      label.textContent = 'Select Image File (JPG, PNG, WebP)';
    } else if (type === 'video') {
      fileContainer.classList.remove('hidden');
      fileInput.accept = 'video/mp4,video/webm,video/quicktime';
      label.textContent = 'Select Video File (MP4, WebM, MOV)';
    } else if (type === 'audio') {
      fileContainer.classList.remove('hidden');
      fileInput.accept = 'audio/*,.mp3,.wav,.ogg,.m4a';
      label.textContent = 'Select Audio File (MP3, WAV, OGG)';
    } else if (type === 'document') {
      fileContainer.classList.remove('hidden');
      fileInput.accept = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv';
      label.textContent = 'Select Document File (PDF, Word, Excel, Text)';
    } else {
      fileContainer.classList.add('hidden');
      fileInput.value = '';
    }
  },

  async submitCreateTemplate(event) {
    event.preventDefault();
    const form = document.getElementById('create-template-form');
    const formData = new FormData(form);
    const assignedUserIds = this.getSelectedTemplateUserIds('create-template-users-box');
    formData.set('assignedUserIds', JSON.stringify(assignedUserIds));

    try {
      const res = await API.createTemplate(formData);
      this.showToast(res.message, 'success');
      this.closeCreateTemplateModal();
      form.reset();
      this.loadTemplatesView();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  async openEditTemplateModal(id) {
    const template = this.state.templates.find(t => t.id === id);
    if (!template) return;

    await this.ensureUsersLoaded();

    document.getElementById('edit-template-id').value = template.id;
    document.getElementById('edit-template-title').value = template.title;
    document.getElementById('edit-template-type').value = template.message_type;
    document.getElementById('edit-template-content').value = template.content_text || '';
    const editTxtInput = document.getElementById('edit-template-txt-input');
    if (editTxtInput) editTxtInput.value = '';

    const currentFileDiv = document.getElementById('edit-template-current-file');
    if (currentFileDiv) {
      currentFileDiv.textContent = template.file_name ? `Current file: ${template.file_name}` : 'No file attached';
    }

    this.renderTemplateUserMappingCheckboxes('edit-template-users-box', template.assigned_user_ids || []);
    this.onEditMessageTypeChange();
    const modal = document.getElementById('edit-template-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeEditTemplateModal() {
    const modal = document.getElementById('edit-template-modal');
    if (modal) modal.classList.add('hidden');
  },

  onEditMessageTypeChange() {
    const type = document.getElementById('edit-template-type')?.value;
    const container = document.getElementById('edit-template-file-container');
    const input = document.getElementById('edit-template-file-input');
    if (!container || !input) return;

    if (type === 'text') {
      container.classList.add('hidden');
      input.value = '';
    } else {
      container.classList.remove('hidden');
      if (type === 'image') input.accept = 'image/*,.jpg,.jpeg,.png,.webp,.gif';
      else if (type === 'video') input.accept = 'video/*';
      else if (type === 'audio') input.accept = 'audio/*';
      else if (type === 'document') input.accept = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv';
    }
  },

  async submitEditTemplate(event) {
    event.preventDefault();
    const id = document.getElementById('edit-template-id').value;
    const title = document.getElementById('edit-template-title').value;
    const messageType = document.getElementById('edit-template-type').value;
    const contentText = document.getElementById('edit-template-content').value;
    const fileInput = document.getElementById('edit-template-file-input');
    const txtInput = document.getElementById('edit-template-txt-input');
    const assignedUserIds = this.getSelectedTemplateUserIds('edit-template-users-box');

    const formData = new FormData();
    formData.append('title', title);
    formData.append('messageType', messageType);
    formData.append('contentText', contentText);
    formData.append('assignedUserIds', JSON.stringify(assignedUserIds));

    if (fileInput && fileInput.files && fileInput.files[0]) {
      formData.append('mediaFile', fileInput.files[0]);
    }
    if (txtInput && txtInput.files && txtInput.files[0]) {
      formData.append('textFile', txtInput.files[0]);
    }

    try {
      const res = await API.updateTemplate(id, formData);
      this.showToast(res.message, 'success');
      this.closeEditTemplateModal();
      this.loadTemplatesView();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  deleteTemplate(id) {
    const tpl = this.state.templates.find(t => t.id === id);
    this.openConfirmModal(
      'Delete Template',
      `Are you sure you want to delete "${tpl ? tpl.title : 'this template'}"?`,
      async () => {
        try {
          await API.deleteTemplate(id);
          this.showToast('Template deleted successfully.', 'success');
          this.loadTemplatesView();
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      'Delete Template'
    );
  },

  // -------------------------------------------------------------
  // GROUPS DIRECTORY VIEW
  // -------------------------------------------------------------
  async loadGroupsView() {
    try {
      const res = await API.getGroups({ all: 'true' });
      this.state.groups = res.groups || [];
      this.state.groupCategories = res.categories || [];
      this.populateCategoryFilters();
      this.filterGroupsDirectory();
    } catch (err) {
      this.showToast('Failed to load groups: ' + err.message, 'error');
    }
  },

  renderGroupsDirectory(groups) {
    const tbody = document.getElementById('groups-table-body');
    const totalCount = document.getElementById('groups-total-count');

    if (totalCount) totalCount.textContent = `${groups.length} Groups`;
    if (!tbody) return;

    if (groups.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-12 text-center text-slate-400">
            No groups match your filter. Click "Quick-Paste Groups", "Import File", or "Sync Live WhatsApp".
          </td>
        </tr>
      `;
      return;
    }

    const limit = this.state.dirRenderLimit || 200;
    const slice = groups.slice(0, limit);
    const hasMore = groups.length > slice.length;

    tbody.innerHTML = slice.map((g, index) => `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100">
        <td class="px-4 py-3 text-xs text-slate-400 font-mono">${index + 1}</td>
        <td class="px-4 py-3 font-semibold text-slate-800 text-sm">${escapeHtml(g.group_name)}</td>
        <td class="px-4 py-3 text-xs font-mono text-slate-500">${g.group_jid ? escapeHtml(g.group_jid) : '<span class="text-slate-400 italic">Auto-resolve</span>'}</td>
        <td class="px-4 py-3">
          <span class="px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700">${escapeHtml(g.category || 'General')}</span>
        </td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
          <button type="button" data-action="edit-group" data-id="${g.id}" class="text-purple-600 hover:text-purple-800 text-xs font-semibold px-2 py-1 rounded hover:bg-purple-50 transition mr-1 cursor-pointer">
            Edit
          </button>
          <button type="button" data-action="delete-group" data-id="${g.id}" class="text-rose-600 hover:text-rose-800 text-xs font-semibold px-2 py-1 rounded hover:bg-rose-50 transition cursor-pointer">
            Remove
          </button>
        </td>
      </tr>
    `).join('') + (hasMore ? `
      <tr>
        <td colspan="5" class="py-4 text-center bg-slate-50">
          <button type="button" data-action="show-all-dir-groups"
                  class="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer">
            Show all ${groups.length} groups (showing first ${slice.length})
          </button>
        </td>
      </tr>
    ` : '');
  },

  filterGroupsDirectory() {
    const search = document.getElementById('groups-dir-search')?.value || '';
    const cat = document.getElementById('groups-dir-category-filter')?.value || 'All';

    const filtered = this.state.groups.filter(g => {
      if (cat && cat !== 'All' && g.category !== cat) return false;
      return this.matchesGroupSearch(g, search);
    });

    this.renderGroupsDirectory(filtered);
  },

  openQuickPasteModal() {
    const modal = document.getElementById('quick-paste-groups-modal');
    if (modal) modal.classList.remove('hidden');
    const ta = document.getElementById('quick-paste-textarea');
    if (ta) ta.focus();
  },

  closeQuickPasteModal() {
    const modal = document.getElementById('quick-paste-groups-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitQuickPaste(event) {
    event.preventDefault();
    const textarea = document.getElementById('quick-paste-textarea');
    const category = document.getElementById('quick-paste-category')?.value || 'Pasted';
    const text = textarea ? textarea.value.trim() : '';

    if (!text) {
      this.showToast('Please paste at least one group name.', 'warning');
      return;
    }

    try {
      this.showToast('Matching & adding pasted groups...', 'info');
      const res = await API.quickPasteGroups(text, category);
      this.showToast(res.message, 'success');
      this.closeQuickPasteModal();
      if (textarea) textarea.value = '';

      await this.refreshGroupsData();
      if (res.groupIds && Array.isArray(res.groupIds)) {
        res.groupIds.forEach(id => this.state.selectedGroupIds.add(id));
      }

      this.renderBroadcastGroups();
      this.filterGroupsDirectory();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  openAddGroupModal() {
    const modal = document.getElementById('add-group-modal');
    if (modal) modal.classList.remove('hidden');
    const input = document.getElementById('add-group-name');
    if (input) input.focus();
  },

  closeAddGroupModal() {
    const modal = document.getElementById('add-group-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitAddGroup(event) {
    event.preventDefault();
    const name = document.getElementById('add-group-name')?.value.trim();
    const jid = document.getElementById('add-group-jid')?.value.trim();
    const cat = document.getElementById('add-group-category')?.value.trim() || 'General';

    if (!name) {
      this.showToast('Group name is required.', 'warning');
      return;
    }

    try {
      const res = await API.addGroup({ groupName: name, groupJid: jid, category: cat });
      this.showToast(res.message, 'success');
      this.closeAddGroupModal();
      document.getElementById('add-group-name').value = '';
      document.getElementById('add-group-jid').value = '';

      await this.refreshGroupsData();
      if (res.groupId) this.state.selectedGroupIds.add(res.groupId);

      this.renderBroadcastGroups();
      this.filterGroupsDirectory();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  openEditGroupModal(id) {
    const group = this.state.groups.find(g => g.id === id);
    if (!group) return;

    document.getElementById('edit-group-id').value = group.id;
    document.getElementById('edit-group-name').value = group.group_name;
    document.getElementById('edit-group-jid').value = group.group_jid || '';
    document.getElementById('edit-group-category').value = group.category || 'General';

    const modal = document.getElementById('edit-group-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeEditGroupModal() {
    const modal = document.getElementById('edit-group-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitEditGroup(event) {
    event.preventDefault();
    const id = document.getElementById('edit-group-id').value;
    const name = document.getElementById('edit-group-name')?.value.trim();
    const jid = document.getElementById('edit-group-jid')?.value.trim();
    const cat = document.getElementById('edit-group-category')?.value.trim() || 'General';

    if (!name) return;

    try {
      const res = await API.updateGroup(id, { groupName: name, groupJid: jid, category: cat });
      this.showToast(res.message, 'success');
      this.closeEditGroupModal();
      await this.refreshGroupsData();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  openImportGroupsModal() {
    const modal = document.getElementById('import-groups-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeImportGroupsModal() {
    const modal = document.getElementById('import-groups-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitImportGroups(event) {
    event.preventDefault();
    const form = document.getElementById('import-groups-form');
    const formData = new FormData(form);

    try {
      this.showToast('Importing groups...', 'info');
      const res = await API.importGroups(formData);
      this.showToast(res.message, 'success');
      this.closeImportGroupsModal();
      form.reset();
      await this.refreshGroupsData();
      if (res.groupIds && Array.isArray(res.groupIds)) {
        res.groupIds.forEach(id => this.state.selectedGroupIds.add(id));
      }
      this.renderBroadcastGroups();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  async syncLiveGroups() {
    try {
      this.showToast('Syncing participating groups from WhatsApp...', 'info');
      const res = await API.syncGroups();
      this.showToast(res.message, 'success');
      await this.refreshGroupsData();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  deleteGroup(id) {
    const g = this.state.groups.find(x => x.id === id);
    this.openConfirmModal(
      'Remove Group',
      `Remove "${g ? g.group_name : 'this group'}" from the directory?`,
      async () => {
        try {
          await API.deleteGroup(id);
          this.state.selectedGroupIds.delete(id);
          this.showToast('Group removed.', 'success');
          await this.refreshGroupsData();
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      'Remove Group'
    );
  },

  // -------------------------------------------------------------
  // INDIVIDUAL CONTACTS DIRECTORY VIEW
  // -------------------------------------------------------------
  async loadContactsView() {
    try {
      const res = await API.getContacts({ all: 'true' });
      this.state.contacts = res.contacts || [];
      this.state.contactCategories = res.categories || [];
      this.populateContactCategoryFilters();
      this.filterContactsDirectory();
    } catch (err) {
      this.showToast('Failed to load individual contacts: ' + err.message, 'error');
    }
  },

  renderContactsDirectory(contacts) {
    const tbody = document.getElementById('contacts-table-body');
    const totalCount = document.getElementById('contacts-total-count');

    if (totalCount) totalCount.textContent = `${contacts.length} Users`;
    if (!tbody) return;

    if (contacts.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-12 text-center text-slate-400">
            No individual users match your filter. Click "Quick-Paste Numbers", "Add User", or "Import File".
          </td>
        </tr>
      `;
      return;
    }

    const limit = this.state.contactDirRenderLimit || 200;
    const slice = contacts.slice(0, limit);
    const hasMore = contacts.length > slice.length;

    tbody.innerHTML = slice.map((c, index) => `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100">
        <td class="px-4 py-3 text-xs text-slate-400 font-mono">${index + 1}</td>
        <td class="px-4 py-3 font-semibold text-slate-800 text-sm">${escapeHtml(c.contact_name)}</td>
        <td class="px-4 py-3 text-xs font-mono text-slate-600">+${escapeHtml(c.phone_number)}</td>
        <td class="px-4 py-3">
          <span class="px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-50 text-blue-700">${escapeHtml(c.category || 'General')}</span>
        </td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
          <button type="button" data-action="edit-contact" data-id="${c.id}" class="text-purple-600 hover:text-purple-800 text-xs font-semibold px-2 py-1 rounded hover:bg-purple-50 transition mr-1 cursor-pointer">
            Edit
          </button>
          <button type="button" data-action="delete-contact" data-id="${c.id}" class="text-rose-600 hover:text-rose-800 text-xs font-semibold px-2 py-1 rounded hover:bg-rose-50 transition cursor-pointer">
            Remove
          </button>
        </td>
      </tr>
    `).join('') + (hasMore ? `
      <tr>
        <td colspan="5" class="py-4 text-center bg-slate-50">
          <button type="button" data-action="show-all-dir-contacts"
                  class="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer">
            Show all ${contacts.length} users (showing first ${slice.length})
          </button>
        </td>
      </tr>
    ` : '');
  },

  filterContactsDirectory() {
    const search = document.getElementById('contacts-dir-search')?.value || '';
    const cat = document.getElementById('contacts-dir-category-filter')?.value || 'All';

    const filtered = this.state.contacts.filter(c => {
      if (cat && cat !== 'All' && c.category !== cat) return false;
      return this.matchesContactSearch(c, search);
    });

    this.renderContactsDirectory(filtered);
  },

  openQuickPasteContactsModal() {
    const modal = document.getElementById('quick-paste-contacts-modal');
    if (modal) modal.classList.remove('hidden');
    const ta = document.getElementById('quick-paste-contacts-textarea');
    if (ta) ta.focus();
  },

  closeQuickPasteContactsModal() {
    const modal = document.getElementById('quick-paste-contacts-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitQuickPasteContacts(event) {
    event.preventDefault();
    const textarea = document.getElementById('quick-paste-contacts-textarea');
    const countryCode = document.getElementById('quick-paste-contacts-country')?.value.trim() || '';
    const category = document.getElementById('quick-paste-contacts-category')?.value.trim() || 'Pasted';
    const text = textarea ? textarea.value.trim() : '';

    if (!text) {
      this.showToast('Please paste at least one phone number.', 'warning');
      return;
    }

    try {
      this.showToast('Validating & adding contacts...', 'info');
      const res = await API.quickPasteContacts(text, category, countryCode);
      this.showToast(res.message, 'success');
      this.closeQuickPasteContactsModal();
      if (textarea) textarea.value = '';

      await this.refreshContactsData();
      if (res.contactIds && Array.isArray(res.contactIds)) {
        res.contactIds.forEach(id => this.state.selectedContactIds.add(id));
      }
      if (this.state.targetMode === 'groups' && this.state.currentTab === 'broadcast') {
        this.setBroadcastTargetMode('contacts');
      }
      this.renderBroadcastContacts();
      this.filterContactsDirectory();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  openAddContactModal() {
    const modal = document.getElementById('add-contact-modal');
    if (modal) modal.classList.remove('hidden');
    const input = document.getElementById('add-contact-phone');
    if (input) input.focus();
  },

  closeAddContactModal() {
    const modal = document.getElementById('add-contact-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitAddContact(event) {
    event.preventDefault();
    const phone = document.getElementById('add-contact-phone')?.value.trim();
    const name = document.getElementById('add-contact-name')?.value.trim();
    const cat = document.getElementById('add-contact-category')?.value.trim() || 'General';

    if (!phone) {
      this.showToast('Phone number is required.', 'warning');
      return;
    }

    try {
      const res = await API.addContact({ contactName: name, phoneNumber: phone, category: cat });
      this.showToast(res.message, 'success');
      this.closeAddContactModal();
      document.getElementById('add-contact-phone').value = '';
      document.getElementById('add-contact-name').value = '';

      await this.refreshContactsData();
      if (res.contactId) this.state.selectedContactIds.add(res.contactId);
      this.renderBroadcastContacts();
      this.filterContactsDirectory();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  openEditContactModal(id) {
    const contact = this.state.contacts.find(c => c.id === id);
    if (!contact) return;

    document.getElementById('edit-contact-id').value = contact.id;
    document.getElementById('edit-contact-phone').value = `+${contact.phone_number}`;
    document.getElementById('edit-contact-name').value = contact.contact_name;
    document.getElementById('edit-contact-category').value = contact.category || 'General';

    const modal = document.getElementById('edit-contact-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeEditContactModal() {
    const modal = document.getElementById('edit-contact-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitEditContact(event) {
    event.preventDefault();
    const id = document.getElementById('edit-contact-id').value;
    const phone = document.getElementById('edit-contact-phone')?.value.trim();
    const name = document.getElementById('edit-contact-name')?.value.trim();
    const cat = document.getElementById('edit-contact-category')?.value.trim() || 'General';

    if (!phone || !name) return;

    try {
      const res = await API.updateContact(id, { contactName: name, phoneNumber: phone, category: cat });
      this.showToast(res.message, 'success');
      this.closeEditContactModal();
      await this.refreshContactsData();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  openImportContactsModal() {
    const modal = document.getElementById('import-contacts-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeImportContactsModal() {
    const modal = document.getElementById('import-contacts-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitImportContacts(event) {
    event.preventDefault();
    const form = document.getElementById('import-contacts-form');
    const formData = new FormData(form);

    try {
      this.showToast('Importing individual numbers...', 'info');
      const res = await API.importContacts(formData);
      this.showToast(res.message, 'success');
      this.closeImportContactsModal();
      form.reset();
      await this.refreshContactsData();
      if (res.contactIds && Array.isArray(res.contactIds)) {
        res.contactIds.forEach(id => this.state.selectedContactIds.add(id));
      }
      this.renderBroadcastContacts();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  deleteContact(id) {
    const c = this.state.contacts.find(x => x.id === id);
    this.openConfirmModal(
      'Remove Individual User',
      `Remove "${c ? `${c.contact_name} (+${c.phone_number})` : 'this user'}" from your contacts?`,
      async () => {
        try {
          await API.deleteContact(id);
          this.state.selectedContactIds.delete(id);
          this.showToast('Contact removed.', 'success');
          await this.refreshContactsData();
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      'Remove User'
    );
  },

  // -------------------------------------------------------------
  // HISTORY & AUDIT LOGS VIEW
  // -------------------------------------------------------------
  async loadHistoryView() {
    try {
      const res = await API.getBroadcastHistory();
      this.state.historyJobs = res.jobs || [];
      this.renderHistoryTable(this.state.historyJobs);
    } catch (err) {
      this.showToast('Failed to load history: ' + err.message, 'error');
    }
  },

  renderHistoryTable(jobs) {
    const tbody = document.getElementById('history-table-body');
    if (!tbody) return;

    if (jobs.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="py-12 text-center text-slate-400">
            No broadcast history recorded yet.
          </td>
        </tr>
      `;
      return;
    }

    const statusBadges = {
      completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      running: 'bg-blue-50 text-blue-700 border-blue-200',
      queued: 'bg-amber-50 text-amber-700 border-amber-200',
      cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
      failed: 'bg-rose-50 text-rose-700 border-rose-200'
    };

    tbody.innerHTML = jobs.map(j => `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100">
        <td class="px-4 py-3 font-mono text-xs font-bold text-slate-800">#${j.id}</td>
        <td class="px-4 py-3">
          <div class="font-semibold text-slate-900 text-sm">${escapeHtml(j.template_title)}</div>
          <div class="text-[10px] text-slate-400 uppercase font-mono">${escapeHtml(j.message_type)}</div>
        </td>
        <td class="px-4 py-3 text-xs text-slate-600">
          <div>${escapeHtml(j.sender_name)}</div>
          ${j.sender_phone ? `<div class="text-[10px] font-mono text-slate-400">${escapeHtml(j.sender_phone)}</div>` : ''}
        </td>
        <td class="px-4 py-3 text-xs font-mono">
          <span class="text-emerald-600 font-bold">${j.success_count}</span> / 
          <span class="text-slate-700">${j.total_groups}</span>
          ${j.fail_count > 0 ? `<span class="text-rose-500 font-bold">(${j.fail_count} failed)</span>` : ''}
        </td>
        <td class="px-4 py-3">
          <span class="px-2 py-0.5 rounded-full text-xs font-medium border ${statusBadges[j.status] || 'bg-slate-100'}">
            ${escapeHtml(j.status.toUpperCase())}
          </span>
        </td>
        <td class="px-4 py-3 text-xs text-slate-400 whitespace-nowrap">
          ${new Date(j.started_at).toLocaleString()}
        </td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
          <button type="button" data-action="view-job-details" data-id="${j.id}" class="text-emerald-600 hover:text-emerald-800 text-xs font-bold px-2 py-1 rounded hover:bg-emerald-50 transition mr-2 cursor-pointer">
            Details
          </button>
          <a href="${API.getExportCsvUrl(j.id)}" download class="text-slate-600 hover:text-slate-900 text-xs font-semibold px-2 py-1 rounded hover:bg-slate-100 transition cursor-pointer">
            CSV Export ⬇
          </a>
        </td>
      </tr>
    `).join('');
  },

  async viewJobDetails(jobId) {
    try {
      const res = await API.getJobLogs(jobId);
      const modal = document.getElementById('job-details-modal');
      const title = document.getElementById('job-details-title');
      const list = document.getElementById('job-details-logs-list');

      if (!modal || !list) return;

      title.textContent = `Delivery Receipts for Job #${jobId}`;
      modal.classList.remove('hidden');

      if (!res.logs || res.logs.length === 0) {
        list.innerHTML = `<div class="py-8 text-center text-slate-400 text-xs">No delivery logs recorded for this job.</div>`;
        return;
      }

      list.innerHTML = res.logs.map((l, i) => `
        <div class="p-2.5 rounded-xl border flex items-center justify-between text-xs ${
          l.status === 'success' ? 'bg-emerald-50/40 border-emerald-100' : 'bg-rose-50/40 border-rose-100'
        }">
          <div class="flex items-center gap-2 truncate">
            <span class="font-mono text-slate-400">#${i + 1}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
              l.recipient_type === 'individual' ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'
            }">${l.recipient_type === 'individual' ? 'User' : 'Group'}</span>
            <span class="font-semibold text-slate-800">${escapeHtml(l.group_name)}</span>
            <span class="text-[10px] text-slate-400 font-mono">(${escapeHtml(l.group_jid || 'simulated')})</span>
          </div>
          <div>
            ${
              l.status === 'success'
                ? `<span class="text-emerald-600 font-bold flex items-center gap-1">Sent ✓</span>`
                : `<span class="text-rose-600 font-bold" title="${escapeHtml(l.error_message || 'Failed')}">Failed ✕</span>`
            }
          </div>
        </div>
      `).join('');
    } catch (err) {
      this.showToast('Failed to load job details: ' + err.message, 'error');
    }
  },

  closeJobDetailsModal() {
    const modal = document.getElementById('job-details-modal');
    if (modal) modal.classList.add('hidden');
  },

  // -------------------------------------------------------------
  // DATABASE BACKUP VIEW (Admin Only)
  // -------------------------------------------------------------
  async loadBackupView() {
    if (this.state.user?.role !== 'admin') {
      this.showToast('Access denied: Admin role required for database backups.', 'error');
      return;
    }

    try {
      const res = await API.getBackups();
      this.state.backups = res.backups || [];
      this.renderBackupsTable(this.state.backups);
    } catch (err) {
      this.showToast('Failed to load backups: ' + err.message, 'error');
    }
  },

  renderBackupsTable(backups) {
    const tbody = document.getElementById('backups-table-body');
    if (!tbody) return;

    if (backups.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" class="py-12 text-center text-slate-400">
            No backup archives found. Click "Create Manual Backup Now" to create your first snapshot.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = backups.map(b => `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100">
        <td class="px-4 py-3 font-mono text-xs font-semibold text-slate-800">${escapeHtml(b.fileName)}</td>
        <td class="px-4 py-3 text-xs font-mono text-slate-500">${escapeHtml(b.sizeFormatted)}</td>
        <td class="px-4 py-3 text-xs text-slate-400">${new Date(b.createdAt).toLocaleString()}</td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
          <a href="${API.getDownloadBackupUrl(b.fileName)}" download class="text-emerald-600 hover:text-emerald-800 text-xs font-bold px-2 py-1 rounded hover:bg-emerald-50 transition mr-2">
            Download ⬇
          </a>
          <button type="button" data-action="delete-backup" data-filename="${escapeHtml(b.fileName)}" class="text-rose-600 hover:text-rose-800 text-xs font-semibold px-2 py-1 rounded hover:bg-rose-50 transition cursor-pointer">
            Delete
          </button>
        </td>
      </tr>
    `).join('');
  },

  async triggerCreateBackup() {
    try {
      this.showToast('Creating database snapshot and media archive...', 'info');
      const res = await API.createBackup();
      this.showToast(res.message, 'success');
      this.loadBackupView();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  deleteBackup(fileName) {
    this.openConfirmModal(
      'Delete Backup Archive',
      `Are you sure you want to delete backup archive "${fileName}"?`,
      async () => {
        try {
          await API.deleteBackup(fileName);
          this.showToast('Backup archive deleted.', 'success');
          this.loadBackupView();
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      'Delete Backup'
    );
  },

  // -------------------------------------------------------------
  // USERS & SECURITY VIEW (Admin Only)
  // -------------------------------------------------------------
  async loadUsersView() {
    if (this.state.user?.role !== 'admin') {
      this.showToast('Access denied: Admin role required for security settings.', 'error');
      return;
    }

    try {
      const [sessionsRes, usersRes, auditRes] = await Promise.all([
        API.getAllWhatsAppSessions(),
        API.getUsers(),
        API.getAuditLogs({ limit: 50 })
      ]);
      this.state.waSessions = sessionsRes.sessions || [];
      this.state.usersList = usersRes.users || [];
      this.state.auditLogs = auditRes.logs || [];
      this.renderWaSessionsTable(this.state.waSessions);
      this.renderUsersTable(this.state.usersList);
      this.renderAuditTable(this.state.auditLogs);
    } catch (err) {
      this.showToast('Failed to load user management: ' + err.message, 'error');
    }
  },

  async loadWaSessions() {
    if (this.state.user?.role !== 'admin') return;
    try {
      const res = await API.getAllWhatsAppSessions();
      this.state.waSessions = res.sessions || [];
      this.renderWaSessionsTable(this.state.waSessions);
    } catch (err) {
      this.showToast('Failed to refresh sessions: ' + err.message, 'error');
    }
  },

  renderWaSessionsTable(sessions) {
    const tbody = document.getElementById('wa-sessions-table-body');
    if (!tbody) return;

    if (!sessions || sessions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-slate-400">No user accounts found.</td></tr>`;
      return;
    }

    tbody.innerHTML = sessions.map(s => {
      let badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600">Offline</span>`;
      if (s.simulationMode) {
        badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">Simulation</span>`;
      } else if (s.status === 'connected') {
        badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Connected ✓</span>`;
      } else if (s.status === 'qr_ready') {
        badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">QR Ready</span>`;
      } else if (s.status === 'connecting') {
        badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">Connecting...</span>`;
      }

      const canDisconnect = s.status !== 'disconnected' || s.hasSavedSession;
      return `
        <tr class="hover:bg-slate-50 transition border-b border-slate-100">
          <td class="px-4 py-3">
            <div class="font-semibold text-slate-800 text-sm">${escapeHtml(s.displayName)}</div>
            <div class="text-[11px] font-mono text-slate-400">@${escapeHtml(s.username)} • ${escapeHtml((s.role || 'user').toUpperCase())}</div>
          </td>
          <td class="px-4 py-3">${badgeHtml}</td>
          <td class="px-4 py-3 font-mono text-xs text-slate-700">
            ${s.connectedUser ? `+${escapeHtml(s.connectedUser)}` : (s.hasSavedSession ? '<span class="text-slate-400">Saved session (Offline)</span>' : '<span class="text-slate-300">-</span>')}
          </td>
          <td class="px-4 py-3 text-xs font-mono text-slate-600">
            ${s.dbGroupsCount || 0} DB${s.cachedGroupsCount ? ` (${s.cachedGroupsCount} live)` : ''}
          </td>
          <td class="px-4 py-3 text-right">
            ${
              canDisconnect
                ? `<button type="button" data-action="admin-disconnect-session" data-user-id="${s.userId}" data-user-label="${escapeHtml(s.displayName)}" class="px-3 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg text-xs font-bold transition cursor-pointer">Disconnect</button>`
                : '<span class="text-xs text-slate-300">No Session</span>'
            }
          </td>
        </tr>
      `;
    }).join('');
  },

  adminDisconnectSession(userId, label) {
    this.openConfirmModal(
      'Disconnect User WhatsApp Session',
      `Force disconnect WhatsApp and clear saved session credentials for "${label}" (User #${userId})?`,
      async () => {
        try {
          const res = await API.adminDisconnectSession(userId);
          this.showToast(res.message, 'success');
          if (res.sessions) {
            this.state.waSessions = res.sessions;
            this.renderWaSessionsTable(this.state.waSessions);
          } else {
            this.loadWaSessions();
          }
          if (userId === this.state.user?.id) {
            this.state.waStatus.status = 'disconnected';
            this.state.waStatus.connectedUser = null;
            this.state.waStatus.qrCode = null;
            this.updateWaStatusBadge();
            this.updateQrModal();
          }
        } catch (err) {
          this.showToast(err.message, 'error');
        }
      },
      'Disconnect Session'
    );
  },

  renderUsersTable(users) {
    const tbody = document.getElementById('users-table-body');
    if (!tbody) return;

    tbody.innerHTML = users.map(u => `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100">
        <td class="px-4 py-3 font-mono text-xs text-slate-400">#${u.id}</td>
        <td class="px-4 py-3 font-semibold text-slate-800 text-sm">${escapeHtml(u.display_name)}</td>
        <td class="px-4 py-3 font-mono text-xs text-slate-600">${escapeHtml(u.username)}</td>
        <td class="px-4 py-3">
          <span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold uppercase ${
            u.role === 'admin' ? 'bg-purple-100 text-purple-800' : 'bg-blue-100 text-blue-800'
          }">
            ${escapeHtml(u.role)}
          </span>
        </td>
        <td class="px-4 py-3">
          <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${
            u.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
          }">
            ${u.is_active ? 'Active' : 'Disabled'}
          </span>
        </td>
        <td class="px-4 py-3 text-right">
          ${
            u.id === this.state.user.id
              ? `<span class="text-xs text-slate-400 italic">Current User</span>`
              : `
            <button type="button" data-action="toggle-user-status" data-id="${u.id}" data-next-active="${u.is_active ? 0 : 1}"
                    class="text-xs font-semibold px-2 py-1 rounded transition cursor-pointer ${
                      u.is_active ? 'text-amber-700 hover:bg-amber-50' : 'text-emerald-700 hover:bg-emerald-50'
                    }">
              ${u.is_active ? 'Deactivate' : 'Activate'}
            </button>
          `
          }
        </td>
      </tr>
    `).join('');
  },

  renderAuditTable(logs) {
    const tbody = document.getElementById('audit-table-body');
    if (!tbody) return;

    if (logs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-slate-400">No audit logs recorded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = logs.map(l => `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100 text-xs">
        <td class="px-4 py-2 text-slate-400 font-mono">${new Date(l.created_at).toLocaleString()}</td>
        <td class="px-4 py-2 font-bold text-slate-800">${escapeHtml(l.username)}</td>
        <td class="px-4 py-2 font-mono text-purple-700 font-bold">${escapeHtml(l.action)}</td>
        <td class="px-4 py-2 text-slate-600 truncate max-w-xs">${escapeHtml(l.details || '-')}</td>
        <td class="px-4 py-2 text-right font-mono text-slate-400">${escapeHtml(l.ip_address || '-')}</td>
      </tr>
    `).join('');
  },

  openCreateUserModal() {
    const modal = document.getElementById('create-user-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeCreateUserModal() {
    const modal = document.getElementById('create-user-modal');
    if (modal) modal.classList.add('hidden');
  },

  async submitCreateUser(event) {
    event.preventDefault();
    const displayName = document.getElementById('new-user-display-name')?.value.trim();
    const username = document.getElementById('new-user-username')?.value.trim();
    const role = document.getElementById('new-user-role')?.value;
    const password = document.getElementById('new-user-password')?.value;

    try {
      const res = await API.createUser({ displayName, username, role, password });
      this.showToast(res.message, 'success');
      this.closeCreateUserModal();
      event.target.reset();
      this.loadUsersView();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  async toggleUserStatus(userId, isActive) {
    try {
      const res = await API.toggleUserStatus(userId, isActive);
      this.showToast(res.message, 'success');
      this.loadUsersView();
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  },

  async handleLogout() {
    this.stopWaStatusPolling();
    this.resetUserSessionState();
    if (window.SocketClient) SocketClient.disconnect();
    await API.logout();
    this.state.user = null;
    this.showToast('You have been logged out.', 'info');
    this.renderLogin();
  }
};

window.App = App;

// Start app on DOM loaded
window.addEventListener('DOMContentLoaded', () => App.init());
