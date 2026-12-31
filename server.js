const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { Server } = require('socket.io');

const { version: appVersion } = require('./package.json');
const config = require('./src/config/config');
const logger = require('./src/utils/logger');
const db = require('./src/db/database');
const baileysManager = require('./src/whatsapp/baileysManager');
const broadcastQueue = require('./src/queue/broadcastQueue');
const backupManager = require('./src/backup/backupManager');
const { requireAuth, verifyJwtToken, parseCookies } = require('./src/middleware/auth');
const { apiLimiter } = require('./src/middleware/rateLimiter');

// Route modules
const authRoutes = require('./src/routes/authRoutes');
const templateRoutes = require('./src/routes/templateRoutes');
const groupRoutes = require('./src/routes/groupRoutes');
const broadcastRoutes = require('./src/routes/broadcastRoutes');
const historyRoutes = require('./src/routes/historyRoutes');
const backupRoutes = require('./src/routes/backupRoutes');
const whatsappRoutes = require('./src/routes/whatsappRoutes');

const app = express();
const server = http.createServer(app);

// Trust reverse proxy headers (Nginx / Caddy / Cloudflare / ALB) when enabled
if (config.trustProxy !== false) {
  app.set('trust proxy', config.trustProxy);
}

// Configure CORS policy cleanly for production hosting
const corsOriginOption = config.corsOrigins.length > 0
  ? (origin, cb) => {
      if (!origin || config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) {
        return cb(null, true);
      }
      return cb(new Error('Origin not allowed by CORS'));
    }
  : true;

// Socket.IO for real-time WebSocket updates (progress bars, QR codes, live stats)
const io = new Server(server, {
  cors: {
    origin: corsOriginOption,
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// Authenticate every WebSocket client with JWT before exposing status or progress streams
io.use((socket, next) => {
  try {
    const authToken = socket.handshake.auth?.token;
    const cookies = parseCookies(socket.handshake.headers?.cookie);
    const token = authToken || cookies.auth_token;
    const user = verifyJwtToken(token);
    if (!user) {
      return next(new Error('Authentication required'));
    }
    socket.user = user;
    return next();
  } catch (err) {
    return next(new Error('Invalid session token'));
  }
});

// Attach Socket.IO to managers
baileysManager.setSocketIO(io);
broadcastQueue.setSocketIO(io);

// Security Middleware (Helmet with CSP tailored for dashboard, inline data URIs, and HTTPS reverse proxies)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://cdn.tailwindcss.com", "https://cdn.jsdelivr.net", "https://cdn.socket.io"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdn.jsdelivr.net"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "blob:"],
      mediaSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'", "http:", "https:", "ws:", "wss:"],
      upgradeInsecureRequests: null
    }
  },
  crossOriginEmbedderPolicy: false
}));

app.use(cors({ origin: corsOriginOption, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static files (with zero-cache headers so code edits reflect immediately)
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

// Require authentication + strict per-user template assignment before serving uploaded media
app.use('/uploads', requireAuth, (req, res, next) => {
  if (req.user.role === 'admin') return next();
  const requestedName = path.basename(req.path || '');
  if (!requestedName || requestedName === '.' || requestedName === '..') {
    return res.status(403).json({ success: false, message: 'Access denied.' });
  }
  const assignedFiles = db.prepare(`
    SELECT t.file_path
    FROM templates t
    JOIN template_assignments ta ON t.id = ta.template_id
    WHERE ta.user_id = ? AND t.file_path IS NOT NULL
  `).all(req.user.id);

  const hasAccess = assignedFiles.some(row => path.basename(row.file_path) === requestedName);
  if (!hasAccess) {
    return res.status(403).json({ success: false, message: 'Access denied. File is not assigned to your account.' });
  }
  next();
}, express.static(config.uploadDir, {
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
  }
}));

// Healthcheck endpoint for PM2 / Docker / load balancers (before general limiter)
app.get('/api/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({
      success: true,
      status: 'ok',
      version: appVersion,
      environment: config.nodeEnv,
      activeWhatsappSessions: Array.from(baileysManager.sessions.values()).filter(s => s.status === 'connected').length,
      uptimeSeconds: Math.round(process.uptime())
    });
  } catch (err) {
    res.status(503).json({ success: false, status: 'degraded' });
  }
});

