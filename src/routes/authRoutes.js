const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config/config');
const db = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimiter');
const { cleanText, logAuditEvent, isPasswordStrong } = require('../utils/security');

function shouldUseSecureCookie(req) {
  if (config.cookieSecure === 'true') return true;
  if (config.cookieSecure === 'false') return false;
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

// Public non-sensitive auth configuration (used by login UI)
router.get('/public-config', (req, res) => {
  res.json({
    success: true,
    demoLoginEnabled: config.enableDemoLogin
  });
});

// Login endpoint with rate limiter to block brute-force attacks
router.post('/login', authLimiter, (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Username and password are required.' });
  }

  const cleanUser = cleanText(username);
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(cleanUser);

  if (!user || user.is_active !== 1) {
    logAuditEvent(null, cleanUser, 'LOGIN_FAILED', 'Invalid credentials or inactive account', req.ip);
    return res.status(401).json({ success: false, message: 'Invalid username or password.' });
  }

  const match = bcrypt.compareSync(password, user.password_hash);
  if (!match) {
    logAuditEvent(user.id, user.username, 'LOGIN_FAILED', 'Incorrect password attempt', req.ip);
    return res.status(401).json({ success: false, message: 'Invalid username or password.' });
  }

  // Create JWT token with user role
  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role, displayName: user.display_name },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );

  // Set HTTP-only cookie (auto-enables Secure flag behind HTTPS)
  res.cookie('auth_token', token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(req),
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000
  });

  logAuditEvent(user.id, user.username, 'LOGIN_SUCCESS', 'Successful authentication', req.ip);

  res.json({
    success: true,
    token,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      displayName: user.display_name
    }
  });
});

// Logout endpoint
router.post('/logout', requireAuth, (req, res) => {
  res.clearCookie('auth_token', {
    httpOnly: true,
    secure: shouldUseSecureCookie(req),
    sameSite: 'lax'
  });
  logAuditEvent(req.user.id, req.user.username, 'LOGOUT', 'User logged out', req.ip);
  res.json({ success: true, message: 'Logged out successfully.' });
});

// Current user profile
router.get('/me', requireAuth, (req, res) => {
  res.json({
    success: true,
    user: {
      id: req.user.id,
      username: req.user.username,
      role: req.user.role,
      displayName: req.user.display_name
    }
  });
});

// Admin: Change own password (System Admin only)
router.put('/change-password', requireAdmin, (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ success: false, message: 'Both current and new passwords are required.' });
  }

  if (!isPasswordStrong(newPassword)) {
    return res.status(400).json({ success: false, message: 'New password must be at least 8 characters long.' });
  }

  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(400).json({ success: false, message: 'Current password does not match.' });
  }

  const newHash = bcrypt.hashSync(newPassword, 12);
  db.prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(newHash, req.user.id);

  logAuditEvent(req.user.id, req.user.username, 'PASSWORD_CHANGED', 'User updated password', req.ip);
  res.json({ success: true, message: 'Password updated successfully.' });
});

