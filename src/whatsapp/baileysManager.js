const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  prepareWAMessageMedia,
  Browsers
} = require('@whiskeysockets/baileys');
const https = require('https');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');
const config = require('../config/config');
const logger = require('../utils/logger');
const db = require('../db/database');

// KeepAlive connections hang on Meta WhatsApp CDN hosts in Node 24; use IPv4 non-keepAlive agent.
const mediaHttpsAgent = new https.Agent({
  keepAlive: false,
  family: 4
});

const IMAGE_MIME_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
};

function extractMediaUploadError(obj, msg) {
  const debugInfo = obj?.uploadResult?.debug_info;
  if (debugInfo) {
    const rawType = String(debugInfo.type || '');
    const rawMessage = String(debugInfo.message || '');
    if (/RateLimit|BackingStore/i.test(rawType)) {
      return 'WhatsApp media CDN overloaded upstream (Meta BackingStore rate limit)';
    }
    if (/EVERSTORE|FutureTimeout|HTTP 408/i.test(`${rawType} ${rawMessage}`)) {
      return 'WhatsApp media storage timed out upstream (Meta Everstore HTTP 408)';
    }
    const detail = rawType || rawMessage;
    if (detail) {
      return `WhatsApp media CDN rejected upload (${detail.slice(0, 140)})`;
    }
  }

  const traceStr = String(obj?.trace || obj?.err?.message || '');
  if (/Upload timeout/i.test(traceStr)) {
    return 'WhatsApp media CDN connection timed out';
  }
  if (/503|Service Unavailable/i.test(traceStr)) {
    return 'WhatsApp media CDN returned HTTP 503 Service Unavailable';
  }
  if (/Error in uploading/i.test(String(msg || '')) && traceStr) {
    return traceStr.split('\n')[0].slice(0, 160);
  }
  return null;
}

function createBaileysLogger(onMediaError) {
  const logObj = {
    level: 'warn',
    child() {
      return logObj;
    },
    trace() {},
    debug() {},
    info() {},
    warn(objOrMsg, maybeMsg) {
      const msg = typeof objOrMsg === 'string' ? objOrMsg : (maybeMsg || objOrMsg?.msg || '');
      const obj = typeof objOrMsg === 'object' && objOrMsg !== null ? objOrMsg : null;
      const mediaErr = extractMediaUploadError(obj, msg);
      if (mediaErr) {
        onMediaError(mediaErr);
        logger.warn(`[Baileys Media] ${msg || 'Upload warning'} -> ${mediaErr}`);
      }
    },
    error(objOrMsg, maybeMsg) {
      const msg = typeof objOrMsg === 'string' ? objOrMsg : (maybeMsg || objOrMsg?.msg || '');
      const obj = typeof objOrMsg === 'object' && objOrMsg !== null ? objOrMsg : null;
      const mediaErr = extractMediaUploadError(obj, msg);
      if (mediaErr) {
        onMediaError(mediaErr);
        logger.error(`[Baileys Media] ${msg || 'Upload error'} -> ${mediaErr}`);
      } else if (msg && !/failed to decrypt message|transaction failed|Bad MAC/i.test(msg)) {
        logger.error(`[Baileys] ${msg}`, obj?.err?.message || '');
      }
    }
  };
  return logObj;
}

function createMediaCache(ttlMs = 10 * 60 * 1000, maxEntries = 200) {
  const store = new Map();
  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (Date.now() > entry.expiresAt) {
        store.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      if (store.size >= maxEntries && !store.has(key)) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    delete(key) {
      store.delete(key);
    }
  };
}

class BaileysManager {
  constructor() {
    this.sock = null;
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr_ready' | 'connected'
    this.qrCodeDataUrl = null;
    this.connectedUser = null;
    this.io = null; // Socket.IO server reference
    this.simulationMode = false; // Toggle for testing/mocking when no physical phone is connected
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.cachedGroups = new Map(); // jid -> { subject, id }
    this.groupMetadataCache = new Map(); // jid -> { data, expiresAt }
    this.mediaCache = createMediaCache();
    this.mediaWarmPromises = new Map(); // cacheKey -> Promise
    this.baileysLogger = null;
    this.initializingPromise = null;
    this.reconnectTimer = null;
    this.qrWaiters = new Set();
    this.isShuttingDown = false;
  }