// Auth routes use their own per-IP+username authLimiter so general API traffic never blocks logins
app.use('/api/auth', authRoutes);

// Apply general API rate limiter across remaining API endpoints (keyed per authenticated user)
app.use('/api', apiLimiter);

// Protected API Routes
app.use('/api/templates', templateRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/broadcast', broadcastRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/backup', backupRoutes);
app.use('/api/whatsapp', whatsappRoutes);

// SPA fallback
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
    res.setHeader('Clear-Site-Data', '"cache"');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  next();
});

// Global Error Handler
app.use((err, req, res, next) => {
  logger.error(`[Unhandled Error] ${req.method} ${req.originalUrl}:`, err.message || err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'An internal server error occurred.'
  });
});

// Socket.IO authenticated event handling
io.on('connection', (socket) => {
  const user = socket.user;
  socket.join(`user:${user.id}`);
  socket.join(`role:${user.role}`);
  logger.debug(`[Socket.IO] Authenticated client connected: ${socket.id} (${user.username}/${user.role})`);

  // Send only this user's own WhatsApp status (admins also get full multi-session overview)
  socket.emit('wa:status', baileysManager.getUserStatusPayload(user.id, user.role === 'admin'));
  if (user.role === 'admin') {
    socket.emit('wa:sessions', baileysManager.listAllSessions());
  }

  socket.on('disconnect', () => {
    logger.debug(`[Socket.IO] Client disconnected: ${socket.id}`);
  });
});

// Server error listener for graceful EADDRINUSE handling
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`Port ${config.port} is already in use by another running instance of WhatsBroadcast.`);
    logger.info(`The dashboard is already running! You can access it directly in your browser at: http://localhost:${config.port}`);
    process.exit(0);
  } else {
    logger.error('Server error:', err);
    process.exit(1);
  }
});

// Start server binding on configurable host (0.0.0.0 for live servers/containers)
server.listen(config.port, config.host, () => {
  logger.info(`=======================================================`);
  logger.info(`WhatsBroadcast Enterprise Dashboard running on ${config.host}:${config.port}`);
  logger.info(`Access URL: http://localhost:${config.port}`);
  logger.info(`Environment: ${config.nodeEnv}`);
  logger.info(`Database: ${config.dbPath}`);
  logger.info(`Demo One-Click Login: ${config.enableDemoLogin ? 'ENABLED' : 'DISABLED'}`);
  logger.info(`=======================================================`);

  // Start automated daily backup scheduler
  backupManager.startAutoBackupSchedule();

  // Resume all active saved per-user WhatsApp sessions
  baileysManager.initializeExistingSessions().catch(err => {
    logger.warn('[WhatsApp] Error resuming saved sessions:', err);
  });
});

// Graceful Shutdown (PM2 / Docker / systemd safe WAL flush without losing WhatsApp sessions)
let shuttingDown = false;
function closeDbSafely() {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    logger.info('[Server] SQLite WAL checkpointed and closed.');
  } catch (e) {
    logger.warn('[Server] Error closing database during shutdown:', e.message);
  }
}

function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[Server] Received ${signal}. Shutting down gracefully...`);

  backupManager.stopAutoBackupSchedule();
  baileysManager.shutdownAll();
  io.close();

  if (server.listening) {
    server.close(() => {
      closeDbSafely();
      process.exit(0);
    });
  } else {
    closeDbSafely();
    process.exit(0);
  }

  setTimeout(() => {
    logger.warn('[Server] Forced exit after shutdown timeout.');
    process.exit(1);
  }, 8000).unref();
}

const TRANSIENT_NET_ERRORS = new Set([
  'ECONNABORTED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH'
]);

process.on('unhandledRejection', (reason) => {
  const code = reason?.code || reason?.cause?.code;
  if (code && TRANSIENT_NET_ERRORS.has(code)) {
    logger.warn(`[Network] Suppressed transient WebSocket/socket rejection (${code}): ${reason.message || reason}`);
    return;
  }
  logger.error('[Process] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  const code = err?.code || err?.cause?.code;
  if (code && TRANSIENT_NET_ERRORS.has(code)) {
    logger.warn(`[Network] Suppressed transient socket exception (${code}): ${err.message || err}`);
    return;
  }
  logger.error('[Process] Fatal Uncaught Exception:', err);
  gracefulShutdown('UNCAUGHT_EXCEPTION');
});

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