// Admin: List all users
router.get('/users', requireAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT id, username, role, display_name, is_active, created_at, updated_at
    FROM users ORDER BY id ASC
  `).all();
  res.json({ success: true, users });
});

// Admin: Create new user
router.post('/users', requireAdmin, (req, res) => {
  const { username, password, role, displayName } = req.body;

  if (!username || !password || !role || !displayName) {
    return res.status(400).json({ success: false, message: 'All fields (username, password, role, displayName) are required.' });
  }

  if (!['admin', 'user'].includes(role)) {
    return res.status(400).json({ success: false, message: 'Role must be either "admin" or "user".' });
  }

  if (!isPasswordStrong(password)) {
    return res.status(400).json({ success: false, message: 'Password must be at least 8 characters long.' });
  }

  const cleanUser = cleanText(username);
  const cleanDisplay = cleanText(displayName);

  const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(cleanUser);
  if (existing) {
    return res.status(400).json({ success: false, message: 'A user with this username already exists.' });
  }

  const hash = bcrypt.hashSync(password, 12);
  const result = db.prepare(`
    INSERT INTO users (username, password_hash, role, display_name)
    VALUES (?, ?, ?, ?)
  `).run(cleanUser, hash, role, cleanDisplay);

  logAuditEvent(req.user.id, req.user.username, 'USER_CREATED', `Created user ${cleanUser} with role ${role}`, req.ip);

  res.json({
    success: true,
    message: 'User created successfully.',
    userId: result.lastInsertRowid
  });
});

// Admin: Edit user details (displayName, username, role) and/or reset password
router.put('/users/:id', requireAdmin, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid user ID.' });
  }

  const existingUser = db.prepare('SELECT id, username, role, display_name, is_active FROM users WHERE id = ?').get(targetId);
  if (!existingUser) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  const { displayName, username, role, password, newPassword } = req.body;
  const resetPassword = newPassword !== undefined ? newPassword : password;

  let nextDisplayName = existingUser.display_name;
  let nextUsername = existingUser.username;
  let nextRole = existingUser.role;
  const changedFields = [];

  if (displayName !== undefined) {
    const cleanDisplay = cleanText(String(displayName));
    if (!cleanDisplay) {
      return res.status(400).json({ success: false, message: 'Display name cannot be empty.' });
    }
    if (cleanDisplay !== existingUser.display_name) {
      nextDisplayName = cleanDisplay;
      changedFields.push('displayName');
    }
  }

  if (username !== undefined) {
    const cleanUser = cleanText(String(username));
    if (!cleanUser) {
      return res.status(400).json({ success: false, message: 'Username cannot be empty.' });
    }
    const duplicate = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?').get(cleanUser, targetId);
    if (duplicate) {
      return res.status(400).json({ success: false, message: 'Another user already uses that username.' });
    }
    if (cleanUser !== existingUser.username) {
      nextUsername = cleanUser;
      changedFields.push('username');
    }
  }

  if (role !== undefined) {
    if (!['admin', 'user'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Role must be either "admin" or "user".' });
    }
    if (targetId === req.user.id && role !== 'admin') {
      return res.status(400).json({ success: false, message: 'You cannot remove administrator privileges from your own account.' });
    }
    if (role !== existingUser.role) {
      nextRole = role;
      changedFields.push(`role:${role}`);
    }
  }

  let newPasswordHash = null;
  if (resetPassword !== undefined && resetPassword !== null && String(resetPassword).length > 0) {
    if (!isPasswordStrong(String(resetPassword))) {
      return res.status(400).json({ success: false, message: 'New password must be at least 8 characters long.' });
    }
    newPasswordHash = bcrypt.hashSync(String(resetPassword), 12);
    changedFields.push('passwordReset');
  }

  if (changedFields.length === 0) {
    return res.json({
      success: true,
      message: 'No changes made.',
      user: existingUser
    });
  }

  if (newPasswordHash) {
    db.prepare(`
      UPDATE users
      SET display_name = ?, username = ?, role = ?, password_hash = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextDisplayName, nextUsername, nextRole, newPasswordHash, targetId);
  } else {
    db.prepare(`
      UPDATE users
      SET display_name = ?, username = ?, role = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextDisplayName, nextUsername, nextRole, targetId);
  }

  logAuditEvent(
    req.user.id,
    req.user.username,
    'USER_UPDATED',
    `Updated user #${targetId} (${nextUsername}) [${changedFields.join(', ')}]`,
    req.ip
  );

  const updated = db.prepare('SELECT id, username, role, display_name, is_active FROM users WHERE id = ?').get(targetId);
  res.json({
    success: true,
    message: newPasswordHash ? 'User updated and password reset successfully.' : 'User details updated successfully.',
    user: updated
  });
});

// Admin: Toggle user active status
router.put('/users/:id/status', requireAdmin, (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  const { isActive } = req.body;

  if (targetId === req.user.id) {
    return res.status(400).json({ success: false, message: 'You cannot deactivate your own admin account.' });
  }

  db.prepare('UPDATE users SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(isActive ? 1 : 0, targetId);

  logAuditEvent(req.user.id, req.user.username, 'USER_STATUS_CHANGED', `Changed user #${targetId} active to ${isActive}`, req.ip);
  res.json({ success: true, message: `User status updated.` });
});

// One-Click Direct Navigation Login (Strictly disabled unless ENABLE_DEMO_LOGIN=true)
router.get('/auto-login/:role', (req, res) => {
  if (!config.enableDemoLogin) {
    return res.status(403).json({
      success: false,
      message: 'One-click demo login is disabled on this server.'
    });
  }

  const targetUsername = req.params.role === 'user' ? 'dispatcher' : 'admin';
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(targetUsername);

  if (!user || user.is_active !== 1) {
    return res.redirect('/');
  }

  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role, displayName: user.display_name },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );

  res.cookie('auth_token', token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(req),
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000
  });

  logAuditEvent(user.id, user.username, 'AUTO_LOGIN', 'Direct URL one-click authentication', req.ip);

  res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Logging in...</title>
  <style>body{margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:#0f172a;color:#f8fafc;font-family:sans-serif;text-align:center;}</style>
</head>
<body>
  <div>
    <div style="font-size:32px;margin-bottom:12px;">⏳</div>
    <div style="font-size:18px;font-weight:bold;">Opening WhatsBroadcast Dashboard...</div>
    <div style="font-size:13px;color:#94a3b8;margin-top:6px;">Logged in as: <strong>${user.display_name}</strong></div>
  </div>
  <script>
    try {
      localStorage.setItem('wb_token', ${JSON.stringify(token)});
      localStorage.setItem('wb_user', ${JSON.stringify(JSON.stringify({
        id: user.id,
        username: user.username,
        role: user.role,
        displayName: user.display_name
      }))});
    } catch(e){}
    setTimeout(function() {
      window.location.replace('/');
    }, 200);
  </script>
</body>
</html>`);
});

module.exports = router;
