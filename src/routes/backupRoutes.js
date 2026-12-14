const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { requireAdmin } = require('../middleware/auth');
const backupManager = require('../backup/backupManager');
const config = require('../config/config');
const { logAuditEvent, sanitizeFilename } = require('../utils/security');

// GET /api/backup: List all backups (ADMIN ONLY)
router.get('/', requireAdmin, (req, res) => {
  const backups = backupManager.listBackups();
  res.json({ success: true, backups });
});

// POST /api/backup: Trigger a new full backup immediately (ADMIN ONLY)
router.post('/', requireAdmin, async (req, res) => {
  try {
    const backup = await backupManager.createBackup(req.user.id, req.user.username);
    res.json({
      success: true,
      message: `Full system snapshot backup created successfully (${backup.sizeMB} MB).`,
      backup
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Backup creation failed: ' + err.message });
  }
});

// GET /api/backup/download/:fileName: Download a backup file securely (ADMIN ONLY)
router.get('/download/:fileName', requireAdmin, (req, res) => {
  const safeName = sanitizeFilename(req.params.fileName);
  const filePath = path.join(config.backupDir, safeName);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, message: 'Backup file not found.' });
  }

  logAuditEvent(req.user.id, req.user.username, 'BACKUP_DOWNLOADED', `Downloaded backup: ${safeName}`, req.ip);
  res.download(filePath, safeName);
});

// DELETE /api/backup/:fileName: Delete a backup archive (ADMIN ONLY)
router.delete('/:fileName', requireAdmin, (req, res) => {
  const safeName = sanitizeFilename(req.params.fileName);
  const filePath = path.join(config.backupDir, safeName);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, message: 'Backup file not found.' });
  }

  fs.unlinkSync(filePath);
  logAuditEvent(req.user.id, req.user.username, 'BACKUP_DELETED', `Deleted backup: ${safeName}`, req.ip);
  res.json({ success: true, message: `Backup file ${safeName} deleted.` });
});

module.exports = router;
