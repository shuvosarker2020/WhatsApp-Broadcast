const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const appRoot = path.resolve(__dirname, '..', '..');
require('dotenv').config({ path: path.join(appRoot, '.env') });

function resolveAppPath(rawPath, defaultRelative) {
  return path.resolve(appRoot, rawPath || defaultRelative);
}

const nodeEnv = process.env.NODE_ENV || 'development';
const dbPath = resolveAppPath(process.env.DATABASE_PATH, './data/whatsapp_broadcast.db');

function resolveJwtSecret() {
  const configured = (process.env.JWT_SECRET || '').trim();
  const knownWeak = new Set([
    'fallback_default_jwt_secret_dev_key',
    'super_secret_jwt_key_change_in_production_f93e2b47d018c1',
    'CHANGE_THIS_TO_A_LONG_RANDOM_SECRET_AT_LEAST_32_CHARS'
  ]);

  if (configured && configured.length >= 24 && !knownWeak.has(configured)) {
    return configured;
  }

  // Persist an auto-generated cryptographic secret inside the data directory when unset/placeholder
  const secretFile = path.join(path.dirname(dbPath), '.jwt_secret');
  try {
    if (!fs.existsSync(path.dirname(secretFile))) {
      fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    }
    if (fs.existsSync(secretFile)) {
      const saved = fs.readFileSync(secretFile, 'utf-8').trim();
      if (saved.length >= 32) return saved;
    }
    const generated = crypto.randomBytes(64).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch (err) {
    return configured || crypto.randomBytes(64).toString('hex');
  }
}

function parseNonNegativeInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseTrustProxy(val) {
  if (val === undefined || val === null || val === '') return nodeEnv === 'production' ? 1 : false;
  if (val === 'true') return 1;
  if (val === 'false') return false;
  const num = parseInt(val, 10);
  return isNaN(num) ? val : num;
}

const corsOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

module.exports = {
  host: process.env.HOST || '0.0.0.0',
  port: parseInt(process.env.PORT, 10) || 4000,
  nodeEnv,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  corsOrigins,
  enableDemoLogin: process.env.ENABLE_DEMO_LOGIN === 'true',
  cookieSecure: process.env.COOKIE_SECURE || 'auto',
  jwtSecret: resolveJwtSecret(),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',
  dbPath,
  uploadDir: resolveAppPath(process.env.UPLOAD_DIR, './data/uploads'),
  backupDir: resolveAppPath(process.env.BACKUP_DIR, './data/backups'),
  sessionDir: resolveAppPath(process.env.SESSION_DIR, './data/wa_session'),
  maxUploadSizeBytes: (parseInt(process.env.MAX_UPLOAD_SIZE_MB, 10) || 25) * 1024 * 1024,
  minBroadcastDelayMs: parseNonNegativeInt(process.env.MIN_BROADCAST_DELAY_MS, 0),
  maxBroadcastDelayMs: parseNonNegativeInt(process.env.MAX_BROADCAST_DELAY_MS, 4000),
  defaultBroadcastConcurrency: Math.min(Math.max(parseInt(process.env.DEFAULT_BROADCAST_CONCURRENCY, 10) || 10, 1), 50),
  maxBroadcastConcurrency: Math.min(Math.max(parseInt(process.env.MAX_BROADCAST_CONCURRENCY, 10) || 50, 1), 100),
  maxConcurrentJobs: Math.min(Math.max(parseInt(process.env.MAX_CONCURRENT_JOBS, 10) || 25, 1), 100),
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000,
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX, 10) || 1000,
};
