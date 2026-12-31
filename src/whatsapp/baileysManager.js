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
const { normalizePhoneNumber } = require('../utils/phone');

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

function sanitizeContactDisplayName(rawName) {
  if (rawName === null || rawName === undefined) return '';
  return String(rawName)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function normalizeBareUserJid(rawJid) {
  if (typeof rawJid !== 'string') return '';
  let jid = rawJid.trim();
  if (!jid || !jid.includes('@')) return '';
  const atIdx = jid.indexOf('@');
  const userPart = jid.slice(0, atIdx).split(':')[0].trim();
  const domainPart = jid.slice(atIdx + 1).trim().toLowerCase();
  if (!userPart || !domainPart) return '';
  const normalized = `${userPart}@${domainPart}`;
  if (
    normalized === 'status@broadcast' ||
    domainPart === 'g.us' ||
    domainPart === 'broadcast' ||
    domainPart === 'newsletter'
  ) {
    return '';
  }
  if (domainPart !== 's.whatsapp.net' && domainPart !== 'lid') {
    return '';
  }
  return normalized;
}

function isPlaceholderContactName(name, phoneNumber = '') {
  const clean = sanitizeContactDisplayName(name);
  if (!clean) return true;
  if (clean.endsWith('@lid') || clean.endsWith('@s.whatsapp.net')) return true;
  const digitsOnly = clean.replace(/[\s+()-]/g, '');
  if (phoneNumber && digitsOnly === phoneNumber) return true;
  if (/^\+?\d{7,15}$/.test(digitsOnly) && !/[a-zA-Z]/.test(clean)) return true;
  return false;
}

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
    info(objOrMsg, maybeMsg) {
      const msg = typeof objOrMsg === 'string' ? objOrMsg : (maybeMsg || objOrMsg?.msg || '');
      if (/resyncing|app state|snapshot|patches|syncd|blocked|contacts/i.test(String(msg))) {
        logger.info(`[Baileys Sync] ${msg}`);
      }
    },
    warn(objOrMsg, maybeMsg) {
      const msg = typeof objOrMsg === 'string' ? objOrMsg : (maybeMsg || objOrMsg?.msg || '');
      const obj = typeof objOrMsg === 'object' && objOrMsg !== null ? objOrMsg : null;
      const mediaErr = extractMediaUploadError(obj, msg);
      if (mediaErr) {
        onMediaError(mediaErr);
        logger.warn(`[Baileys Media] ${msg || 'Upload warning'} -> ${mediaErr}`);
      } else if (/resyncing|app state|snapshot|patches|syncd|blocked|missing key|giving up|LTHash|history/i.test(String(msg))) {
        const errDetail = obj?.error?.message ? ` | ${obj.error.message}` : '';
        logger.warn(`[Baileys Sync] ${msg}${errDetail}`);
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

class WhatsAppUserSession {
  constructor(userId, manager) {
    this.userId = Number(userId);
    this.manager = manager;
    this.sessionDir = path.join(config.sessionDir, `user_${this.userId}`);
    this.sock = null;
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr_ready' | 'connected'
    this.qrCodeDataUrl = null;
    this.connectedUser = null;
    this.simulationMode = false;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.cachedGroups = new Map(); // jid -> { id, subject }
    this.cachedContacts = new Map(); // jid -> { contact_jid, phone_number, contact_name }
    this.groupMetadataCache = new Map(); // jid -> { data, expiresAt }
    this.verifiedContactCache = new Map(); // digits -> { jid, expiresAt }
    this.mediaCache = createMediaCache();
    this.mediaWarmPromises = new Map();
    this.baileysLogger = null;
    this.authState = null;
    this.initializingPromise = null;
    this.contactSyncChain = Promise.resolve();
    this.hasCompletedFullContactSnapshot = false;
    this.reconnectTimer = null;
    this.qrWaiters = new Set();
    this.isShuttingDown = false;
    this.lastMediaError = null;
    this.lastError = null;
  }

  broadcastStatus() {
    this.manager.broadcastUserStatus(this.userId);
    this.manager.broadcastAdminSessions();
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
          logger.warn(`[WhatsApp User #${this.userId}] Pre-upload attempt ${attempt}/${maxAttempts} failed (${this.lastMediaError || msg}); retrying in ${backoffMs}ms...`);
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

  async initialize(options = {}) {
    const { force = false } = options;

    if (this.status === 'connected' && !force) {
      this.broadcastStatus();
      return;
    }
    this.isShuttingDown = false;

    if (this.initializingPromise && !force) {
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
        if (!fs.existsSync(this.sessionDir)) {
          fs.mkdirSync(this.sessionDir, { recursive: true });
        }

        this.status = 'connecting';
        this.qrCodeDataUrl = null;
        this.lastError = null;
        this.broadcastStatus();

        const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
        this.authState = state;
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
        currentSock.sendMessage = async (jid, content, sendOptions = {}) => {
          const mediaType = ['image', 'video', 'audio', 'document'].find(k => Boolean(content && content[k]));
          const sendOpts = (typeof jid === 'string' && jid.endsWith('@g.us') && this.getCachedGroupMetadata(jid))
            ? { ...sendOptions, useCachedGroupMetadata: true }
            : sendOptions;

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
              logger.warn(`[WhatsApp User #${this.userId}] Attempt ${attempt}/${maxAttempts} failed (${this.lastMediaError || msg}); retrying in ${backoffMs}ms...`);
              await new Promise(r => setTimeout(r, backoffMs));
              await currentSock.refreshMediaConn(true).catch(() => {});
            }
          }
          throw lastErr;
        };

        this.sock = currentSock;

        // Attach defensive error listeners to Baileys WebSocket & underlying TCP socket so transient drops never crash Node
        if (currentSock.ws && typeof currentSock.ws.on === 'function') {
          currentSock.ws.on('error', (wsErr) => {
            logger.warn(`[WhatsApp User #${this.userId}] WebSocket error: ${wsErr?.code || wsErr?.message || wsErr}`);
          });
          if (currentSock.ws.socket && typeof currentSock.ws.socket.on === 'function') {
            currentSock.ws.socket.on('error', (sockErr) => {
              logger.warn(`[WhatsApp User #${this.userId}] TCP socket error: ${sockErr?.code || sockErr?.message || sockErr}`);
            });
          }
        }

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

        currentSock.ev.on('messaging-history.set', (historyEv) => {
          if (this.sock !== currentSock || !historyEv) return;
          if (Array.isArray(historyEv.lidPnMappings) && historyEv.lidPnMappings.length > 0) {
            this.applyLidPnMappings(historyEv.lidPnMappings, currentSock).catch(() => {});
          }
          if (Array.isArray(historyEv.contacts) && historyEv.contacts.length > 0) {
            this.ingestWhatsAppContacts(historyEv.contacts, 'WhatsApp Live', currentSock).catch((err) => {
              logger.warn(`[WhatsApp User #${this.userId}] History contacts ingest warning: ${err.message}`);
            });
          }
          if (Array.isArray(historyEv.chats) && historyEv.chats.length > 0) {
            this.ingestWhatsAppContacts(historyEv.chats, 'WhatsApp Chat', currentSock).catch(() => {});
          }
        });

        currentSock.ev.on('contacts.upsert', (contacts) => {
          if (this.sock !== currentSock || !Array.isArray(contacts) || contacts.length === 0) return;
          this.ingestWhatsAppContacts(contacts, 'WhatsApp Live', currentSock).catch((err) => {
            logger.warn(`[WhatsApp User #${this.userId}] contacts.upsert ingest warning: ${err.message}`);
          });
        });

        currentSock.ev.on('contacts.update', (updates) => {
          if (this.sock !== currentSock || !Array.isArray(updates) || updates.length === 0) return;
          this.ingestWhatsAppContacts(updates, 'WhatsApp Live', currentSock).catch((err) => {
            logger.warn(`[WhatsApp User #${this.userId}] contacts.update ingest warning: ${err.message}`);
          });
        });

        currentSock.ev.on('chats.upsert', (chats) => {
          if (this.sock !== currentSock || !Array.isArray(chats) || chats.length === 0) return;
          this.ingestWhatsAppContacts(chats, 'WhatsApp Chat', currentSock).catch(() => {});
        });

        currentSock.ev.on('lid-mapping.update', (mapping) => {
          if (this.sock !== currentSock || !mapping) return;
          this.applyLidPnMappings([mapping], currentSock).catch(() => {});
        });

        currentSock.ev.on('connection.update', async (update) => {
          if (this.sock !== currentSock) return;

          const { connection, lastDisconnect, qr } = update;

          if (qr) {
            try {
              this.qrCodeDataUrl = await QRCode.toDataURL(qr, { scale: 6, margin: 2 });
              this.status = 'qr_ready';
              logger.info(`[WhatsApp User #${this.userId}] New QR code generated`);
              this.broadcastStatus();
              this.resolveQrWaiters();
            } catch (qrErr) {
              logger.error(`[WhatsApp User #${this.userId}] Failed to generate QR code data URL`, qrErr);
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
            this.lastError = lastDisconnect?.error?.message || `Disconnected (code: ${statusCode || 'unknown'})`;
            logger.warn(`[WhatsApp User #${this.userId}] Connection closed. Status code: ${statusCode}. Reconnecting: ${shouldReconnect}`);
            this.broadcastStatus();
            this.resolveQrWaiters();

            if (statusCode === DisconnectReason.restartRequired) {
              logger.info(`[WhatsApp User #${this.userId}] Restart required after pairing, reconnecting...`);
              this.reconnectTimer = setTimeout(() => this.initialize(), 1000);
            } else if (shouldReconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
              this.reconnectAttempts++;
              const delay = Math.min(5000 * this.reconnectAttempts, 30000);
              logger.info(`[WhatsApp User #${this.userId}] Reconnecting attempt ${this.reconnectAttempts} in ${delay}ms...`);
              this.reconnectTimer = setTimeout(() => this.initialize(), delay);
            } else if (statusCode === DisconnectReason.loggedOut) {
              logger.warn(`[WhatsApp User #${this.userId}] Device logged out. Clearing session directory.`);
              this.clearSession();
              this.broadcastStatus();
            }
          } else if (connection === 'open') {
            this.status = 'connected';
            this.qrCodeDataUrl = null;
            this.reconnectAttempts = 0;
            this.lastError = null;
            this.connectedUser = currentSock.user?.id ? currentSock.user.id.split(':')[0] : 'Linked Device';
            logger.info(`[WhatsApp User #${this.userId}] Connection opened successfully. Linked: ${this.connectedUser}`);
            this.broadcastStatus();
            this.resolveQrWaiters();

            await this.syncParticipatingGroups().catch(err => {
              logger.error(`[WhatsApp User #${this.userId}] Initial group sync error`, err);
            });
            await this.syncParticipatingContacts({ forceSnapshotIfEmpty: true }).catch(err => {
              logger.error(`[WhatsApp User #${this.userId}] Initial contact sync error`, err);
            });
          }
        });
      } catch (err) {
        this.status = 'disconnected';
        this.qrCodeDataUrl = null;
        this.lastError = err.message || 'Initialization failed';
        logger.error(`[WhatsApp User #${this.userId}] Initialization error`, err);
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
      logger.info(`[WhatsApp User #${this.userId}] Syncing participating groups from WhatsApp...`);
      const groupsData = await this.sock.groupFetchAllParticipating();
      const groups = Object.values(groupsData);

      const insertOrUpdate = db.prepare(`
        INSERT INTO group_contacts (user_id, group_name, group_jid, category, is_active)
        VALUES (?, ?, ?, 'WhatsApp Live', 1)
        ON CONFLICT(user_id, group_jid) DO UPDATE SET
          group_name = excluded.group_name,
          is_active = 1,
          updated_at = CURRENT_TIMESTAMP
      `);

      this.cachedGroups.clear();
      const syncTx = db.transaction((groupList) => {
        for (const g of groupList) {
          insertOrUpdate.run(this.userId, g.subject, g.id);
          this.cachedGroups.set(g.id, { id: g.id, subject: g.subject });
          this.setCachedGroupMetadata(g.id, g);
        }
      });

      syncTx(groups);
      logger.info(`[WhatsApp User #${this.userId}] Synced ${groups.length} groups into database.`);
      this.broadcastStatus();
      return groups;
    } catch (err) {
      logger.error(`[WhatsApp User #${this.userId}] Error syncing groups`, err);
      throw err;
    }
  }

  getDbContactsCount() {
    const row = db.prepare('SELECT COUNT(*) as cnt FROM whatsapp_contacts WHERE user_id = ? AND is_active = 1').get(this.userId);
    return row ? row.cnt : 0;
  }

  getSyncedContactsFromDb() {
    return db.prepare(`
      SELECT id, contact_name, phone_number, contact_jid, lid, source, is_active, created_at, updated_at
      FROM whatsapp_contacts
      WHERE user_id = ? AND is_active = 1
      ORDER BY contact_name ASC
    `).all(this.userId);
  }

  async ingestWhatsAppContacts(rawItems, defaultSource = 'WhatsApp Live', sockOverride = null) {
    const items = Array.isArray(rawItems) ? rawItems : [];
    if (items.length === 0) return 0;

    const runTask = async () => {
      const sock = sockOverride || this.sock;
      const lidMapper = sock?.signalRepository?.lidMapping;
      const normalizedMap = new Map();

      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rawId = normalizeBareUserJid(item.id || '');
        const rawLid = normalizeBareUserJid(item.lid || item.lidJid || (rawId.endsWith('@lid') ? rawId : ''));
        let rawPn = normalizeBareUserJid(item.phoneNumber || item.pnJid || (rawId.endsWith('@s.whatsapp.net') ? rawId : ''));

        if (!rawPn && item.phoneNumber && typeof item.phoneNumber === 'string' && !item.phoneNumber.includes('@')) {
          const directPn = normalizePhoneNumber(item.phoneNumber);
          if (directPn) rawPn = directPn.jid;
        }

        if (!rawPn && rawLid && lidMapper && typeof lidMapper.getPNForLID === 'function') {
          try {
            const mappedPn = await lidMapper.getPNForLID(rawLid);
            if (mappedPn) {
              const normMapped = normalizeBareUserJid(mappedPn);
              if (normMapped && normMapped.endsWith('@s.whatsapp.net')) {
                rawPn = normMapped;
              }
            }
          } catch (_) {}
        }

        const pnInfo = rawPn ? normalizePhoneNumber(rawPn) : null;
        const savedName = sanitizeContactDisplayName(
          item.name || item.verifiedName || item.fullName || item.firstName || item.username || ''
        );
        const pushName = sanitizeContactDisplayName(item.notify || item.pushName || '');
        const hasSavedName = savedName.length > 0;
        const displayName = savedName || pushName;

        let contactJid = '';
        let phoneNumber = '';
        if (pnInfo) {
          contactJid = pnInfo.jid;
          phoneNumber = pnInfo.phoneNumber;
        } else if (rawLid && displayName) {
          contactJid = rawLid;
          phoneNumber = '';
        } else {
          continue;
        }

        const existing = normalizedMap.get(contactJid);
        if (existing) {
          if (hasSavedName && (!existing.hasSavedName || savedName.length >= existing.displayName.length)) {
            existing.displayName = savedName;
            existing.hasSavedName = true;
            existing.source = 'WhatsApp Live';
          } else if (!existing.displayName && displayName) {
            existing.displayName = displayName;
          }
          if (!existing.lid && rawLid) existing.lid = rawLid;
          if (!existing.phoneNumber && phoneNumber) existing.phoneNumber = phoneNumber;
        } else {
          normalizedMap.set(contactJid, {
            contactJid,
            phoneNumber,
            lid: rawLid || null,
            displayName,
            hasSavedName,
            source: hasSavedName ? 'WhatsApp Live' : defaultSource
          });
        }
      }

      const records = Array.from(normalizedMap.values());
      if (records.length === 0) return 0;

      const findByJid = db.prepare(`
        SELECT id, contact_name, phone_number, contact_jid, lid, source
        FROM whatsapp_contacts
        WHERE user_id = ? AND contact_jid = ?
        LIMIT 1
      `);
      const findByLid = db.prepare(`
        SELECT id, contact_name, phone_number, contact_jid, lid, source
        FROM whatsapp_contacts
        WHERE user_id = ? AND lid = ?
        LIMIT 1
      `);
      const insertStmt = db.prepare(`
        INSERT INTO whatsapp_contacts (user_id, contact_name, phone_number, contact_jid, lid, source, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
      `);
      const updateStmt = db.prepare(`
        UPDATE whatsapp_contacts
        SET contact_name = ?, phone_number = ?, contact_jid = ?, lid = ?, source = ?, is_active = 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      const deleteStmt = db.prepare('DELETE FROM whatsapp_contacts WHERE id = ?');

      let changed = 0;
      const tx = db.transaction((list) => {
        for (const rec of list) {
          const fallbackName = rec.phoneNumber ? `+${rec.phoneNumber}` : rec.contactJid;
          const byJid = findByJid.get(this.userId, rec.contactJid);
          const byLid = rec.lid ? findByLid.get(this.userId, rec.lid) : null;

          if (byJid && byLid && byJid.id !== byLid.id) {
            const bestName = rec.hasSavedName
              ? rec.displayName
              : (!isPlaceholderContactName(byJid.contact_name, byJid.phone_number)
                  ? byJid.contact_name
                  : (!isPlaceholderContactName(byLid.contact_name, byLid.phone_number)
                      ? byLid.contact_name
                      : (rec.displayName || byJid.contact_name || fallbackName)));
            const bestPhone = rec.phoneNumber || byJid.phone_number || byLid.phone_number || '';
            const bestLid = rec.lid || byJid.lid || byLid.lid || null;
            const bestSource = rec.hasSavedName || byJid.source === 'WhatsApp Live' || byLid.source === 'WhatsApp Live'
              ? 'WhatsApp Live'
              : (rec.source || byJid.source);
            updateStmt.run(bestName, bestPhone, rec.contactJid, bestLid, bestSource, byJid.id);
            deleteStmt.run(byLid.id);
            this.cachedContacts.set(rec.contactJid, { contact_jid: rec.contactJid, phone_number: bestPhone, contact_name: bestName });
            changed++;
            continue;
          }

          const existingRow = byJid || byLid;
          if (existingRow) {
            const existingPlaceholder = isPlaceholderContactName(existingRow.contact_name, existingRow.phone_number);
            let nextName = existingRow.contact_name;
            if (rec.hasSavedName) {
              nextName = rec.displayName;
            } else if (rec.displayName && (existingPlaceholder || existingRow.source === 'WhatsApp Chat')) {
              nextName = rec.displayName;
            }
            const nextPhone = rec.phoneNumber || existingRow.phone_number || '';
            const nextJid = rec.contactJid.endsWith('@s.whatsapp.net') ? rec.contactJid : existingRow.contact_jid;
            const nextLid = rec.lid || existingRow.lid || null;
            const nextSource = (rec.hasSavedName || existingRow.source === 'WhatsApp Live') ? 'WhatsApp Live' : (existingRow.source || rec.source);

            if (
              nextName !== existingRow.contact_name ||
              nextPhone !== existingRow.phone_number ||
              nextJid !== existingRow.contact_jid ||
              nextLid !== existingRow.lid ||
              nextSource !== existingRow.source
            ) {
              updateStmt.run(nextName, nextPhone, nextJid, nextLid, nextSource, existingRow.id);
              changed++;
            }
            this.cachedContacts.set(nextJid, { contact_jid: nextJid, phone_number: nextPhone, contact_name: nextName });
          } else {
            const finalName = rec.displayName || fallbackName;
            insertStmt.run(this.userId, finalName, rec.phoneNumber || '', rec.contactJid, rec.lid || null, rec.source);
            this.cachedContacts.set(rec.contactJid, { contact_jid: rec.contactJid, phone_number: rec.phoneNumber || '', contact_name: finalName });
            changed++;
          }
        }
      });

      tx(records);
      if (changed > 0) {
        logger.info(`[WhatsApp User #${this.userId}] Processed ${changed} WhatsApp contact changes (total cached: ${this.getDbContactsCount()}).`);
        this.broadcastStatus();
      }
      return changed;
    };

    this.contactSyncChain = this.contactSyncChain.then(runTask, runTask);
    return await this.contactSyncChain;
  }

  async applyLidPnMappings(mappings, sockOverride = null) {
    const pairs = Array.isArray(mappings) ? mappings : [];
    if (pairs.length === 0) return 0;

    const syntheticContacts = [];
    for (const m of pairs) {
      const lid = normalizeBareUserJid(m?.lid || '');
      const pn = normalizeBareUserJid(m?.pn || '');
      if (!lid || !pn) continue;
      syntheticContacts.push({ id: pn, lid, phoneNumber: pn });
    }
    if (syntheticContacts.length === 0) return 0;
    return await this.ingestWhatsAppContacts(syntheticContacts, 'WhatsApp Live', sockOverride);
  }

  async syncContactsViaTolerantSnapshot(sock) {
    if (!sock || typeof sock.query !== 'function' || !this.authState?.keys) {
      return { decodedContacts: 0, totalRecords: 0, missingKeyIds: [] };
    }

    const [
      { extractSyncdPatches },
      { aesDecrypt },
      { processContactAction },
      { proto },
      { expandAppStateKeys }
    ] = await Promise.all([
      import('@whiskeysockets/baileys/lib/Utils/chat-utils.js'),
      import('@whiskeysockets/baileys/lib/Utils/crypto.js'),
      import('@whiskeysockets/baileys/lib/Utils/sync-action-utils.js'),
      import('@whiskeysockets/baileys/WAProto/index.js'),
      import('whatsapp-rust-bridge')
    ]);

    const keyCache = new Map();
    const missingKeyIds = new Set();
    const getDerivedKeys = async (keyIdBuf) => {
      if (!keyIdBuf) return null;
      const b64 = Buffer.from(keyIdBuf).toString('base64');
      if (keyCache.has(b64)) return keyCache.get(b64);
      const res = await this.authState.keys.get('app-state-sync-key', [b64]);
      const keyObj = res?.[b64];
      if (!keyObj?.keyData) {
        keyCache.set(b64, null);
        missingKeyIds.add(b64);
        return null;
      }
      const expanded = expandAppStateKeys(keyObj.keyData);
      keyCache.set(b64, expanded);
      return expanded;
    };

    const iqResult = await sock.query({
      tag: 'iq',
      attrs: {
        to: 's.whatsapp.net',
        xmlns: 'w:sync:app:state',
        type: 'set'
      },
      content: [{
        tag: 'sync',
        attrs: {},
        content: [{
          tag: 'collection',
          attrs: {
            name: 'critical_unblock_low',
            version: '0',
            return_snapshot: 'true'
          }
        }]
      }]
    });

    const decoded = await extractSyncdPatches(iqResult, { fetchAgent: mediaHttpsAgent });
    const col = decoded?.critical_unblock_low;
    if (!col) {
      return { decodedContacts: 0, totalRecords: 0, missingKeyIds: [] };
    }

    const mutationsToInspect = [];
    if (col.snapshot?.records?.length) {
      for (const rec of col.snapshot.records) {
        mutationsToInspect.push({ operation: proto.SyncdMutation.SyncdOperation.SET, record: rec });
      }
    }
    if (Array.isArray(col.patches)) {
      for (const p of col.patches) {
        if (Array.isArray(p.mutations)) {
          for (const m of p.mutations) {
            mutationsToInspect.push(m);
          }
        }
      }
    }

    const extractedContacts = [];
    const extractedLidMappings = [];
    let decryptedCount = 0;

    for (const mut of mutationsToInspect) {
      const op = mut?.operation ?? proto.SyncdMutation.SyncdOperation.SET;
      if (op === proto.SyncdMutation.SyncdOperation.REMOVE) continue;
      const rec = mut?.record || mut;
      const blob = rec?.value?.blob;
      if (!blob || blob.length <= 32 || !rec?.keyId?.id) continue;

      const derived = await getDerivedKeys(rec.keyId.id);
      if (!derived) continue;

      try {
        const encContent = blob.subarray(0, -32);
        const plaintext = aesDecrypt(encContent, derived.valueEncryptionKey);
        const syncAction = proto.SyncActionData.decode(plaintext);
        decryptedCount++;

        const indexArr = JSON.parse(Buffer.from(syncAction.index).toString());
        const id = Array.isArray(indexArr) ? indexArr[1] : undefined;
        const val = syncAction.value;

        if (val?.contactAction && id) {
          const results = processContactAction(val.contactAction, id, this.baileysLogger);
          for (const r of results) {
            if (r.event === 'contacts.upsert' && Array.isArray(r.data)) {
              extractedContacts.push(...r.data);
            } else if (r.event === 'lid-mapping.update' && r.data) {
              extractedLidMappings.push(r.data);
            }
          }
        } else if (val?.lidContactAction && id) {
          extractedContacts.push({
            id,
            name: val.lidContactAction.fullName || val.lidContactAction.firstName || val.lidContactAction.username || undefined,
            username: val.lidContactAction.username || undefined,
            lid: id,
            phoneNumber: undefined
          });
        }
      } catch (_) {}
    }

    if (extractedContacts.length > 0) {
      await this.ingestWhatsAppContacts(extractedContacts, 'WhatsApp Live', sock);
    }
    if (extractedLidMappings.length > 0) {
      await this.applyLidPnMappings(extractedLidMappings, sock);
    }

    logger.info(
      `[WhatsApp User #${this.userId}] Tolerant contact snapshot scan: ${decryptedCount}/${mutationsToInspect.length} mutations decrypted, ${extractedContacts.length} contact actions extracted${missingKeyIds.size ? `, missing keys: [${Array.from(missingKeyIds).join(', ')}]` : ''}.`
    );

    return {
      decodedContacts: extractedContacts.length,
      totalRecords: mutationsToInspect.length,
      missingKeyIds: Array.from(missingKeyIds)
    };
  }

  async syncParticipatingContacts(options = {}) {
    const { forceSnapshot = false, forceSnapshotIfEmpty = false } = options;
    if (!this.sock || this.status !== 'connected') {
      return this.getSyncedContactsFromDb();
    }

    const sock = this.sock;
    const currentCount = this.getDbContactsCount();
    const shouldForceSnapshot = Boolean(forceSnapshot || (forceSnapshotIfEmpty && currentCount === 0));

    try {
      logger.info(`[WhatsApp User #${this.userId}] Syncing WhatsApp contacts (snapshot=${shouldForceSnapshot}, existing=${currentCount})...`);

      if (typeof sock.resyncAppState === 'function') {
        try {
          await sock.resyncAppState(['critical_unblock_low'], true);
        } catch (resyncErr) {
          logger.warn(`[WhatsApp User #${this.userId}] Contacts app-state resync warning: ${resyncErr.message}`);
        }
      }

      if (sock.ev && typeof sock.ev.flush === 'function') {
        try { sock.ev.flush(); } catch (_) {}
      }
      await new Promise(r => setTimeout(r, 250));
      await this.contactSyncChain;

      if (shouldForceSnapshot || !this.hasCompletedFullContactSnapshot || this.getDbContactsCount() <= currentCount) {
        await this.syncContactsViaTolerantSnapshot(sock).catch((snapErr) => {
          logger.warn(`[WhatsApp User #${this.userId}] Tolerant snapshot sync warning: ${snapErr.message}`);
        });
        this.hasCompletedFullContactSnapshot = true;
      }

      const contacts = this.getSyncedContactsFromDb();
      logger.info(`[WhatsApp User #${this.userId}] Total synced WhatsApp contacts in database: ${contacts.length}`);
      this.broadcastStatus();
      return contacts;
    } catch (err) {
      logger.error(`[WhatsApp User #${this.userId}] Error syncing WhatsApp contacts`, err);
      throw err;
    }
  }

  toggleSimulationMode(enabled) {
    this.simulationMode = Boolean(enabled);
    logger.info(`[WhatsApp User #${this.userId}] Simulation mode set to: ${this.simulationMode}`);
    this.broadcastStatus();
    return this.simulationMode;
  }

  async disconnect() {
    try {
      this.isShuttingDown = true;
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
      this.cachedGroups.clear();
      this.cachedContacts.clear();
      this.groupMetadataCache.clear();
      this.verifiedContactCache.clear();
      this.authState = null;
      this.hasCompletedFullContactSnapshot = false;
      this.broadcastStatus();
      this.resolveQrWaiters();
      logger.info(`[WhatsApp User #${this.userId}] Disconnected and session cleared.`);
    } catch (err) {
      logger.error(`[WhatsApp User #${this.userId}] Disconnect error`, err);
    } finally {
      this.isShuttingDown = false;
    }
  }

  clearSession() {
    try {
      if (fs.existsSync(this.sessionDir)) {
        fs.rmSync(this.sessionDir, { recursive: true, force: true });
      }
    } catch (err) {
      logger.error(`[WhatsApp User #${this.userId}] Error clearing session dir`, err);
    }
  }

  async resolveGroupJid(groupNameOrJid) {
    if (groupNameOrJid.endsWith('@g.us')) {
      return groupNameOrJid;
    }

    const row = db.prepare(`
      SELECT group_jid FROM group_contacts
      WHERE user_id = ? AND group_name = ? COLLATE NOCASE AND group_jid IS NOT NULL
      ORDER BY (group_name = ?) DESC, id ASC
      LIMIT 1
    `).get(this.userId, groupNameOrJid, groupNameOrJid);
    if (row && row.group_jid) {
      return row.group_jid;
    }

    for (const [jid, group] of this.cachedGroups.entries()) {
      if (group.subject.toLowerCase() === groupNameOrJid.toLowerCase()) {
        return jid;
      }
    }

    return null;
  }

  async resolveContactJid(phoneOrJid) {
    if (typeof phoneOrJid === 'string' && phoneOrJid.endsWith('@lid')) {
      return phoneOrJid;
    }

    const normalized = normalizePhoneNumber(phoneOrJid);
    if (!normalized) {
      return null;
    }

    const { phoneNumber, jid: defaultJid } = normalized;

    if (this.simulationMode) {
      return defaultJid;
    }

    const cached = this.verifiedContactCache.get(phoneNumber);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.jid;
    }

    if (this.sock && this.status === 'connected' && typeof this.sock.onWhatsApp === 'function') {
      try {
        const lookupPromise = this.sock.onWhatsApp(phoneNumber);
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('onWhatsApp lookup timed out')), 5000)
        );
        const results = await Promise.race([lookupPromise, timeoutPromise]);

        if (Array.isArray(results) && results.length > 0) {
          const entry = results[0];
          if (entry && entry.exists === false) {
            throw new Error(`Phone number +${phoneNumber} is not registered on WhatsApp.`);
          }
          if (entry && entry.jid) {
            if (this.verifiedContactCache.size >= 5000) {
              const oldest = this.verifiedContactCache.keys().next().value;
              if (oldest !== undefined) this.verifiedContactCache.delete(oldest);
            }
            this.verifiedContactCache.set(phoneNumber, {
              jid: entry.jid,
              expiresAt: Date.now() + 30 * 60 * 1000
            });
            return entry.jid;
          }
        }
      } catch (err) {
        if (err?.message && err.message.includes('not registered on WhatsApp')) {
          throw err;
        }
        logger.debug(`[WhatsApp User #${this.userId}] onWhatsApp check fallback for +${phoneNumber}: ${err.message}`);
      }
    }

    return defaultJid;
  }

  async sendTextMessage(targetJid, text) {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 600));
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('Your WhatsApp is not connected. Please link your WhatsApp QR code first.');
    }

    return await this.sock.sendMessage(targetJid, { text });
  }

  async sendImageMessage(targetJid, imagePath, caption = '') {
    if (this.simulationMode) {
      await new Promise(r => setTimeout(r, 800));
      return { success: true, simulated: true, timestamp: Date.now() };
    }

    if (!this.sock || this.status !== 'connected') {
      throw new Error('Your WhatsApp is not connected. Please link your WhatsApp QR code first.');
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
      throw new Error('Your WhatsApp is not connected. Please link your WhatsApp QR code first.');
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
      throw new Error('Your WhatsApp is not connected. Please link your WhatsApp QR code first.');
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
      throw new Error('Your WhatsApp is not connected. Please link your WhatsApp QR code first.');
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

class MultiSessionBaileysManager {
  constructor() {
    this.sessions = new Map(); // userId -> WhatsAppUserSession
    this.io = null;
  }

  setSocketIO(io) {
    this.io = io;
  }

  getSession(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new Error('Valid user ID is required for WhatsApp session.');
    }
    let session = this.sessions.get(uid);
    if (!session) {
      session = new WhatsAppUserSession(uid, this);
      this.sessions.set(uid, session);
    }
    return session;
  }

  migrateLegacySession() {
    try {
      const legacyCreds = path.join(config.sessionDir, 'creds.json');
      const user1Dir = path.join(config.sessionDir, 'user_1');
      if (fs.existsSync(legacyCreds) && !fs.existsSync(user1Dir)) {
        fs.mkdirSync(user1Dir, { recursive: true });
        for (const entry of fs.readdirSync(config.sessionDir)) {
          if (/^user_\d+$/.test(entry)) continue;
          const src = path.join(config.sessionDir, entry);
          const dst = path.join(user1Dir, entry);
          fs.renameSync(src, dst);
        }
        logger.info('[WhatsApp] Migrated legacy root session into multi-user directory user_1.');
      }
    } catch (err) {
      logger.error('[WhatsApp] Legacy session migration error:', err);
    }
  }

  async initializeExistingSessions() {
    if (!fs.existsSync(config.sessionDir)) {
      fs.mkdirSync(config.sessionDir, { recursive: true });
      return;
    }

    this.migrateLegacySession();

    const entries = fs.readdirSync(config.sessionDir, { withFileTypes: true });
    const resumePromises = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = /^user_(\d+)$/.exec(entry.name);
      if (!match) continue;
      const uid = Number(match[1]);
      const credsFile = path.join(config.sessionDir, entry.name, 'creds.json');
      if (!fs.existsSync(credsFile)) continue;

      const userRow = db.prepare('SELECT id, username, is_active FROM users WHERE id = ?').get(uid);
      if (!userRow || userRow.is_active !== 1) continue;

      logger.info(`[WhatsApp] Found saved session for user #${uid} (${userRow.username}). Auto-reconnecting...`);
      resumePromises.push(
        this.initialize(uid).catch(err => {
          logger.warn(`[WhatsApp User #${uid}] Auto-reconnect failed:`, err.message || err);
        })
      );
    }

    if (resumePromises.length === 0) {
      logger.info('[WhatsApp] No active saved user sessions. Ready for per-user QR linking.');
    }
  }

  getUserStatusPayload(userId, includeAdminDetails = false) {
    const session = this.getSession(userId);
    const contactsCount = session.getDbContactsCount();
    return {
      status: session.status,
      qrCode: (includeAdminDetails || session.status !== 'connected') ? session.qrCodeDataUrl : null,
      connectedUser: includeAdminDetails ? session.connectedUser : null,
      simulationMode: session.simulationMode,
      groupsCount: session.cachedGroups.size,
      cachedGroupsCount: session.cachedGroups.size,
      contactsCount
    };
  }

  broadcastUserStatus(userId) {
    if (!this.io) return;
    const userRow = db.prepare('SELECT role FROM users WHERE id = ?').get(Number(userId));
    const isAdmin = userRow?.role === 'admin';
    this.io.to(`user:${userId}`).emit('wa:status', this.getUserStatusPayload(userId, isAdmin));
  }

  listAllSessions() {
    const users = db.prepare(`
      SELECT id, username, display_name, role, is_active
      FROM users
      ORDER BY id ASC
    `).all();

    const groupCounts = db.prepare(`
      SELECT user_id, COUNT(*) as cnt
      FROM group_contacts
      WHERE is_active = 1
      GROUP BY user_id
    `).all();
    const groupCountMap = new Map(groupCounts.map(r => [r.user_id, r.cnt]));

    const contactCounts = db.prepare(`
      SELECT user_id, COUNT(*) as cnt
      FROM whatsapp_contacts
      WHERE is_active = 1
      GROUP BY user_id
    `).all();
    const contactCountMap = new Map(contactCounts.map(r => [r.user_id, r.cnt]));

    return users.map(u => {
      const live = this.sessions.get(u.id);
      const userCreds = path.join(config.sessionDir, `user_${u.id}`, 'creds.json');
      const hasSavedSession = fs.existsSync(userCreds);
      return {
        userId: u.id,
        username: u.username,
        displayName: u.display_name,
        role: u.role,
        isActive: u.is_active === 1,
        status: live ? live.status : 'disconnected',
        connectedUser: live?.connectedUser || null,
        hasSavedSession,
        simulationMode: Boolean(live?.simulationMode),
        cachedGroupsCount: live?.cachedGroups?.size || 0,
        dbGroupsCount: groupCountMap.get(u.id) || 0,
        dbContactsCount: contactCountMap.get(u.id) || 0,
        lastError: live?.lastMediaError || live?.lastError || null
      };
    });
  }

  broadcastAdminSessions() {
    if (!this.io) return;
    this.io.to('role:admin').emit('wa:sessions', this.listAllSessions());
  }

  initialize(userId, options = {}) {
    return this.getSession(userId).initialize(options);
  }

  waitForQrOrConnection(userId, timeoutMs = 8000) {
    return this.getSession(userId).waitForQrOrConnection(timeoutMs);
  }

  syncParticipatingGroups(userId) {
    return this.getSession(userId).syncParticipatingGroups();
  }

  syncParticipatingContacts(userId, options = {}) {
    return this.getSession(userId).syncParticipatingContacts(options);
  }

  ingestWhatsAppContacts(userId, rawItems, defaultSource = 'WhatsApp Live') {
    return this.getSession(userId).ingestWhatsAppContacts(rawItems, defaultSource);
  }

  toggleSimulationMode(userId, enabled) {
    return this.getSession(userId).toggleSimulationMode(enabled);
  }

  isSimulationMode(userId) {
    return Boolean(this.getSession(userId).simulationMode);
  }

  disconnect(userId) {
    return this.getSession(userId).disconnect();
  }

  resolveGroupJid(userId, groupNameOrJid) {
    return this.getSession(userId).resolveGroupJid(groupNameOrJid);
  }

  resolveContactJid(userId, phoneOrJid) {
    return this.getSession(userId).resolveContactJid(phoneOrJid);
  }

  sendTextMessage(userId, targetJid, text) {
    return this.getSession(userId).sendTextMessage(targetJid, text);
  }

  sendImageMessage(userId, targetJid, imagePath, caption = '') {
    return this.getSession(userId).sendImageMessage(targetJid, imagePath, caption);
  }

  sendVideoMessage(userId, targetJid, videoPath, caption = '') {
    return this.getSession(userId).sendVideoMessage(targetJid, videoPath, caption);
  }

  sendAudioMessage(userId, targetJid, audioPath) {
    return this.getSession(userId).sendAudioMessage(targetJid, audioPath);
  }

  sendDocumentMessage(userId, targetJid, docPath, originalFileName, mimeType = 'application/pdf', caption = '') {
    return this.getSession(userId).sendDocumentMessage(targetJid, docPath, originalFileName, mimeType, caption);
  }

  shutdownAll() {
    for (const session of this.sessions.values()) {
      session.shutdown();
    }
  }
}

const instance = new MultiSessionBaileysManager();
module.exports = instance;
