const express = require('express');
const router = express.Router();
const { requireAuth, requireAdmin } = require('../middleware/auth');
const baileysManager = require('../whatsapp/baileysManager');
const { logAuditEvent } = require('../utils/security');

// GET /api/whatsapp/status: Current logged-in user's own WhatsApp status only
router.get('/status', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const payload = baileysManager.getUserStatusPayload(req.user.id, isAdmin);
  res.json({
    success: true,
    ...payload
  });
});

// POST /api/whatsapp/connect: Initialize/generate QR code strictly for the logged-in user's own WhatsApp session
router.post('/connect', requireAuth, async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const current = baileysManager.getSession(req.user.id);

    // Only Administrators can force-reset or disconnect an already connected session
    if (force && current.status === 'connected' && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Only Administrators can disconnect or reset an active WhatsApp session.'
      });
    }

    await baileysManager.initialize(req.user.id, { force });
    await baileysManager.waitForQrOrConnection(req.user.id, 8000);

    const isAdmin = req.user.role === 'admin';
    const payload = baileysManager.getUserStatusPayload(req.user.id, isAdmin);

    logAuditEvent(
      req.user.id,
      req.user.username,
      'WHATSAPP_CONNECT_TRIGGERED',
      `User #${req.user.id} triggered own WhatsApp link (status: ${payload.status})`,
      req.ip
    );

    res.json({
      success: true,
      message: payload.qrCode
        ? 'WhatsApp QR code ready to scan.'
        : 'WhatsApp connection process initiated.',
      ...payload
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Initialization failed: ' + err.message });
  }
});

// POST /api/whatsapp/disconnect: Disconnect a WhatsApp session (ADMIN ONLY)
router.post('/disconnect', requireAdmin, async (req, res) => {
  try {
    const targetUserId = parseInt(req.body?.userId, 10) || req.user.id;
    await baileysManager.disconnect(targetUserId);
    logAuditEvent(
      req.user.id,
      req.user.username,
      'WHATSAPP_DISCONNECTED',
      `Admin disconnected WhatsApp session for user #${targetUserId}`,
      req.ip
    );
    res.json({ success: true, message: 'WhatsApp session disconnected and cleared.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Disconnect failed: ' + err.message });
  }
});

// GET /api/whatsapp/sessions: View status of ALL user WhatsApp sessions (ADMIN ONLY)
router.get('/sessions', requireAdmin, (req, res) => {
  const sessions = baileysManager.listAllSessions();
  res.json({ success: true, sessions });
});

// POST /api/whatsapp/sessions/:userId/disconnect: Force-disconnect any user's WhatsApp session (ADMIN ONLY)
router.post('/sessions/:userId/disconnect', requireAdmin, async (req, res) => {
  try {
    const targetUserId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }

    await baileysManager.disconnect(targetUserId);
    logAuditEvent(
      req.user.id,
      req.user.username,
      'WHATSAPP_ADMIN_DISCONNECTED',
      `Admin forcefully disconnected WhatsApp session for user #${targetUserId}`,
      req.ip
    );

    res.json({
      success: true,
      message: `Disconnected WhatsApp session for user #${targetUserId}.`,
      sessions: baileysManager.listAllSessions()
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to disconnect session: ' + err.message });
  }
});

// POST /api/whatsapp/simulation: Toggle simulation mode for self or target user (ADMIN ONLY)
router.post('/simulation', requireAdmin, (req, res) => {
  const { enabled, userId } = req.body;
  const targetUserId = parseInt(userId, 10) || req.user.id;
  const currentMode = baileysManager.toggleSimulationMode(targetUserId, enabled);

  logAuditEvent(
    req.user.id,
    req.user.username,
    'SIMULATION_MODE_TOGGLED',
    `Simulation mode for user #${targetUserId}: ${currentMode}`,
    req.ip
  );

  res.json({
    success: true,
    userId: targetUserId,
    simulationMode: currentMode,
    message: currentMode
      ? 'Simulation Mode enabled: Messages will be simulated without requiring a live WhatsApp scan.'
      : 'Simulation Mode disabled: Live WhatsApp connection required.'
  });
});

module.exports = router;
