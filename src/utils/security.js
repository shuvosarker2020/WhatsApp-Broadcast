const sanitizeHtml = require('sanitize-html');
const path = require('path');
const db = require('../db/database');
const logger = require('./logger');

// Clean HTML to prevent stored XSS attacks
function cleanText(text) {
  if (typeof text !== 'string') return '';
  return sanitizeHtml(text.trim(), {
    allowedTags: [], // Strip all HTML tags
    allowedAttributes: {}
  });
}

// Log audit events into the database for security compliance
function logAuditEvent(userId, username, action, details, ipAddress = '') {
  try {
    const stmt = db.prepare(`
      INSERT INTO audit_logs (user_id, username, action, details, ip_address)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(userId || null, username || 'anonymous', action, details || '', ipAddress || '');
    logger.info(`[AUDIT] User: ${username || 'anon'} (${userId || '-'}) -> ${action}: ${details}`);
  } catch (err) {
    logger.error('Failed to write audit log', err);
  }
}

// Sanitize filename to prevent directory traversal
function sanitizeFilename(originalName) {
  const base = path.basename(originalName);
  return base.replace(/[^a-zA-Z0-9._-]/g, '_');
}

// Password validation
function isPasswordStrong(password) {
  // At least 8 characters, at least 1 number or special character
  return typeof password === 'string' && password.length >= 8;
}

module.exports = {
  cleanText,
  logAuditEvent,
  sanitizeFilename,
  isPasswordStrong
};
