const jwt = require('jsonwebtoken');
const config = require('../config/config');
const db = require('../db/database');

function verifyJwtToken(token) {
  if (!token || typeof token !== 'string') return null;
  const decoded = jwt.verify(token, config.jwtSecret);
  const user = db.prepare('SELECT id, username, role, display_name, is_active FROM users WHERE id = ?').get(decoded.id);
  if (!user || user.is_active !== 1) return null;
  return user;
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch (_) {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function extractRequestToken(req) {
  const authHeader = req.headers?.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }
  if (req.cookies && req.cookies.auth_token) {
    return req.cookies.auth_token;
  }
  return null;
}

function tryGetRequestUser(req) {
  try {
    const token = extractRequestToken(req);
    if (!token) return null;
    const decoded = jwt.verify(token, config.jwtSecret);
    if (!decoded || !decoded.id) return null;
    return decoded;
  } catch (_) {
    return null;
  }
}

function requireAuth(req, res, next) {
  const token = extractRequestToken(req);

  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication required. Please log in.' });
  }

  try {
    const user = verifyJwtToken(token);
    if (!user) {
      return res.status(401).json({ success: false, message: 'User account is inactive or not found.' });
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Invalid or expired session token.' });
  }
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Administrator privileges required.'
      });
    }
    next();
  });
}

module.exports = {
  requireAuth,
  requireAdmin,
  verifyJwtToken,
  tryGetRequestUser,
  parseCookies
};
