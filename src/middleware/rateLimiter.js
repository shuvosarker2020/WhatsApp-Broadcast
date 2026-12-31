const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const config = require('../config/config');
const { tryGetRequestUser } = require('./auth');

function getClientIpKey(req) {
  return ipKeyGenerator(req.ip || req.socket?.remoteAddress || '127.0.0.1');
}

// Login rate limiter keyed per IP + username so shared office NAT never locks out coworkers
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 50, // Limit each IP+username pair to 50 failed login attempts per 15 min
  skipSuccessfulRequests: true, // Successful logins never count against the rate limit
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const uname = String(req.body?.username || '').trim().toLowerCase().slice(0, 64);
    return `${getClientIpKey(req)}:${uname || '_'}`;
  },
  message: {
    success: false,
    message: 'Too many failed login attempts for this account. Please try again in 15 minutes.'
  }
});

// General API rate limiter keyed per authenticated user (falls back to IP for unauthenticated requests).
// Skips /api/auth/* and /api/health so general dashboard traffic can never block logins.
const apiLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: Math.max(config.rateLimitMax, 3000),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path.startsWith('/auth') || req.path === '/health',
  keyGenerator: (req) => {
    const authUser = req.user || tryGetRequestUser(req);
    return authUser?.id ? `user:${authUser.id}` : getClientIpKey(req);
  },
  message: {
    success: false,
    message: 'Too many requests. Please slow down.'
  }
});

// Broadcast action rate limiter keyed per user so ~100 concurrent users behind one NAT IP do not collide
const broadcastLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 60, // Max 60 broadcast launches per minute per user
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : getClientIpKey(req)),
  message: {
    success: false,
    message: 'Broadcast queue rate limit exceeded. Please wait a moment.'
  }
});

module.exports = {
  authLimiter,
  apiLimiter,
  broadcastLimiter
};
