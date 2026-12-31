// API Client for WhatsBroadcast Enterprise Dashboard

const API = {
  getToken() {
    return localStorage.getItem('wb_token');
  },

  setToken(token) {
    if (token) localStorage.setItem('wb_token', token);
    else localStorage.removeItem('wb_token');
  },

  getUser() {
    try {
      const u = localStorage.getItem('wb_user');
      return u ? JSON.parse(u) : null;
    } catch (e) {
      return null;
    }
  },

  setUser(user) {
    if (user) localStorage.setItem('wb_user', JSON.stringify(user));
    else localStorage.removeItem('wb_user');
  },

  async request(endpoint, options = {}) {
    const headers = options.headers || {};
    const token = this.getToken();

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    if (!(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
    }

    const config = {
      ...options,
      headers
    };

    // Auto-detect if opened directly via file:// protocol
    const baseUrl = window.location.protocol === 'file:' ? 'http://localhost:4000' : '';
    const url = endpoint.startsWith('http') ? endpoint : `${baseUrl}${endpoint}`;

    try {
      const res = await fetch(url, config);
      const data = await res.json().catch(() => ({ success: false, message: 'Invalid response from server' }));

      if (res.status === 401) {
        // Only trigger auth:expired if this is an authenticated request, not the login form itself
        const isLoginRequest = endpoint.includes('/login');
        if (!isLoginRequest) {
          this.setToken(null);
          this.setUser(null);
          window.dispatchEvent(new CustomEvent('auth:expired'));
          throw new Error(data.message || 'Session expired. Please log in again.');
        } else {
          throw new Error(data.message || 'Invalid username or password.');
        }
      }

      if (!res.ok || data.success === false) {
        throw new Error(data.message || 'Request failed');
      }

      return data;
    } catch (err) {
      console.error(`API Error [${endpoint}]:`, err);
      throw err;
    }
  },

  // Auth Endpoints
  async login(username, password) {
    const data = await this.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    this.setToken(data.token);
    this.setUser(data.user);
    return data;
  },

  async logout() {
    try {
      await this.request('/api/auth/logout', { method: 'POST' });
    } catch (e) {}
    this.setToken(null);
    this.setUser(null);
  },

  async getMe() {
    return await this.request('/api/auth/me');
  },

  async changePassword(currentPassword, newPassword) {
    return await this.request('/api/auth/change-password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword })
    });
  },

  async getUsers() {
    return await this.request('/api/auth/users');
  },

  async createUser(userData) {
    return await this.request('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify(userData)
    });
  },

  async toggleUserStatus(userId, isActive) {
    return await this.request(`/api/auth/users/${userId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ isActive })
    });
  },

  // Templates Endpoints
  async getTemplates() {
    return await this.request('/api/templates');
  },

  async getTemplate(id) {
    return await this.request(`/api/templates/${id}`);
  },

  async createTemplate(formData) {
    return await this.request('/api/templates', {
      method: 'POST',
      body: formData // multipart/form-data
    });
  },

  async updateTemplate(id, formData) {
    return await this.request(`/api/templates/${id}`, {
      method: 'PUT',
      body: formData
    });
  },

  async deleteTemplate(id) {
    return await this.request(`/api/templates/${id}`, {
      method: 'DELETE'
    });
  },

  // Groups Endpoints
  async getGroups(params = {}) {
    const query = new URLSearchParams(params).toString();
    return await this.request(`/api/groups?${query}`);
  },

  async addGroup(groupData) {
    return await this.request('/api/groups', {
      method: 'POST',
      body: JSON.stringify(groupData)
    });
  },

  async quickPasteGroups(text, category) {
    return await this.request('/api/groups/quick-paste', {
      method: 'POST',
      body: JSON.stringify({ text, category })
    });
  },

  async updateGroup(id, groupData) {
    return await this.request(`/api/groups/${id}`, {
      method: 'PUT',
      body: JSON.stringify(groupData)
    });
  },

  async importGroups(formData) {
    return await this.request('/api/groups/import', {
      method: 'POST',
      body: formData
    });
  },

  async syncGroups() {
    return await this.request('/api/groups/sync', {
      method: 'POST'
    });
  },

  async deleteGroup(id) {
    return await this.request(`/api/groups/${id}`, {
      method: 'DELETE'
    });
  },

  // Individual Contacts Endpoints
  async getContacts(params = {}) {
    const query = new URLSearchParams(params).toString();
    return await this.request(`/api/contacts?${query}`);
  },

  async addContact(contactData) {
    return await this.request('/api/contacts', {
      method: 'POST',
      body: JSON.stringify(contactData)
    });
  },

  async quickPasteContacts(text, category, countryCode = '') {
    return await this.request('/api/contacts/quick-paste', {
      method: 'POST',
      body: JSON.stringify({ text, category, countryCode })
    });
  },

  async updateContact(id, contactData) {
    return await this.request(`/api/contacts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(contactData)
    });
  },

  async importContacts(formData) {
    return await this.request('/api/contacts/import', {
      method: 'POST',
      body: formData
    });
  },

  async deleteContact(id) {
    return await this.request(`/api/contacts/${id}`, {
      method: 'DELETE'
    });
  },

  // Broadcast Endpoints
  async startBroadcast(templateId, groupIds, delayMs, concurrency, contactIds = []) {
    return await this.request('/api/broadcast/start', {
      method: 'POST',
      body: JSON.stringify({ templateId, groupIds, contactIds, delayMs, concurrency })
    });
  },

  async launchDirectBroadcast(formData) {
    return await this.request('/api/broadcast/launch-direct', {
      method: 'POST',
      body: formData
    });
  },

  async getBroadcastStatus(jobId) {
    return await this.request(`/api/broadcast/status/${jobId}`);
  },

  async cancelBroadcast(jobId) {
    return await this.request(`/api/broadcast/cancel/${jobId}`, {
      method: 'POST'
    });
  },

  async getActiveJobs() {
    return await this.request('/api/broadcast/active');
  },

  // History & Audit Endpoints
  async getBroadcastHistory(params = {}) {
    const query = new URLSearchParams(params).toString();
    return await this.request(`/api/history/jobs?${query}`);
  },

  async getJobLogs(jobId) {
    return await this.request(`/api/history/jobs/${jobId}/logs`);
  },

  async getAuditLogs(params = {}) {
    const query = new URLSearchParams(params).toString();
    return await this.request(`/api/history/audit?${query}`);
  },

  getExportCsvUrl(jobId) {
    return `/api/history/export/${jobId}`;
  },

  // Backup Endpoints (Admin only)
  async getBackups() {
    return await this.request('/api/backup');
  },

  async createBackup() {
    return await this.request('/api/backup', {
      method: 'POST'
    });
  },

  async deleteBackup(fileName) {
    return await this.request(`/api/backup/${encodeURIComponent(fileName)}`, {
      method: 'DELETE'
    });
  },

  getDownloadBackupUrl(fileName) {
    return `/api/backup/download/${encodeURIComponent(fileName)}`;
  },

  // WhatsApp Gateway Endpoints
  async getWhatsAppStatus() {
    return await this.request('/api/whatsapp/status');
  },

  async connectWhatsApp(force = false) {
    return await this.request('/api/whatsapp/connect', {
      method: 'POST',
      body: JSON.stringify({ force })
    });
  },

  async disconnectWhatsApp(userId = null) {
    return await this.request('/api/whatsapp/disconnect', {
      method: 'POST',
      body: JSON.stringify(userId ? { userId } : {})
    });
  },

  async getAllWhatsAppSessions() {
    return await this.request('/api/whatsapp/sessions');
  },

  async adminDisconnectSession(userId) {
    return await this.request(`/api/whatsapp/sessions/${userId}/disconnect`, {
      method: 'POST'
    });
  },

  async toggleSimulationMode(enabled) {
    return await this.request('/api/whatsapp/simulation', {
      method: 'POST',
      body: JSON.stringify({ enabled })
    });
  }
};

window.API = API;
