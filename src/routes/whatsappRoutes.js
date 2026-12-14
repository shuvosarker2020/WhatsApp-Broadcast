const express = require('express');
const router = express.Router();
const { requireAuth, requireAdmin } = require('../middleware/auth');
const baileysManager = require('../whatsapp/baileysManager');
const { logAuditEvent } = require('../utils/security');

// GET /api/whatsapp/status: Status of WhatsApp engine
router.get('/status', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin';
  res.json({
    success: true,
    status: baileysManager.status,
    qrCode: isAdmin ? baileysManager.qrCodeDataUrl : null,
    connectedUser: baileysManager.connectedUser,
    simulationMode: baileysManager.simulationMode,
    cachedGroupsCount: baileysManager.cachedGroups.size
  });
});

// POST /api/whatsapp/connect: Initialize or reconnect Baileys and return QR / status (ADMIN ONLY)
router.post('/connect', requireAdmin, async (req, res) => {
  try {
    const force = Boolean(req.body?.force);

    await baileysManager.initialize({ force });
    await baileysManager.waitForQrOrConnection(8000);

    logAuditEvent(req.user.id, req.user.username, 'WHATSAPP_CONNECT_TRIGGERED', `Triggered WhatsApp connection (status: ${baileysManager.status})`, req.ip);
    res.json({
      success: true,
      message: baileysManager.qrCodeDataUrl
        ? 'WhatsApp QR code ready to scan.'
        : 'WhatsApp connection process initiated.',
      status: baileysManager.status,
      qrCode: baileysManager.qrCodeDataUrl,
      connectedUser: baileysManager.connectedUser,
      simulationMode: baileysManager.simulationMode,
      cachedGroupsCount: baileysManager.cachedGroups.size
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Initialization failed: ' + err.message });
  }
});

// POST /api/whatsapp/disconnect: Disconnect and clear session
router.post('/disconnect', requireAdmin, async (req, res) => {
  try {
    await baileysManager.disconnect();
    logAuditEvent(req.user.id, req.user.username, 'WHATSAPP_DISCONNECTED', 'Logged out WhatsApp session', req.ip);
    res.json({ success: true, message: 'WhatsApp session disconnected and cleared.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Disconnect failed: ' + err.message });
  }
});

// POST /api/whatsapp/simulation: Toggle simulation mode for testing (ADMIN ONLY)
router.post('/simulation', requireAdmin, (req, res) => {
  const { enabled } = req.body;
  const currentMode = baileysManager.toggleSimulationMode(enabled);
  logAuditEvent(req.user.id, req.user.username, 'SIMULATION_MODE_TOGGLED', `Simulation mode: ${currentMode}`, req.ip);
  res.json({
    success: true,
    simulationMode: currentMode,
    message: currentMode
      ? 'Simulation Mode enabled: Messages will be simulated without requiring a live WhatsApp scan.'
      : 'Simulation Mode disabled: Live WhatsApp connection required.'
  });
});

module.exports = router;