  getCachedGroupMetadata(jid) {
    const entry = this.groupMetadataCache.get(jid);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.groupMetadataCache.delete(jid);
      return undefined;
    }
    return entry.data;
  }

  setCachedGroupMetadata(jid, metadata, ttlMs = 10 * 60 * 1000) {
    if (!jid || !metadata || !Array.isArray(metadata.participants)) return;
    if (this.groupMetadataCache.size >= 3000 && !this.groupMetadataCache.has(jid)) {
      const oldest = this.groupMetadataCache.keys().next().value;
      if (oldest !== undefined) this.groupMetadataCache.delete(oldest);
    }
    this.groupMetadataCache.set(jid, { data: metadata, expiresAt: Date.now() + ttlMs });
  }

  async ensureMediaUploaded(sock, mediaType, content) {
    const mediaInput = content?.[mediaType];
    if (!mediaInput || typeof mediaInput !== 'object' || !mediaInput.url) {
      return;
    }

    const cacheKey = `${mediaType}:${mediaInput.url.toString()}`;
    if (this.mediaCache.get(cacheKey)) {
      return;
    }

    if (this.mediaWarmPromises.has(cacheKey)) {
      await this.mediaWarmPromises.get(cacheKey);
      return;
    }

    const warmPromise = (async () => {
      const preparePayload = {
        [mediaType]: { url: mediaInput.url }
      };
      if (content.mimetype) preparePayload.mimetype = content.mimetype;
      if (content.fileName) preparePayload.fileName = content.fileName;
      if (content.ptt !== undefined) preparePayload.ptt = content.ptt;

      const maxAttempts = 2;
      let lastErr = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        this.lastMediaError = null;
        const startedAt = Date.now();
        try {
          await prepareWAMessageMedia(preparePayload, {
            upload: sock.waUploadToServer,
            mediaCache: this.mediaCache,
            logger: this.baileysLogger
          });
          return;
        } catch (err) {
          lastErr = err;
          const elapsedMs = Date.now() - startedAt;
          const msg = err?.message || '';
          const isMediaUploadFailure = msg.includes('Media upload failed') || msg.includes('Upload timeout');

          if (!isMediaUploadFailure || attempt >= maxAttempts || elapsedMs >= 15000) {
            if (this.lastMediaError && !msg.includes(this.lastMediaError)) {
              const enriched = new Error(`${msg || 'Media upload failed'}: ${this.lastMediaError}`);
              enriched.cause = err;
              throw enriched;
            }
            throw err;
          }

          const backoffMs = 2500 * attempt;
          logger.warn(`[Baileys Media] Pre-upload attempt ${attempt}/${maxAttempts} failed (${this.lastMediaError || msg}); refreshing media route and retrying in ${backoffMs}ms...`);
          await new Promise(r => setTimeout(r, backoffMs));
          await sock.refreshMediaConn(true).catch(() => {});
        }
      }
      throw lastErr;
    })().finally(() => {
      this.mediaWarmPromises.delete(cacheKey);
    });

    this.mediaWarmPromises.set(cacheKey, warmPromise);
    await warmPromise;
  }

  setSocketIO(io) {
    this.io = io;
  }

  resolveQrWaiters() {
    for (const resolve of this.qrWaiters) {
      resolve();
    }
    this.qrWaiters.clear();
  }

  waitForQrOrConnection(timeoutMs = 8000) {
    if (this.qrCodeDataUrl || this.status === 'connected') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.qrWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.qrWaiters.add(done);
    });
  }

  broadcastStatus() {
    if (!this.io) return;
    const basePayload = {
      status: this.status,
      connectedUser: this.connectedUser,
      simulationMode: this.simulationMode,
      groupsCount: this.cachedGroups.size
    };
    this.io.to('role:admin').emit('wa:status', {
      ...basePayload,
      qrCode: this.qrCodeDataUrl
    });
    this.io.to('role:user').emit('wa:status', {
      ...basePayload,
      qrCode: null
    });
  }

  async initialize(options = {}) {
    const { force = false } = options;

    if (this.status === 'connected' && !force) {
      this.broadcastStatus();
      return;
    }
    this.isShuttingDown = false;

    if (!force && this.status === 'qr_ready' && this.qrCodeDataUrl) {
      this.broadcastStatus();
      return;
    }

    if (!force && this.initializingPromise) {
      return await this.initializingPromise;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (force && this.sock) {
      const prevSock = this.sock;
      this.sock = null;
      try {
        prevSock.end(undefined);
      } catch (_) {}
      this.qrCodeDataUrl = null;
      this.reconnectAttempts = 0;
    }

    this.initializingPromise = (async () => {
      try {
        if (!fs.existsSync(config.sessionDir)) {
          fs.mkdirSync(config.sessionDir, { recursive: true });
        }

        this.status = 'connecting';
        this.qrCodeDataUrl = null;
        this.broadcastStatus();

        const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);
        const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 3000, 1015901307] }));

        this.lastMediaError = null;
        this.baileysLogger = createBaileysLogger((errText) => {
          this.lastMediaError = errText;
        });
        const currentSock = makeWASocket({
          version,
          logger: this.baileysLogger,
          auth: state,
          printQRInTerminal: false,
          browser: Browsers.macOS('Chrome'),
          fetchAgent: mediaHttpsAgent,
          mediaCache: this.mediaCache,
          cachedGroupMetadata: async (jid) => this.getCachedGroupMetadata(jid),
          connectTimeoutMs: 60000,
          defaultQueryTimeoutMs: 60000,
          keepAliveIntervalMs: 30000
        });

        // Wrap sends: pre-upload shared media once across concurrent workers + use cached group metadata
        const rawSendMessage = currentSock.sendMessage.bind(currentSock);
        currentSock.sendMessage = async (jid, content, options = {}) => {
          const mediaType = ['image', 'video', 'audio', 'document'].find(k => Boolean(content && content[k]));
          const sendOpts = (typeof jid === 'string' && jid.endsWith('@g.us') && this.getCachedGroupMetadata(jid))
            ? { ...options, useCachedGroupMetadata: true }
            : options;

          if (!mediaType) {
            return await rawSendMessage(jid, content, sendOpts);
          }

          await this.ensureMediaUploaded(currentSock, mediaType, content);

          const maxAttempts = 2;
          let lastErr = null;
          for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            this.lastMediaError = null;
            const startedAt = Date.now();
            try {
              return await rawSendMessage(jid, content, sendOpts);
            } catch (err) {
              lastErr = err;
              const elapsedMs = Date.now() - startedAt;
              const msg = err?.message || '';
              const isMediaUploadFailure = msg.includes('Media upload failed') || msg.includes('Upload timeout');

              if (!isMediaUploadFailure || attempt >= maxAttempts || elapsedMs >= 15000) {
                if (this.lastMediaError && !msg.includes(this.lastMediaError)) {
                  const enriched = new Error(`${msg || 'Media upload failed'}: ${this.lastMediaError}`);
                  enriched.cause = err;
                  throw enriched;
                }
                throw err;
              }

              const backoffMs = 2500 * attempt;
              logger.warn(`[Baileys Media] Attempt ${attempt}/${maxAttempts} failed (${this.lastMediaError || msg}); refreshing media route and retrying in ${backoffMs}ms...`);
              await new Promise(r => setTimeout(r, backoffMs));
              await currentSock.refreshMediaConn(true).catch(() => {});
            }
          }
          throw lastErr;
        };
        this.sock = currentSock;

        currentSock.ev.on('creds.update', saveCreds);

        currentSock.ev.on('groups.update', (updates) => {
          if (this.sock !== currentSock || !Array.isArray(updates)) return;
          for (const u of updates) {
            if (u?.id) this.groupMetadataCache.delete(u.id);
          }
        });

        currentSock.ev.on('group-participants.update', (ev) => {
          if (this.sock !== currentSock) return;
          if (ev?.id) this.groupMetadataCache.delete(ev.id);
        });

        currentSock.ev.on('connection.update', async (update) => {
          // Ignore stale events from replaced sockets
          if (this.sock !== currentSock) return;

          const { connection, lastDisconnect, qr } = update;

          if (qr) {
            try {
              this.qrCodeDataUrl = await QRCode.toDataURL(qr, { scale: 6, margin: 2 });
              this.status = 'qr_ready';
              logger.info('[WhatsApp] New QR code generated');
              this.broadcastStatus();
              this.resolveQrWaiters();
            } catch (qrErr) {
              logger.error('[WhatsApp] Failed to generate QR code data URL', qrErr);
            }
          }

          if (connection === 'close') {
            if (this.isShuttingDown) {
              this.sock = null;
              this.status = 'disconnected';
              return;
            }
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            this.sock = null;
            this.status = 'disconnected';
            this.qrCodeDataUrl = null;
            this.connectedUser = null;
            logger.warn(`[WhatsApp] Connection closed. Status code: ${statusCode}. Reconnecting: ${shouldReconnect}`);
            this.broadcastStatus();
            this.resolveQrWaiters();

            if (statusCode === DisconnectReason.restartRequired) {
              logger.info('[WhatsApp] Restart required after pairing, reconnecting...');
              this.reconnectTimer = setTimeout(() => this.initialize(), 1000);
            } else if (shouldReconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
              this.reconnectAttempts++;
              const delay = Math.min(5000 * this.reconnectAttempts, 30000);
              logger.info(`[WhatsApp] Reconnecting attempt ${this.reconnectAttempts} in ${delay}ms...`);
              this.reconnectTimer = setTimeout(() => this.initialize(), delay);
            } else if (statusCode === DisconnectReason.loggedOut) {
              logger.warn('[WhatsApp] Device logged out. Clearing session directory.');
              this.clearSession();
            }
          } else if (connection === 'open') {
            this.status = 'connected';
            this.qrCodeDataUrl = null;
            this.reconnectAttempts = 0;
            this.connectedUser = currentSock.user?.id ? currentSock.user.id.split(':')[0] : 'Linked Device';
            logger.info(`[WhatsApp] Connection opened successfully. Linked: ${this.connectedUser}`);
            this.broadcastStatus();
            this.resolveQrWaiters();

            // Automatically sync participating groups
            await this.syncParticipatingGroups().catch(err => {
              logger.error('[WhatsApp] Initial group sync error', err);
            });
          }
        });
      } catch (err) {
        this.status = 'disconnected';
        this.qrCodeDataUrl = null;
        logger.error('[WhatsApp] Initialization error', err);
        this.broadcastStatus();
        this.resolveQrWaiters();
        throw err;
      }
    })().finally(() => {
      this.initializingPromise = null;
    });

    return await this.initializingPromise;
  }

  async syncParticipatingGroups() {
    if (!this.sock || this.status !== 'connected') {
      return Array.from(this.cachedGroups.values());
    }

    try {
      logger.info('[WhatsApp] Syncing participating groups from WhatsApp...');
      const groupsData = await this.sock.groupFetchAllParticipating();
      const groups = Object.values(groupsData);

      const insertOrUpdate = db.prepare(`
        INSERT INTO group_contacts (group_name, group_jid, category, is_active)
        VALUES (?, ?, 'WhatsApp Live', 1)
        ON CONFLICT(group_jid) DO UPDATE SET
          group_name = excluded.group_name,
          updated_at = CURRENT_TIMESTAMP
      `);

      const syncTx = db.transaction((groupList) => {
        for (const g of groupList) {
          insertOrUpdate.run(g.subject, g.id);
          this.cachedGroups.set(g.id, { id: g.id, subject: g.subject });
          this.setCachedGroupMetadata(g.id, g);
        }
      });

      syncTx(groups);
      logger.info(`[WhatsApp] Successfully synced ${groups.length} groups into database.`);
      this.broadcastStatus();
      return groups;
    } catch (err) {
      logger.error('[WhatsApp] Error syncing groups', err);
      throw err;
    }
  }

  toggleSimulationMode(enabled) {
    this.simulationMode = Boolean(enabled);
    logger.info(`[WhatsApp] Simulation mode set to: ${this.simulationMode}`);
    this.broadcastStatus();
    return this.simulationMode;
  }

  async disconnect() {
    try {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.sock) {
        const prevSock = this.sock;
        this.sock = null;
        await prevSock.logout().catch(() => {});
        try { prevSock.end(); } catch (_) {}
      }
      this.clearSession();
      this.status = 'disconnected';
      this.qrCodeDataUrl = null;
      this.connectedUser = null;
      this.reconnectAttempts = 0;
      this.broadcastStatus();
      this.resolveQrWaiters();
      logger.info('[WhatsApp] Disconnected and session cleared.');
    } catch (err) {
      logger.error('[WhatsApp] Disconnect error', err);
    }
  }

  clearSession() {
    try {
      if (fs.existsSync(config.sessionDir)) {
        fs.rmSync(config.sessionDir, { recursive: true, force: true });
        fs.mkdirSync(config.sessionDir, { recursive: true });
      }
    } catch (err) {
      logger.error('[WhatsApp] Error clearing session dir', err);
    }
  }

  async resolveGroupJid(groupNameOrJid) {
    if (groupNameOrJid.endsWith('@g.us')) {
      return groupNameOrJid;
    }

    // Lookup exact or case-insensitive in database first
    const row = db.prepare(`
      SELECT group_jid FROM group_contacts
      WHERE group_name = ? COLLATE NOCASE AND group_jid IS NOT NULL
      ORDER BY (group_name = ?) DESC, id ASC
      LIMIT 1
    `).get(groupNameOrJid, groupNameOrJid);
    if (row && row.group_jid) {
      return row.group_jid;
    }

    // Lookup in cached live groups
    for (const [jid, group] of this.cachedGroups.entries()) {
      if (group.subject.toLowerCase() === groupNameOrJid.toLowerCase()) {
        return jid;
      }
    }

    return null;
  }

  async sendTextMessage(targetJid, text) {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 600)); // Simulate sending latency
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected. Please scan the QR code first or enable Simulation Mode.');
    }

    return await this.sock.sendMessage(targetJid, { text });
  }

  async sendImageMessage(targetJid, imagePath, caption = '') {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 800));
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected. Please scan the QR code first or enable Simulation Mode.');
    }

    if (!fs.existsSync(imagePath)) {
      throw new Error(`Image file not found: ${imagePath}`);
    }

    const mimeType = IMAGE_MIME_TYPES[path.extname(imagePath).toLowerCase()] || 'image/jpeg';
    return await this.sock.sendMessage(targetJid, {
      image: { url: imagePath },
      mimetype: mimeType,
      caption: caption || undefined
    });
  }

  async sendVideoMessage(targetJid, videoPath, caption = '') {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 1000));
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected. Please scan the QR code first or enable Simulation Mode.');
    }

    if (!fs.existsSync(videoPath)) {
      throw new Error(`Video file not found: ${videoPath}`);
    }

    return await this.sock.sendMessage(targetJid, {
      video: { url: videoPath },
      caption: caption || undefined
    });
  }

  async sendAudioMessage(targetJid, audioPath) {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 700));
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected. Please scan the QR code first or enable Simulation Mode.');
    }

    if (!fs.existsSync(audioPath)) {
      throw new Error(`Audio file not found: ${audioPath}`);
    }

    return await this.sock.sendMessage(targetJid, {
      audio: { url: audioPath },
      mimetype: 'audio/mp4',
      ptt: false
    });
  }

  async sendDocumentMessage(targetJid, docPath, originalFileName, mimeType = 'application/pdf', caption = '') {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 900));
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected. Please scan the QR code first or enable Simulation Mode.');
    }

    if (!fs.existsSync(docPath)) {
      throw new Error(`Document file not found: ${docPath}`);
    }

    return await this.sock.sendMessage(targetJid, {
      document: { url: docPath },
      mimetype: mimeType,
      fileName: originalFileName || path.basename(docPath),
      caption: caption || undefined
    });
  }

  shutdown() {
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.resolveQrWaiters();
    if (this.sock) {
      try {
        this.sock.end();
      } catch (_) {}
      this.sock = null;
    }
  }
}

const instance = new BaileysManager();
module.exports = instance;
